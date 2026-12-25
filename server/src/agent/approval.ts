import { and, desc, eq, gt, inArray } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { confirmations } from '../db/schema.js';
import { approveConfirmation } from '../domain/confirmation.js';
import type { UserContext } from '../domain/search.js';

const APPROVAL_PHRASES = new Set([
  'yes',
  'yes please',
  'y',
  'confirm',
  'confirm order',
  'place order',
  'place the order',
  'go ahead',
  'haan',
  'haan ji',
  'order kar do',
  'kar do',
  'ok',
  'okay',
  'sure',
  'yep',
  'yes confirm',
  'yes order it',
  'yes place the order',
  'theek hai',
]);

const REJECTION_PHRASES = new Set(['no', 'cancel', 'nahi']);

function normalizeWholeMessage(message: string): string {
  return message
    .trim()
    .replace(/^[.,!?\s]+|[.,!?\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function isApprovalMessage(message: string): boolean {
  return APPROVAL_PHRASES.has(normalizeWholeMessage(message));
}

export function isRejectionMessage(message: string): boolean {
  return REJECTION_PHRASES.has(normalizeWholeMessage(message));
}

const EDIT_OR_INTENT_HINT =
  /\b(add|remove|delete|swap|replace|change|make it|less|more|spicy|mild|search|find|show|menu|price|eta|minutes|cancel|track|status|order|instead|another|different|under|below|within|no |without )\b/i;

export type PendingApprovalOutcome =
  | { kind: 'none' }
  | { kind: 'needs_second_approval'; message: string }
  | { kind: 'approved'; confirmationId: string; confirmHighValue: boolean }
  | { kind: 'rejected'; message: string }
  | { kind: 'unclear'; message: string };

export async function handlePendingApproval(
  db: Database,
  user: UserContext,
  conversationId: string,
  userMessage: string,
): Promise<PendingApprovalOutcome> {
  const now = new Date();
  const [pending] = await db
    .select()
    .from(confirmations)
    .where(
      and(
        eq(confirmations.userId, user.id),
        eq(confirmations.conversationId, conversationId),
        inArray(confirmations.status, ['PENDING']),
        gt(confirmations.expiresAt, now),
      ),
    )
    .orderBy(desc(confirmations.createdAt))
    .limit(1);

  if (!pending) {
    return { kind: 'none' };
  }

  if (isApprovalMessage(userMessage)) {
    const res = await approveConfirmation(db, user, pending.id);
    if (res.approvals < res.required_approvals) {
      return {
        kind: 'needs_second_approval',
        message:
          'The order total is above ₹2,000. Please confirm once more by replying "yes" to place the order.',
      };
    }
    return {
      kind: 'approved',
      confirmationId: pending.id,
      confirmHighValue: pending.total > 2000,
    };
  }

  if (isRejectionMessage(userMessage)) {
    await db
      .update(confirmations)
      .set({ status: 'VOID' })
      .where(eq(confirmations.id, pending.id));
    return {
      kind: 'rejected',
      message: 'Okay, I have cancelled that order preview. Let me know what you would like to change.',
    };
  }

  // If the user is clearly asking to edit cart/search/constraints, let the agent handle it.
  if (EDIT_OR_INTENT_HINT.test(userMessage)) {
    return { kind: 'none' };
  }

  return {
    kind: 'unclear',
    message: 'Your order preview is waiting for confirmation. Please reply "yes" to place the order, or "no" to cancel.',
  };
}
