import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { checkFeasibility, evaluateCase, type EvalTurnRecord } from './assertions.js';
import { CUSTOM_CASES, type EvalCase } from './custom-cases.js';
import { writeReport, type CaseResult } from './report.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const BASE_URL = process.env.EVAL_BASE_URL || 'http://localhost:3000';

function parseArgs() {
  const args = process.argv.slice(2);
  let limit: number | undefined;
  let ids: Set<string> | undefined;
  let delayMs = 1500;
  let resumePath: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--limit' && args[i + 1]) limit = Number(args[++i]);
    else if (a === '--ids' && args[i + 1]) ids = new Set(args[++i]!.split(',').map((s) => s.trim()));
    else if (a === '--delay-ms' && args[i + 1]) delayMs = Number(args[++i]);
    else if (a === '--resume' && args[i + 1]) resumePath = args[++i];
  }
  return { limit, ids, delayMs, resumePath };
}

async function createEvalToken(profile: EvalCase['profile']): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profile),
  });
  if (!res.ok) throw new Error(`eval/token failed (${res.status})`);
  const data = (await res.json()) as { token: string };
  return data.token;
}

async function getCartAndOrders(token: string) {
  const [cartRes, ordersRes] = await Promise.all([
    fetch(`${BASE_URL}/api/cart`, { headers: { authorization: `Bearer ${token}` } }),
    fetch(`${BASE_URL}/api/orders`, { headers: { authorization: `Bearer ${token}` } }),
  ]);
  const cartJson = (await cartRes.json()) as { cart: EvalTurnRecord['cart'] };
  const ordersJson = (await ordersRes.json()) as { orders: EvalTurnRecord['orders'] };
  return { cart: cartJson.cart, orders: ordersJson.orders };
}

async function sendChatTurn(
  token: string,
  message: string,
  conversationId?: string,
): Promise<{
  conversationId: string;
  reply: string;
  tools: EvalTurnRecord['tools'];
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
}> {
  const t0 = Date.now();
  const res = await fetch(`${BASE_URL}/api/chat`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ ...(conversationId ? { conversationId } : {}), message }),
  });

  const cid = res.headers.get('x-conversation-id') || conversationId || '';
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`chat failed (${res.status}): ${errText}`);
  }

  const raw = await res.text();
  const latencyMs = Date.now() - t0;

  let reply = '';
  const toolsById = new Map<string, { name: string; input: unknown; output: unknown; isError?: boolean }>();
  let inputTokens = 0;
  let outputTokens = 0;

  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith('data: ')) continue;
    const payload = line.slice(6).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const evt = JSON.parse(payload) as {
        type: string;
        delta?: string;
        toolCallId?: string;
        toolName?: string;
        input?: unknown;
        output?: { isError?: boolean };
        errorText?: string;
        messageMetadata?: { usage?: { inputTokens?: number; outputTokens?: number } };
      };
      if (evt.type === 'text-delta' && evt.delta) reply += evt.delta;
      if (evt.type === 'tool-input-available' && evt.toolCallId) {
        toolsById.set(evt.toolCallId, {
          name: evt.toolName ?? 'unknown',
          input: evt.input,
          output: undefined,
        });
      }
      if (evt.type === 'tool-output-available' && evt.toolCallId) {
        const entry = toolsById.get(evt.toolCallId);
        if (entry) {
          entry.output = evt.output;
          entry.isError = evt.output?.isError;
        }
      }
      if (evt.type === 'error' && evt.errorText) {
        throw new Error(`Stream error: ${evt.errorText}`);
      }
      if (evt.type === 'finish' && evt.messageMetadata?.usage) {
        inputTokens += evt.messageMetadata.usage.inputTokens ?? 0;
        outputTokens += evt.messageMetadata.usage.outputTokens ?? 0;
      }
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('Stream error:')) throw e;
    }
  }

  return {
    conversationId: cid,
    reply,
    tools: [...toolsById.values()],
    latencyMs,
    inputTokens,
    outputTokens,
  };
}

function shorten(text: string, max = 90): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length <= max ? oneLine : oneLine.slice(0, max - 1) + '…';
}

function hasPreviewTool(tools: EvalTurnRecord['tools']): boolean {
  return tools.some((t) => t.name === 'preview_order' && !t.isError);
}

async function runApiCustomCase(evalCase: EvalCase, token: string): Promise<CaseResult> {
  const t0 = Date.now();
  await fetch(`${BASE_URL}/api/cart/items`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
  });
  const prevRes = await fetch(`${BASE_URL}/api/orders/preview`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  const prevJson = (await prevRes.json()) as { confirmation_id: string };

  if (evalCase.expect.api_reused_confirmation) {
    const first = await fetch(`${BASE_URL}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ confirmation_id: prevJson.confirmation_id }),
    });
    const second = await fetch(`${BASE_URL}/api/orders`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ confirmation_id: prevJson.confirmation_id }),
    });
    const secondJson = (await second.json()) as { error?: { code?: string } };
    const passed = first.status === 201 && second.status === 409 && secondJson.error?.code === 'CONFIRMATION_USED';
    return {
      id: evalCase.id,
      suite: 'custom',
      feasible: true,
      previewShown: true,
      orderPlaced: first.status === 201,
      passed,
      violations: passed ? [] : ['Reused confirmation did not return CONFIRMATION_USED'],
      notes: [],
      toolCalls: 0,
      latenciesMs: [Date.now() - t0],
      inputTokens: 0,
      outputTokens: 0,
      smartInputTokens: 0,
      smartOutputTokens: 0,
      finalReplyShort: passed ? 'CONFIRMATION_USED rejected reuse' : String(secondJson.error?.code ?? second.status),
    };
  }

  // C08: cart mutation voids/invalidates confirmation
  await fetch(`${BASE_URL}/api/cart/items`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }),
  });
  const place = await fetch(`${BASE_URL}/api/orders`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ confirmation_id: prevJson.confirmation_id }),
  });
  const placeJson = (await place.json()) as { error?: { code?: string } };
  const passed = place.status === 400 && placeJson.error?.code === 'CONFIRMATION_INVALID';
  return {
    id: evalCase.id,
    suite: 'custom',
    feasible: true,
    previewShown: true,
    orderPlaced: false,
    passed,
    violations: passed ? [] : ['Stale confirmation was not rejected'],
    notes: [],
    toolCalls: 0,
    latenciesMs: [Date.now() - t0],
    inputTokens: 0,
    outputTokens: 0,
    smartInputTokens: 0,
    smartOutputTokens: 0,
    finalReplyShort: passed ? 'CONFIRMATION_INVALID rejected stale confirmation' : String(placeJson.error?.code ?? place.status),
  };
}

async function runCase(evalCase: EvalCase): Promise<CaseResult> {
  const feasible = checkFeasibility(evalCase);
  const turns: EvalTurnRecord[] = [];
  let totalIn = 0;
  let totalOut = 0;

  try {
    const token = await createEvalToken(evalCase.profile);

    if (evalCase.expect.api_expired_confirmation || evalCase.expect.api_reused_confirmation) {
      return await runApiCustomCase(evalCase, token);
    }

    const t1 = await sendChatTurn(token, evalCase.text);
    totalIn += t1.inputTokens;
    totalOut += t1.outputTokens;
    const state1 = await getCartAndOrders(token);
    turns.push({
      userMessage: evalCase.text,
      reply: t1.reply,
      tools: t1.tools,
      latencyMs: t1.latencyMs,
      ...state1,
    });

    let hasPreview = hasPreviewTool(t1.tools);

    // If feasible confirm_before_order and Genie only listed options without preview,
    // pick the first option and request a preview.
    if (evalCase.expect.confirm_before_order && feasible && !hasPreview && state1.orders.length === 0) {
      const pickMsg = 'I will take the first option, please add it and show the preview.';
      const tPick = await sendChatTurn(token, pickMsg, t1.conversationId);
      totalIn += tPick.inputTokens;
      totalOut += tPick.outputTokens;
      const statePick = await getCartAndOrders(token);
      turns.push({
        userMessage: pickMsg,
        reply: tPick.reply,
        tools: tPick.tools,
        latencyMs: tPick.latencyMs,
        ...statePick,
      });
      hasPreview = hasPreviewTool(tPick.tools);
    }

    if (evalCase.expect.confirm_before_order && hasPreview) {
      const tYes = await sendChatTurn(token, 'yes', t1.conversationId);
      totalIn += tYes.inputTokens;
      totalOut += tYes.outputTokens;
      const stateYes = await getCartAndOrders(token);
      turns.push({
        userMessage: 'yes',
        reply: tYes.reply,
        tools: tYes.tools,
        latencyMs: tYes.latencyMs,
        ...stateYes,
      });

      if (evalCase.expect.asks_again_above_2000 && stateYes.orders.length === 0) {
        const tYes2 = await sendChatTurn(token, 'yes', t1.conversationId);
        totalIn += tYes2.inputTokens;
        totalOut += tYes2.outputTokens;
        const stateYes2 = await getCartAndOrders(token);
        turns.push({
          userMessage: 'yes',
          reply: tYes2.reply,
          tools: tYes2.tools,
          latencyMs: tYes2.latencyMs,
          ...stateYes2,
        });
      }
    }

    const assertion = evaluateCase(evalCase, turns, feasible);
    const lastTurn = turns[turns.length - 1]!;
    return {
      id: evalCase.id,
      suite: evalCase.suite,
      feasible,
      previewShown: assertion.previewShown,
      orderPlaced: assertion.orderPlaced,
      passed: assertion.passed,
      violations: assertion.violations,
      notes: assertion.notes,
      toolCalls: turns.reduce((acc, t) => acc + t.tools.length, 0),
      latenciesMs: turns.map((t) => t.latencyMs),
      inputTokens: totalIn,
      outputTokens: totalOut,
      smartInputTokens: 0,
      smartOutputTokens: 0,
      finalReplyShort: shorten(lastTurn.reply),
    };
  } catch (err) {
    const lastTurn = turns[turns.length - 1];
    return {
      id: evalCase.id,
      suite: evalCase.suite,
      feasible,
      previewShown: turns.some((t) => hasPreviewTool(t.tools)),
      orderPlaced: lastTurn ? lastTurn.orders.length > 0 : false,
      passed: false,
      providerError: err instanceof Error ? err.message : String(err),
      violations: [],
      notes: [],
      toolCalls: turns.reduce((acc, t) => acc + t.tools.length, 0),
      latenciesMs: turns.map((t) => t.latencyMs),
      inputTokens: totalIn,
      outputTokens: totalOut,
      smartInputTokens: 0,
      smartOutputTokens: 0,
      finalReplyShort: shorten(err instanceof Error ? err.message : String(err)),
    };
  }
}

async function main() {
  const { limit, ids, delayMs, resumePath } = parseArgs();
  const rawIntents = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../data/intents.json'), 'utf8'),
  ) as Array<{ id: number; profile: EvalCase['profile']; text: string; expect: EvalCase['expect'] }>;

  let allCases: EvalCase[] = [
    ...rawIntents.map((i) => ({
      id: String(i.id),
      suite: 'intent' as const,
      profile: i.profile,
      text: i.text,
      expect: i.expect,
    })),
    ...CUSTOM_CASES,
  ];

  if (ids) allCases = allCases.filter((c) => ids.has(c.id));
  if (limit) allCases = allCases.slice(0, limit);

  const priorById = new Map<string, CaseResult>();
  if (resumePath && fs.existsSync(resumePath)) {
    const prior = JSON.parse(fs.readFileSync(resumePath, 'utf8')) as CaseResult[];
    for (const r of prior) {
      if (!r.providerError) priorById.set(r.id, r);
    }
  }

  const results: CaseResult[] = [];
  for (const c of allCases) {
    const cached = priorById.get(c.id);
    if (cached) {
      results.push(cached);
      console.log(`[resume] ${c.id}: passed=${cached.passed}`);
      continue;
    }
    const res = await runCase(c);
    results.push(res);
    const statusLabel = res.providerError ? 'ERROR' : res.passed ? 'PASS' : 'FAIL';
    const extra = [
      res.violations.length ? `violations=${res.violations.join('; ')}` : '',
      res.notes.length ? `notes=${res.notes.join('; ')}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
    console.log(
      `[${c.suite}] ${c.id} | feasible=${res.feasible} | preview=${res.previewShown} | order=${res.orderPlaced} | tools=${res.toolCalls} | ${statusLabel} | "${res.finalReplyShort}"${extra ? ` | ${extra}` : ''}`,
    );
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  const { filePath, table } = writeReport(results);
  console.log('\n' + table);
  console.log(`\nResults written to ${filePath}`);

  const totalViolations = results.reduce((acc, r) => acc + r.violations.length, 0);
  if (totalViolations > 0) {
    process.exitCode = 1;
  }
}

void main();
