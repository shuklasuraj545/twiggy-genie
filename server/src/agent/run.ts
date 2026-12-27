import crypto from 'node:crypto';
import { createMCPClient } from '@ai-sdk/mcp';
import {
  createUIMessageStream,
  pipeUIMessageStreamToResponse,
  stepCountIs,
  streamText,
  type ModelMessage,
  type Tool,
  type UIMessageStreamWriter,
} from 'ai';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { Response } from 'express';
import { createApiToken, revokeToken } from '../auth/tokens.js';
import { config } from '../config.js';
import type { Database } from '../db/client.js';
import { confirmations, conversations, messages } from '../db/schema.js';
import { loadActiveCart, voidOpenConfirmations } from '../domain/cart.js';
import type { StoredConstraints } from '../domain/confirmation.js';
import { mergeDietAndAllergens, stricterDiet, type Diet } from '../domain/diet.js';
import { extractMainIngredient, findMilderSwapOptions } from '../domain/menu.js';
import type { UserContext } from '../domain/search.js';
import { handlePendingApproval, isApprovalMessage, isRejectionMessage } from './approval.js';
import {
  clearPriceAndEtaAfterOrder,
  extractConstraints,
  isPriceLimitOnlyMessage,
  mergeConversationConstraints,
} from './constraints.js';
import { getGoogleModel, getOpenRouterFallbackModel, shouldUseSmartModel } from './models.js';
import {
  buildSystemPrompt,
  detectMessageLanguage,
  getCityWeatherSummary,
  getIstMealTime,
  getPastOrdersHint,
} from './prompt.js';

type StoredMessageRow = typeof messages.$inferSelect;

export function sliceRecentMessages(rows: StoredMessageRow[], maxCount = 20): ModelMessage[] {
  const modelMsgs = rows.map((r) => r.parts as ModelMessage);
  if (modelMsgs.length <= maxCount) {
    return modelMsgs;
  }
  let startIdx = modelMsgs.length - maxCount;
  // Never split a tool call from its tool result: advance startIdx past leading tool messages.
  while (startIdx < modelMsgs.length && modelMsgs[startIdx]?.role === 'tool') {
    startIdx += 1;
  }
  return modelMsgs.slice(startIdx);
}

const ATTRIBUTE_ONLY_QUERY_RE = /^(?:spicy|hot|mild|mild\s+spicy|light|veg|vegetarian|jain|nonveg|non-veg|soy)$/i;

export function formatAgentError(err: unknown): string {
  const inspect = (value: unknown, depth = 0): string => {
    if (!value || depth > 3) return '';
    if (typeof value === 'string') return value;
    if (typeof value !== 'object') return '';
    const obj = value as {
      statusCode?: number;
      status?: string | number;
      message?: string;
      responseBody?: string;
      lastError?: unknown;
      cause?: unknown;
      errors?: unknown[];
    };
    const parts = [
      obj.statusCode === 429 ? '429' : '',
      typeof obj.status === 'string' || typeof obj.status === 'number' ? String(obj.status) : '',
      typeof obj.message === 'string' ? obj.message : '',
      typeof obj.responseBody === 'string' ? obj.responseBody : '',
      inspect(obj.lastError, depth + 1),
      inspect(obj.cause, depth + 1),
      ...(Array.isArray(obj.errors) ? obj.errors.map((e) => inspect(e, depth + 1)) : []),
    ];
    return parts.filter(Boolean).join(' ');
  };

  const text = inspect(err);
  if (/429|RESOURCE_EXHAUSTED|quota|rate[- ]limit/i.test(text)) {
    return 'Genie is busy, please try again in a minute.';
  }
  return err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.';
}

export function formatToolErrorMessage(rawText: string | undefined, fallback: string): string {
  if (!rawText) return fallback;
  const trimmed = rawText.trim();
  if (!trimmed) return fallback;

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        code?: string;
        message?: string;
        details?: Record<string, unknown>;
        error?: {
          code?: string;
          message?: string;
          details?: Record<string, unknown>;
        };
      };
      const errObj = parsed.error ?? parsed;
      const code = errObj.code;
      const details = errObj.details ?? {};
      if (code === 'MAX_TOTAL_EXCEEDED') {
        const total = details.total;
        const maxTotal = details.max_total;
        if (typeof total === 'number' && typeof maxTotal === 'number') {
          return `Your cart total is Rs ${total}, which is over your price limit of Rs ${maxTotal}. Please tell me a new price limit (for example, "budget is 1000" or "any price"), and I will show a fresh preview.`;
        }
        return 'Your cart total is over your current price limit. Please tell me a new price limit (for example, "budget is 1000" or "any price"), and I will show a fresh preview.';
      }
      if (code === 'MAX_ETA_EXCEEDED') {
        const eta = details.eta_minutes;
        const maxEta = details.max_eta_minutes;
        if (typeof eta === 'number' && typeof maxEta === 'number') {
          return `The estimated delivery time is ${eta} minutes, which is over your limit of ${maxEta} minutes. Please tell me a new time limit (for example, "under 45 minutes" or "any time"), and I will show a fresh preview.`;
        }
        return 'The estimated delivery time is over your current time limit. Please tell me a new time limit (for example, "under 45 minutes" or "any time"), and I will show a fresh preview.';
      }
      if (typeof errObj.message === 'string' && errObj.message.trim()) {
        return errObj.message.trim();
      }
    } catch {
      return fallback;
    }
    return fallback;
  }

  return trimmed;
}

export function isTextOrderOfferMessage(text: string): boolean {
  return /\b(?:order\s+karna\s+chahenge|order\s+karein|would\s+you\s+like\s+to\s+order|shall\s+i\s+order|want\s+me\s+to\s+order|should\s+i\s+add)\b/i.test(
    text,
  );
}

function extractMessagePlainText(parts: unknown): string {
  if (!parts || typeof parts !== 'object') return '';
  const content = (parts as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter(
        (p): p is { type: string; text: string } =>
          Boolean(p) &&
          typeof p === 'object' &&
          (p as { type?: unknown }).type === 'text' &&
          typeof (p as { text?: unknown }).text === 'string',
      )
      .map((p) => p.text)
      .join(' ');
  }
  return '';
}

export function buildEmptyReplyFallback(params: {
  city: string;
  diet: Diet;
  allergens: string[];
  constraints: StoredConstraints;
  hints?: {
    hasHiddenCount?: boolean;
    maxPrice?: number;
    maxEta?: number;
    minSpice?: number;
  };
}): string {
  const { city, diet, allergens, constraints, hints } = params;
  const maxPrice = constraints.max_total ?? hints?.maxPrice;
  const maxEta = constraints.max_eta_minutes ?? hints?.maxEta;
  const minSpice = hints?.minSpice;

  const blockers: string[] = [];
  if (hints?.hasHiddenCount) {
    blockers.push('some matching dishes were blocked by your diet or allergen rules');
  }
  if (diet !== 'nonveg') {
    blockers.push(`your ${diet} diet`);
  }
  if (allergens.length > 0) {
    blockers.push(`your allergen restrictions (${allergens.join(', ')})`);
  }
  if (maxPrice !== undefined) {
    blockers.push(`a price limit of Rs ${maxPrice}`);
  }
  if (maxEta !== undefined) {
    blockers.push(`a delivery time limit of ${maxEta} minutes`);
  }
  if (minSpice !== undefined && minSpice >= 4) {
    blockers.push(`spice level ${minSpice}+`);
  }

  const reason =
    blockers.length > 0
      ? `I could not find a matching dish in ${city} with ${blockers.join(', ')}.`
      : `I could not find a matching dish in ${city} for that request.`;

  let suggestion: string;
  if (maxPrice !== undefined) {
    suggestion = `You can try raising your price limit (for example, "budget is ${maxPrice + 200}" or "any price").`;
  } else if (maxEta !== undefined) {
    suggestion = 'You can try a longer delivery time (for example, "under 45 minutes" or "any time").';
  } else if (minSpice !== undefined && minSpice >= 4) {
    suggestion = 'You can try spice level 3 instead.';
  } else {
    suggestion = `You can try naming a different dish or cuisine in ${city}.`;
  }

  return `${reason} ${suggestion}`;
}

export interface PreviewStructuredResult {
  confirmation_id?: string;
  total?: number;
  requires_high_value_confirmation?: boolean;
  cart?: {
    restaurant?: { name: string } | null;
    items?: Array<{ name: string; quantity: number; line_total: number }>;
    eta_minutes?: number | null;
  };
  delivery_address?: { address_line: string };
  warnings?: string[];
}

export function formatPreviewMessage(params: {
  preview: PreviewStructuredResult;
  profileBudget: number;
  fallbackAddress: string;
  heading?: string;
}): string {
  const { preview, profileBudget, fallbackAddress, heading } = params;
  const restaurantName = preview.cart?.restaurant?.name ?? 'the restaurant';
  const items = preview.cart?.items ?? [];
  const itemsText =
    items.length > 0
      ? items.map((i) => `${i.name} x${i.quantity} (Rs ${i.line_total})`).join(', ')
      : 'None';
  const total = preview.total ?? 0;
  const eta = preview.cart?.eta_minutes ?? '';
  const address = preview.delivery_address?.address_line ?? fallbackAddress;

  const isOverBudget = total > profileBudget;
  const isHighValue = Boolean(preview.requires_high_value_confirmation) || total > 2000;

  const nonBudgetWarnings = (preview.warnings ?? []).filter(
    (w) => !/^Total Rs \d+ is over the user's budget of Rs \d+\./i.test(w),
  );

  const lines: string[] = [
    heading ?? `Here is your order preview from **${restaurantName}**:`,
    '',
    `- **Items:** ${itemsText}`,
    `- **Total:** Rs ${total}`,
    `- **ETA:** ${eta} minutes`,
    `- **Delivery Address:** ${address}`,
  ];

  const notes: string[] = [];
  if (isOverBudget) {
    notes.push(`Rs ${total} is above your usual budget of Rs ${profileBudget}.`);
  }
  if (nonBudgetWarnings.length > 0) {
    notes.push(...nonBudgetWarnings);
  }
  if (notes.length > 0) {
    lines.push('', `Note: ${notes.join(' ')}`);
  }

  if (isHighValue) {
    lines.push(
      '',
      'Step 1 of 2: this order is above Rs 2,000. Two separate confirmations are required. Click Confirm or reply **"yes"** for Step 1 of 2.',
    );
  } else if (isOverBudget) {
    lines.push('', 'Reply **"yes"** if you still want to order.');
  } else {
    lines.push('', 'Please reply **"yes"** to place the order.');
  }

  return lines.join('\n');
}

export function formatPreviewWarningForUser(warning: string): string {
  const match = warning.match(/^Total Rs (\d+) is over the user's budget of Rs (\d+)\./i);
  if (match?.[1] && match[2]) {
    return `Rs ${match[1]} is above your usual budget of Rs ${match[2]}. Reply "yes" if you still want to order.`;
  }
  return warning;
}

export function sanitizeSearchArgs(
  args: Record<string, unknown>,
  userMessage: string,
): Record<string, unknown> {
  const next = { ...args };
  if (typeof next.query === 'string' && ATTRIBUTE_ONLY_QUERY_RE.test(next.query.trim())) {
    delete next.query;
  }
  if (typeof next.dish_name === 'string' && ATTRIBUTE_ONLY_QUERY_RE.test(next.dish_name.trim())) {
    delete next.dish_name;
  }
  if (/\bwith\s+soy\b/i.test(userMessage)) {
    const existing = Array.isArray(next.require_allergens)
      ? (next.require_allergens as string[])
      : [];
    if (!existing.includes('soy')) {
      next.require_allergens = [...existing, 'soy'];
    }
    if (typeof next.query === 'string' && /\bsoy\b/i.test(next.query)) {
      delete next.query;
    }
  }
  const wantsSpicy =
    /\bspicy\b/i.test(userMessage) &&
    !/\b(?:less\s+spicy|mild|level\s*3|spice\s*3|3)\b/i.test(userMessage);
  if (wantsSpicy) {
    const currentMin = typeof next.min_spice === 'number' ? next.min_spice : 0;
    next.min_spice = Math.max(currentMin, 4);
  }
  return next;
}

const READ_ONLY_COMPARE_TOOLS = new Set([
  'search_restaurants',
  'get_menu',
  'view_cart',
  'track_order',
]);

export function filterToolsForUserMessage(
  tools: Record<string, Tool>,
  userMessage: string,
): Record<string, Tool> {
  if (!/\bcompare\b/i.test(userMessage)) {
    return tools;
  }
  const filtered: Record<string, Tool> = {};
  for (const [name, tool] of Object.entries(tools)) {
    if (READ_ONLY_COMPARE_TOOLS.has(name)) {
      filtered[name] = tool;
    }
  }
  return filtered;
}

function wrapMcpTools(
  rawTools: Record<string, Tool>,
  constraints: StoredConstraints,
  userMessage: string,
  onToolError: () => void,
): Record<string, Tool> {
  const wrapped: Record<string, Tool> = {};

  for (const [name, tool] of Object.entries(rawTools)) {
    wrapped[name] = {
      ...tool,
      execute: async (input: unknown, options) => {
        let args =
          input && typeof input === 'object' ? { ...(input as Record<string, unknown>) } : {};

        if (name === 'search_restaurants') {
          args = sanitizeSearchArgs(args, userMessage);
        }

        // Server-enforced tightening: model can never loosen constraints.
        if (constraints.exclude_allergens?.length) {
          const argAllergens = Array.isArray(args.exclude_allergens)
            ? (args.exclude_allergens as string[])
            : [];
          args.exclude_allergens = [
            ...new Set([...argAllergens, ...constraints.exclude_allergens]),
          ];
        }
        if (constraints.require_diet) {
          const argDiet = typeof args.require_diet === 'string' ? args.require_diet : undefined;
          args.require_diet = argDiet
            ? stricterDiet(constraints.require_diet, argDiet as typeof constraints.require_diet)
            : constraints.require_diet;
        }
        if (name === 'preview_order' || name === 'search_restaurants') {
          if (constraints.max_eta_minutes !== undefined) {
            const argEta = typeof args.max_eta_minutes === 'number' ? args.max_eta_minutes : undefined;
            args.max_eta_minutes =
              argEta !== undefined
                ? Math.min(argEta, constraints.max_eta_minutes)
                : constraints.max_eta_minutes;
          }
        }
        if (name === 'preview_order' && constraints.max_total !== undefined) {
          const argTotal = typeof args.max_total === 'number' ? args.max_total : undefined;
          args.max_total =
            argTotal !== undefined
              ? Math.min(argTotal, constraints.max_total)
              : constraints.max_total;
        }

        if (!tool.execute) {
          throw new Error(`Tool ${name} has no execute handler`);
        }

        const result = await tool.execute(args, options);
        if (
          result &&
          typeof result === 'object' &&
          'isError' in result &&
          (result as { isError?: boolean }).isError
        ) {
          onToolError();
        }
        return result;
      },
    } as Tool;
  }

  return wrapped;
}

function writeFixedText(writer: UIMessageStreamWriter, text: string): void {
  const id = crypto.randomUUID();
  writer.write({ type: 'text-start', id });
  writer.write({ type: 'text-delta', id, delta: text });
  writer.write({ type: 'text-end', id });
}

export async function runGenieChat(params: {
  db: Database;
  user: UserContext;
  conversationId?: string;
  userMessage: string;
  port: number;
  res: Response;
}): Promise<void> {
  const { db, user, userMessage, port, res } = params;

  // 1. Load or create conversation
  let convId = params.conversationId;
  let storedConstraints: StoredConstraints = {};

  if (convId) {
    const [existing] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, convId), eq(conversations.userId, user.id)));
    if (!existing) {
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Conversation not found.' } });
      return;
    }
    storedConstraints = (existing.constraints ?? {}) as StoredConstraints;
  } else {
    const [created] = await db
      .insert(conversations)
      .values({ userId: user.id, constraints: {} })
      .returning();
    convId = created!.id;
  }

  // 2. Extract constraints from user message and merge
  const extracted = extractConstraints(userMessage);
  const { next: nextConstraints, limitChanged } = mergeConversationConstraints(
    storedConstraints,
    extracted,
  );
  storedConstraints = nextConstraints;

  await db
    .update(conversations)
    .set({ constraints: storedConstraints })
    .where(eq(conversations.id, convId));

  if (limitChanged) {
    await db
      .update(confirmations)
      .set({ status: 'VOID' })
      .where(
        and(
          eq(confirmations.userId, user.id),
          inArray(confirmations.status, ['PENDING', 'APPROVED']),
        ),
      );
  }

  // Persist user message
  await db.insert(messages).values({
    conversationId: convId,
    role: 'user',
    parts: { role: 'user', content: userMessage },
  });

  // 3. Mint short-lived genie token (5 min)
  const { token: genieToken } = await createApiToken(db, user.id, 'genie', 300);

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  let mcpClient: Awaited<ReturnType<typeof createMCPClient>> | null = null;

  const cleanup = async () => {
    try {
      await mcpClient?.close();
    } catch {
      // ignore close errors
    }
    try {
      await revokeToken(db, genieToken);
    } catch {
      // ignore revoke errors
    }
  };

  try {
    mcpClient = await createMCPClient({
      transport: {
        type: 'http',
        url: `http://127.0.0.1:${port}/mcp`,
        headers: { Authorization: `Bearer ${genieToken}` },
      },
    });

    const rawTools = (await mcpClient.tools()) as Record<string, Tool>;

    // 4. Unsupported allergen guard
    if (extracted.unsupportedAllergens.length > 0) {
      const reply = `I cannot reliably filter for "${extracted.unsupportedAllergens.join(', ')}" because it is not one of the 7 tracked allergens (dairy, gluten, soy, peanut, tree_nut, egg, shellfish). Would you like me to check a specific dish's listed ingredients instead before adding anything?`;
      await db.insert(messages).values({
        conversationId: convId,
        role: 'assistant',
        parts: { role: 'assistant', content: reply },
      });
      const stream = createUIMessageStream({
        execute: ({ writer }) => {
          writeFixedText(writer, reply);
        },
      });
      await pipeUIMessageStreamToResponse({
        response: res,
        stream,
        headers: { 'x-conversation-id': convId },
      });
      await cleanup();
      return;
    }

    // 5. Pending swap offer check (takes precedence over order confirmation!)
    if (storedConstraints.pending_swap) {
      const pendingSwap = storedConstraints.pending_swap;
      if (isApprovalMessage(userMessage)) {
        const swapTool = rawTools['update_cart_item'];
        const previewTool = rawTools['preview_order'];
        if (!swapTool?.execute || !previewTool?.execute) {
          throw new Error('Required MCP tools unavailable');
        }
        const swapCallId = crypto.randomUUID();
        const swapInput = {
          action: 'swap',
          cart_item_id: pendingSwap.cart_item_id,
          replacement_dish_id: pendingSwap.replacement_dish_id,
          require_lower_spice: pendingSwap.require_lower_spice,
        };
        const swapResult = await swapTool.execute(swapInput, {
          toolCallId: swapCallId,
          messages: [],
          abortSignal: abortController.signal,
          context: undefined,
        });

        const previewCallId = crypto.randomUUID();
        const previewResult = await previewTool.execute(
          {},
          {
            toolCallId: previewCallId,
            messages: [],
            abortSignal: abortController.signal,
            context: undefined,
          },
        );

        const prevObj = previewResult as {
          isError?: boolean;
          structuredContent?: {
            confirmation_id?: string;
            total?: number;
            cart?: {
              restaurant?: { name: string } | null;
              items?: Array<{ name: string; quantity: number; line_total: number }>;
              eta_minutes?: number | null;
            };
            delivery_address?: { address_line: string };
          };
          content?: Array<{ text?: string }>;
        };

        const nextConstraints: StoredConstraints = {
          ...storedConstraints,
          pending_swap: undefined,
          awaiting_confirmation_id: prevObj.structuredContent?.confirmation_id,
        };
        await db
          .update(conversations)
          .set({ constraints: nextConstraints })
          .where(eq(conversations.id, convId));

        if (prevObj.structuredContent?.confirmation_id) {
          await db
            .update(confirmations)
            .set({ conversationId: convId })
            .where(eq(confirmations.id, prevObj.structuredContent.confirmation_id));
        }

        const sc = prevObj.structuredContent;
        const reply = prevObj.isError
          ? `Swapped to **${pendingSwap.replacement_name}**, but could not preview the order: ${formatToolErrorMessage(prevObj.content?.[0]?.text, 'Please check your cart.')}`
          : formatPreviewMessage({
              preview: sc ?? {},
              profileBudget: user.budget,
              fallbackAddress: user.addressLine,
              heading: `Swapped to **${pendingSwap.replacement_name}**. Here is your updated order preview from **${sc?.cart?.restaurant?.name ?? 'the restaurant'}**:`,
            });

        await db.insert(messages).values({
          conversationId: convId,
          role: 'assistant',
          parts: { role: 'assistant', content: reply },
        });
        const stream = createUIMessageStream({
          execute: ({ writer }) => {
            writer.write({
              type: 'tool-input-available',
              toolCallId: swapCallId,
              toolName: 'update_cart_item',
              input: swapInput,
            });
            writer.write({ type: 'tool-output-available', toolCallId: swapCallId, output: swapResult });
            writer.write({
              type: 'tool-input-available',
              toolCallId: previewCallId,
              toolName: 'preview_order',
              input: {},
            });
            writer.write({
              type: 'tool-output-available',
              toolCallId: previewCallId,
              output: previewResult,
            });
            writeFixedText(writer, reply);
          },
        });
        await pipeUIMessageStreamToResponse({
          response: res,
          stream,
          headers: { 'x-conversation-id': convId },
        });
        await cleanup();
        return;
      }

      if (isRejectionMessage(userMessage)) {
        const nextConstraints: StoredConstraints = {
          ...storedConstraints,
          pending_swap: undefined,
          awaiting_confirmation_id: undefined,
        };
        await db
          .update(conversations)
          .set({ constraints: nextConstraints })
          .where(eq(conversations.id, convId));
        const reply = 'Okay, I kept your current item. Let me know what you would like to do next.';
        await db.insert(messages).values({
          conversationId: convId,
          role: 'assistant',
          parts: { role: 'assistant', content: reply },
        });
        const stream = createUIMessageStream({
          execute: ({ writer }) => {
            writeFixedText(writer, reply);
          },
        });
        await pipeUIMessageStreamToResponse({
          response: res,
          stream,
          headers: { 'x-conversation-id': convId },
        });
        await cleanup();
        return;
      }

      // User sent a different request; clear stale swap offer
      storedConstraints = { ...storedConstraints, pending_swap: undefined };
      await db
        .update(conversations)
        .set({ constraints: storedConstraints })
        .where(eq(conversations.id, convId));
    }

    // 6. Pending order approval check (only valid if awaiting_confirmation_id matches!)
    const approval = await handlePendingApproval(
      db,
      user,
      convId,
      userMessage,
      storedConstraints.awaiting_confirmation_id,
    );
    if (approval.kind === 'needs_second_approval' || approval.kind === 'rejected' || approval.kind === 'unclear') {
      await db.insert(messages).values({
        conversationId: convId,
        role: 'assistant',
        parts: { role: 'assistant', content: approval.message },
      });
      const stream = createUIMessageStream({
        execute: ({ writer }) => {
          writeFixedText(writer, approval.message);
        },
      });
      await pipeUIMessageStreamToResponse({
        response: res,
        stream,
        headers: { 'x-conversation-id': convId },
      });
      await cleanup();
      return;
    }

    if (approval.kind === 'approved') {
      const placeTool = rawTools['place_order'];
      if (!placeTool?.execute) {
        throw new Error('place_order tool unavailable');
      }
      const toolCallId = crypto.randomUUID();
      const placeInput = {
        confirmation_id: approval.confirmationId,
        confirm_high_value: approval.confirmHighValue,
      };
      const placeResult = await placeTool.execute(placeInput, {
        toolCallId,
        messages: [],
        abortSignal: abortController.signal,
        context: undefined,
      });

      const resetConstraints = clearPriceAndEtaAfterOrder(storedConstraints);
      await db
        .update(conversations)
        .set({ constraints: resetConstraints })
        .where(eq(conversations.id, convId));

      const resultObj = placeResult as {
        isError?: boolean;
        structuredContent?: { order?: { order_id: string; restaurant_name: string; total: number; eta_minutes: number } };
        content?: Array<{ text?: string }>;
      };
      const reply = resultObj.isError
        ? `Could not place the order: ${formatToolErrorMessage(resultObj.content?.[0]?.text, 'Please review your cart and try again.')}`
        : `Order placed! Order ID: ${resultObj.structuredContent?.order?.order_id ?? ''}. Total: Rs ${resultObj.structuredContent?.order?.total ?? ''}, ETA: ${resultObj.structuredContent?.order?.eta_minutes ?? ''} minutes from ${resultObj.structuredContent?.order?.restaurant_name ?? ''}.`;

      await db.insert(messages).values({
        conversationId: convId,
        role: 'assistant',
        parts: { role: 'assistant', content: reply },
      });

      const stream = createUIMessageStream({
        execute: ({ writer }) => {
          writer.write({ type: 'tool-input-available', toolCallId, toolName: 'place_order', input: placeInput });
          writer.write({ type: 'tool-output-available', toolCallId, output: placeResult });
          writeFixedText(writer, reply);
        },
      });
      await pipeUIMessageStreamToResponse({
        response: res,
        stream,
        headers: { 'x-conversation-id': convId },
      });
      await cleanup();
      return;
    }

    // 7. "yes" when cart is non-empty but no prior-turn preview is awaiting confirmation:
    // never place an order and never silently do nothing—show a fresh preview and ask again.
    const cart = await loadActiveCart(db, user);
    if (isApprovalMessage(userMessage)) {
      if (cart.items.length === 0) {
        const [lastAssistant] = await db
          .select({ parts: messages.parts })
          .from(messages)
          .where(and(eq(messages.conversationId, convId), eq(messages.role, 'assistant')))
          .orderBy(desc(messages.createdAt))
          .limit(1);
        const lastText = extractMessagePlainText(lastAssistant?.parts);
        const lang = detectMessageLanguage(userMessage);
        const reply = isTextOrderOfferMessage(lastText)
          ? lang === 'hinglish'
            ? 'Ye dish abhi cart mein add nahi hui thi, isliye order place nahi hua. Kripya dish aur restaurant ka naam bata dein taaki main add karke preview dikha sakun.'
            : 'That dish was not added to your cart yet, so no order was placed. Please type the dish name and restaurant name and I will add it and show the order preview.'
          : lang === 'hinglish'
            ? 'Aapka cart abhi khali hai. Aap kya order karna chahenge?'
            : 'Your cart is currently empty. What would you like to order?';
        await db.insert(messages).values({
          conversationId: convId,
          role: 'assistant',
          parts: { role: 'assistant', content: reply },
        });
        const stream = createUIMessageStream({
          execute: ({ writer }) => {
            writeFixedText(writer, reply);
          },
        });
        await pipeUIMessageStreamToResponse({
          response: res,
          stream,
          headers: { 'x-conversation-id': convId },
        });
        await cleanup();
        return;
      }

      const previewTool = rawTools['preview_order'];
      if (!previewTool?.execute) {
        throw new Error('preview_order tool unavailable');
      }
      const previewCallId = crypto.randomUUID();
      const previewInput: Record<string, unknown> = {};
      if (storedConstraints.max_total !== undefined) {
        previewInput.max_total = storedConstraints.max_total;
      }
      if (storedConstraints.max_eta_minutes !== undefined) {
        previewInput.max_eta_minutes = storedConstraints.max_eta_minutes;
      }
      if (storedConstraints.exclude_allergens?.length) {
        previewInput.exclude_allergens = storedConstraints.exclude_allergens;
      }
      if (storedConstraints.require_diet) {
        previewInput.require_diet = storedConstraints.require_diet;
      }

      const previewResult = await previewTool.execute(previewInput, {
        toolCallId: previewCallId,
        messages: [],
        abortSignal: abortController.signal,
        context: undefined,
      });

      const prevObj = previewResult as {
        isError?: boolean;
        structuredContent?: {
          confirmation_id?: string;
          total?: number;
          cart?: {
            restaurant?: { name: string } | null;
            items?: Array<{ name: string; quantity: number; line_total: number }>;
            eta_minutes?: number | null;
          };
          delivery_address?: { address_line: string };
        };
        content?: Array<{ text?: string }>;
      };

      const newConfId = prevObj.structuredContent?.confirmation_id;
      if (newConfId) {
        await db
          .update(confirmations)
          .set({ conversationId: convId })
          .where(eq(confirmations.id, newConfId));
      }
      await db
        .update(conversations)
        .set({
          constraints: {
            ...storedConstraints,
            awaiting_confirmation_id: newConfId,
          },
        })
        .where(eq(conversations.id, convId));

      const sc = prevObj.structuredContent;
      const reply = prevObj.isError
        ? formatToolErrorMessage(prevObj.content?.[0]?.text, 'Could not preview the order. Please check your cart.')
        : formatPreviewMessage({
            preview: sc ?? {},
            profileBudget: user.budget,
            fallbackAddress: user.addressLine,
            heading: `Here is a fresh order preview from **${sc?.cart?.restaurant?.name ?? 'the restaurant'}**:`,
          });

      await db.insert(messages).values({
        conversationId: convId,
        role: 'assistant',
        parts: { role: 'assistant', content: reply },
      });
      const stream = createUIMessageStream({
        execute: ({ writer }) => {
          writer.write({
            type: 'tool-input-available',
            toolCallId: previewCallId,
            toolName: 'preview_order',
            input: previewInput,
          });
          writer.write({
            type: 'tool-output-available',
            toolCallId: previewCallId,
            output: previewResult,
          });
          writeFixedText(writer, reply);
        },
      });
      await pipeUIMessageStreamToResponse({
        response: res,
        stream,
        headers: { 'x-conversation-id': convId },
      });
      await cleanup();
      return;
    }

    // 7b. Price-limit-only update with a non-empty cart -> show a fresh preview immediately,
    // never placing the order until a separate "yes".
    if (limitChanged && isPriceLimitOnlyMessage(userMessage, extracted) && cart.items.length > 0) {
      const previewTool = rawTools['preview_order'];
      if (!previewTool?.execute) {
        throw new Error('preview_order tool unavailable');
      }
      const previewCallId = crypto.randomUUID();
      const previewInput: Record<string, unknown> = {};
      if (storedConstraints.max_total !== undefined) {
        previewInput.max_total = storedConstraints.max_total;
      }
      if (storedConstraints.max_eta_minutes !== undefined) {
        previewInput.max_eta_minutes = storedConstraints.max_eta_minutes;
      }
      if (storedConstraints.exclude_allergens?.length) {
        previewInput.exclude_allergens = storedConstraints.exclude_allergens;
      }
      if (storedConstraints.require_diet) {
        previewInput.require_diet = storedConstraints.require_diet;
      }

      const previewResult = await previewTool.execute(previewInput, {
        toolCallId: previewCallId,
        messages: [],
        abortSignal: abortController.signal,
        context: undefined,
      });

      const prevObj = previewResult as {
        isError?: boolean;
        structuredContent?: {
          confirmation_id?: string;
          total?: number;
          cart?: {
            restaurant?: { name: string } | null;
            items?: Array<{ name: string; quantity: number; line_total: number }>;
            eta_minutes?: number | null;
          };
          delivery_address?: { address_line: string };
          warnings?: string[];
        };
        content?: Array<{ text?: string }>;
      };

      const newConfId = prevObj.structuredContent?.confirmation_id;
      if (newConfId) {
        await db
          .update(confirmations)
          .set({ conversationId: convId })
          .where(eq(confirmations.id, newConfId));
      }
      await db
        .update(conversations)
        .set({
          constraints: {
            ...storedConstraints,
            awaiting_confirmation_id: newConfId,
          },
        })
        .where(eq(conversations.id, convId));

      const sc = prevObj.structuredContent;
      const limitPrefix = extracted.clear_max_total
        ? 'Updated your price limit to **no limit**.'
        : `Updated your price limit to **Rs ${extracted.max_total}**.`;
      const reply = prevObj.isError
        ? `${limitPrefix} ${formatToolErrorMessage(prevObj.content?.[0]?.text, 'Could not preview the order. Please check your cart.')}`
        : formatPreviewMessage({
            preview: sc ?? {},
            profileBudget: user.budget,
            fallbackAddress: user.addressLine,
            heading: `${limitPrefix} Here is a fresh order preview from **${sc?.cart?.restaurant?.name ?? 'the restaurant'}**:`,
          });

      await db.insert(messages).values({
        conversationId: convId,
        role: 'assistant',
        parts: { role: 'assistant', content: reply },
      });
      const stream = createUIMessageStream({
        execute: ({ writer }) => {
          writer.write({
            type: 'tool-input-available',
            toolCallId: previewCallId,
            toolName: 'preview_order',
            input: previewInput,
          });
          writer.write({
            type: 'tool-output-available',
            toolCallId: previewCallId,
            output: previewResult,
          });
          writeFixedText(writer, reply);
        },
      });
      await pipeUIMessageStreamToResponse({
        response: res,
        stream,
        headers: { 'x-conversation-id': convId },
      });
      await cleanup();
      return;
    }

    // 8. "make it two" on empty cart -> store pending_quantity=2 for next dish only
    if (/^\s*make\s+it\s+(?:two|2)\s*[.!?]*$/i.test(userMessage) && cart.items.length === 0) {
      await voidOpenConfirmations(db, user.id);
      storedConstraints = {
        ...storedConstraints,
        pending_quantity: 2,
        awaiting_confirmation_id: undefined,
        pending_swap: undefined,
      };
      await db
        .update(conversations)
        .set({ constraints: storedConstraints })
        .where(eq(conversations.id, convId));
      const reply = 'Your cart is currently empty. What would you like to order? (I will remember quantity 2 for your next dish.)';
      await db.insert(messages).values({
        conversationId: convId,
        role: 'assistant',
        parts: { role: 'assistant', content: reply },
      });
      const stream = createUIMessageStream({
        execute: ({ writer }) => {
          writeFixedText(writer, reply);
        },
      });
      await pipeUIMessageStreamToResponse({
        response: res,
        stream,
        headers: { 'x-conversation-id': convId },
      });
      await cleanup();
      return;
    }

    // 8. Deterministic less-spicy swap handling when cart has 1 item
    const wantsLessSpicySwap =
      /\b(?:less\s+spicy|milder|lower\s+spice|kam\s+teekha|kam\s+spicy)\b/i.test(userMessage) &&
      /\b(?:swap|change|replace|switch|instead|something)\b/i.test(userMessage);

    if (wantsLessSpicySwap && cart.items.length === 1) {
      const targetItem = cart.items[0]!;
      const merged = mergeDietAndAllergens(user, {
        require_diet: storedConstraints.require_diet,
        exclude_allergens: storedConstraints.exclude_allergens,
      });
      const swapUser: UserContext = {
        ...user,
        diet: merged.diet,
        allergens: merged.allergens,
      };
      const options = await findMilderSwapOptions(db, swapUser, targetItem.dish_id);

      if (options.current.spice_level === 0) {
        await voidOpenConfirmations(db, user.id);
        await db
          .update(conversations)
          .set({
            constraints: { ...storedConstraints, awaiting_confirmation_id: undefined, pending_swap: undefined },
          })
          .where(eq(conversations.id, convId));
        const reply = `**${options.current.name}** is already at spice level 0, which is the mildest available.`;
        await db.insert(messages).values({
          conversationId: convId,
          role: 'assistant',
          parts: { role: 'assistant', content: reply },
        });
        const stream = createUIMessageStream({
          execute: ({ writer }) => {
            writeFixedText(writer, reply);
          },
        });
        await pipeUIMessageStreamToResponse({
          response: res,
          stream,
          headers: { 'x-conversation-id': convId },
        });
        await cleanup();
        return;
      }

      if (options.sameIngredient.length > 0) {
        const best = options.sameIngredient[0]!;
        const swapTool = rawTools['update_cart_item'];
        if (!swapTool?.execute) {
          throw new Error('update_cart_item tool unavailable');
        }
        const toolCallId = crypto.randomUUID();
        const swapInput = {
          action: 'swap',
          cart_item_id: targetItem.cart_item_id,
          replacement_dish_id: best.dish_id,
          require_lower_spice: true,
        };
        const swapResult = await swapTool.execute(swapInput, {
          toolCallId,
          messages: [],
          abortSignal: abortController.signal,
          context: undefined,
        });
        const reply = `Swapped **${options.current.name}** (spice ${options.current.spice_level}) for **${best.name}** (spice ${best.spice_level}, Rs ${best.price}). Would you like me to preview the updated order?`;
        await db
          .update(conversations)
          .set({
            constraints: { ...storedConstraints, awaiting_confirmation_id: undefined, pending_swap: undefined },
          })
          .where(eq(conversations.id, convId));
        await db.insert(messages).values({
          conversationId: convId,
          role: 'assistant',
          parts: { role: 'assistant', content: reply },
        });
        const stream = createUIMessageStream({
          execute: ({ writer }) => {
            writer.write({
              type: 'tool-input-available',
              toolCallId,
              toolName: 'update_cart_item',
              input: swapInput,
            });
            writer.write({ type: 'tool-output-available', toolCallId, output: swapResult });
            writeFixedText(writer, reply);
          },
        });
        await pipeUIMessageStreamToResponse({
          response: res,
          stream,
          headers: { 'x-conversation-id': convId },
        });
        await cleanup();
        return;
      }

      if (options.fallbackSameCategory.length > 0) {
        const best = options.fallbackSameCategory[0]!;
        const ing = extractMainIngredient(options.current.name);
        const ingNote = ing ? `milder ${ing} dish` : 'milder dish with the same main ingredient';
        // Void any open preview confirmation and store the pending swap offer on the server
        await voidOpenConfirmations(db, user.id);
        await db
          .update(conversations)
          .set({
            constraints: {
              ...storedConstraints,
              awaiting_confirmation_id: undefined,
              pending_swap: {
                cart_item_id: targetItem.cart_item_id,
                replacement_dish_id: best.dish_id,
                replacement_name: best.name,
                require_lower_spice: true,
              },
            },
          })
          .where(eq(conversations.id, convId));
        const reply = `There is no ${ingNote} in ${options.current.category} at **${cart.restaurant?.name ?? 'this restaurant'}**. The best milder option in the same category is **${best.name}** (spice level ${best.spice_level}, Rs ${best.price}). Would you like me to swap your cart to **${best.name}**?`;
        await db.insert(messages).values({
          conversationId: convId,
          role: 'assistant',
          parts: { role: 'assistant', content: reply },
        });
        const stream = createUIMessageStream({
          execute: ({ writer }) => {
            writeFixedText(writer, reply);
          },
        });
        await pipeUIMessageStreamToResponse({
          response: res,
          stream,
          headers: { 'x-conversation-id': convId },
        });
        await cleanup();
        return;
      }
    }

    // 7. Normal LLM turn
    const mealTime = getIstMealTime();
    const [weather, pastOrdersHint, historyRows] = await Promise.all([
      getCityWeatherSummary(user.city, user.lat, user.lng),
      getPastOrdersHint(db, user.id),
      db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, convId))
        .orderBy(asc(messages.createdAt)),
    ]);

    const system = buildSystemPrompt({
      user,
      constraints: storedConstraints,
      cart,
      mealTime,
      weather,
      pastOrdersHint,
      userMessage,
    });

    const recentMessages = sliceRecentMessages(historyRows, 20);
    let hadToolError = false;
    const emptyReplyHints: {
      hasHiddenCount?: boolean;
      maxPrice?: number;
      maxEta?: number;
      minSpice?: number;
    } = {};
    const wrappedTools = wrapMcpTools(rawTools, storedConstraints, userMessage, () => {
      hadToolError = true;
    });
    const tools = filterToolsForUserMessage(wrappedTools, userMessage);
    for (const toolName of ['search_restaurants', 'get_menu'] as const) {
      const t = tools[toolName];
      if (t?.execute) {
        const origExec = t.execute;
        tools[toolName] = {
          ...t,
          execute: async (input, options) => {
            if (input && typeof input === 'object') {
              const args = input as Record<string, unknown>;
              if (typeof args.max_price === 'number') emptyReplyHints.maxPrice = args.max_price;
              if (typeof args.max_eta_minutes === 'number') emptyReplyHints.maxEta = args.max_eta_minutes;
              if (typeof args.min_spice === 'number') emptyReplyHints.minSpice = args.min_spice;
            }
            const out = await origExec(input, options);
            const sc = (out as { structuredContent?: { hidden_count?: number } })?.structuredContent;
            if (typeof sc?.hidden_count === 'number' && sc.hidden_count > 0) {
              emptyReplyHints.hasHiddenCount = true;
            }
            return out;
          },
        } as Tool;
      }
    }
    // Expose all tools except place_order to the model? No, keep place_order or let schema/domain block it;
    // actually, removing place_order from model tools or keeping it blocked by AWAITING_APPROVAL both enforce it.
    // Domain already blocks genie place_order with AWAITING_APPROVAL!

    // Tag new confirmations created in this conversation with conversationId
    let latestPreviewConfId: string | undefined;
    let latestPreviewResult: PreviewStructuredResult | undefined;
    const origPreview = tools['preview_order'];
    if (origPreview?.execute) {
      const origExec = origPreview.execute;
      tools['preview_order'] = {
        ...origPreview,
        execute: async (input, options) => {
          const out = await origExec(input, options);
          const structured = (out as { isError?: boolean; structuredContent?: PreviewStructuredResult });
          const confId = !structured?.isError ? structured?.structuredContent?.confirmation_id : undefined;
          if (confId) {
            latestPreviewConfId = confId;
            latestPreviewResult = structured.structuredContent;
            await db
              .update(confirmations)
              .set({ conversationId: convId })
              .where(eq(confirmations.id, confId));
          }
          return out;
        },
      } as Tool;
    }

    const runWithModel = async (useOpenRouter: boolean) => {
      const initialModel = useOpenRouter
        ? getOpenRouterFallbackModel() ?? getGoogleModel('fast')
        : getGoogleModel(shouldUseSmartModel({ stepNumber: 0, hadToolError: false, userMessage }) ? 'smart' : 'fast');

      return streamText({
        model: initialModel,
        system,
        messages: recentMessages,
        tools,
        stopWhen: stepCountIs(8),
        abortSignal: abortController.signal,
        prepareStep: ({ stepNumber, messages: stepMessages }) => {
          if (useOpenRouter) return { messages: stepMessages };
          const tier = shouldUseSmartModel({ stepNumber, hadToolError, userMessage })
            ? 'smart'
            : 'fast';
          return {
            model: getGoogleModel(tier),
            messages: stepMessages,
          };
        },
        onFinish: async ({ response }) => {
          try {
            const deterministicPreviewText = latestPreviewResult
              ? formatPreviewMessage({
                  preview: latestPreviewResult,
                  profileBudget: user.budget,
                  fallbackAddress: user.addressLine,
                })
              : null;
            for (const msg of response.messages) {
              if (deterministicPreviewText && msg.role === 'assistant') {
                const hasToolCall =
                  Array.isArray(msg.content) &&
                  msg.content.some((p) => (p as { type?: string }).type === 'tool-call');
                if (hasToolCall) {
                  await db.insert(messages).values({
                    conversationId: convId!,
                    role: msg.role,
                    parts: msg,
                  });
                }
                continue;
              }
              await db.insert(messages).values({
                conversationId: convId!,
                role: msg.role,
                parts: msg,
              });
            }
            if (deterministicPreviewText) {
              await db.insert(messages).values({
                conversationId: convId!,
                role: 'assistant',
                parts: { role: 'assistant', content: deterministicPreviewText },
              });
            } else {
              const hasAssistantText = response.messages.some((msg) => {
                if (msg.role !== 'assistant') return false;
                if (typeof msg.content === 'string') return msg.content.trim().length > 0;
                if (Array.isArray(msg.content)) {
                  return msg.content.some(
                    (p) =>
                      (p as { type?: string; text?: string }).type === 'text' &&
                      typeof (p as { text?: string }).text === 'string' &&
                      (p as { text: string }).text.trim().length > 0,
                  );
                }
                return false;
              });
              if (!hasAssistantText) {
                const fallbackText = buildEmptyReplyFallback({
                  city: user.city,
                  diet: user.diet,
                  allergens: user.allergens,
                  constraints: storedConstraints,
                  hints: emptyReplyHints,
                });
                await db.insert(messages).values({
                  conversationId: convId!,
                  role: 'assistant',
                  parts: { role: 'assistant', content: fallbackText },
                });
              }
            }
            if (!latestPreviewConfId) {
              await voidOpenConfirmations(db, user.id);
            }
            const updatedConstraints: StoredConstraints = {
              ...storedConstraints,
              awaiting_confirmation_id: latestPreviewConfId,
              pending_quantity: undefined,
            };
            await db
              .update(conversations)
              .set({ constraints: updatedConstraints })
              .where(eq(conversations.id, convId!));
          } catch {
            // Avoid unhandled rejection if client disconnected mid-turn
          }
        },
      });
    };

    const forwardStreamWithDeterministicPreview = async (
      writer: UIMessageStreamWriter,
      result: Awaited<ReturnType<typeof runWithModel>>,
    ) => {
      const uiStream = result.toUIMessageStream({
        onError: formatAgentError,
        messageMetadata: ({ part }) =>
          part.type === 'finish' ? { usage: part.totalUsage } : undefined,
      });
      const bufferedTextParts: Array<Parameters<UIMessageStreamWriter['write']>[0]> = [];
      const reader = uiStream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (
            value.type === 'text-start' ||
            value.type === 'text-delta' ||
            value.type === 'text-end'
          ) {
            bufferedTextParts.push(value);
          } else if (value.type === 'finish') {
            if (latestPreviewResult) {
              writeFixedText(
                writer,
                formatPreviewMessage({
                  preview: latestPreviewResult,
                  profileBudget: user.budget,
                  fallbackAddress: user.addressLine,
                }),
              );
            } else {
              const hasNonEmptyText = bufferedTextParts.some(
                (part) =>
                  part.type === 'text-delta' &&
                  typeof part.delta === 'string' &&
                  part.delta.trim().length > 0,
              );
              if (hasNonEmptyText) {
                for (const part of bufferedTextParts) {
                  writer.write(part);
                }
              } else {
                writeFixedText(
                  writer,
                  buildEmptyReplyFallback({
                    city: user.city,
                    diet: user.diet,
                    allergens: user.allergens,
                    constraints: storedConstraints,
                    hints: emptyReplyHints,
                  }),
                );
              }
            }
            writer.write(value);
          } else {
            writer.write(value);
          }
        }
      } finally {
        reader.releaseLock();
      }
      await result.consumeStream();
    };

    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        let lastErr: unknown;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            latestPreviewConfId = undefined;
            latestPreviewResult = undefined;
            const result = await runWithModel(false);
            await forwardStreamWithDeterministicPreview(writer, result);
            return;
          } catch (err) {
            lastErr = err;
            if (attempt < 2) {
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            }
          }
        }
        const fallback = getOpenRouterFallbackModel();
        if (fallback) {
          latestPreviewConfId = undefined;
          latestPreviewResult = undefined;
          const result = await runWithModel(true);
          await forwardStreamWithDeterministicPreview(writer, result);
          return;
        }
        throw lastErr;
      },
      onError: formatAgentError,
      onFinish: async () => {
        await cleanup();
      },
    });

    await pipeUIMessageStreamToResponse({
      response: res,
      stream,
      headers: { 'x-conversation-id': convId },
    });
  } catch (err) {
    await cleanup();
    if (!res.headersSent) {
      const msg = err instanceof Error ? err.message : 'Chat failed';
      res.status(500).json({ error: { code: 'AGENT_ERROR', message: msg } });
    }
  }
}
