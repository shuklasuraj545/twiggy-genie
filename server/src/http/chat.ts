import { and, asc, eq, gt } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware.js';
import type { Database } from '../db/client.js';
import { confirmations, conversations, messages } from '../db/schema.js';
import type { StoredConstraints } from '../domain/confirmation.js';
import { DomainError } from '../domain/errors.js';
import { runGenieChat } from '../agent/run.js';

const chatBodySchema = z.object({
  conversationId: z.string().uuid().optional(),
  message: z.string().min(1).max(2000),
});

export function createChatRouter(db: Database, getPort: () => number): Router {
  const router = Router();
  const requireAny = createAuthMiddleware(db, 'any');

  router.post('/chat', requireAny, async (req, res) => {
    const body = chatBodySchema.parse(req.body);
    await runGenieChat({
      db,
      user: req.authContext!.user,
      conversationId: body.conversationId,
      userMessage: body.message,
      port: getPort(),
      res,
    });
  });

  router.get('/conversations/:id', requireAny, async (req, res) => {
    const convId = String(req.params.id);
    const [conv] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, convId), eq(conversations.userId, req.authContext!.user.id)));

    if (!conv) {
      throw new DomainError('NOT_FOUND', 'Conversation not found.');
    }

    const rows = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conv.id))
      .orderBy(asc(messages.createdAt));

    const stored = (conv.constraints ?? {}) as StoredConstraints;
    let pendingConfirmation: {
      id: string;
      total: number;
      expires_at: string;
      approvals: number;
      required_approvals: number;
      requires_high_value_confirmation: boolean;
    } | null = null;

    if (stored.awaiting_confirmation_id) {
      const [conf] = await db
        .select()
        .from(confirmations)
        .where(
          and(
            eq(confirmations.id, stored.awaiting_confirmation_id),
            eq(confirmations.userId, req.authContext!.user.id),
            eq(confirmations.conversationId, conv.id),
            eq(confirmations.status, 'PENDING'),
            gt(confirmations.expiresAt, new Date()),
          ),
        );
      if (conf) {
        pendingConfirmation = {
          id: conf.id,
          total: conf.total,
          expires_at: conf.expiresAt.toISOString(),
          approvals: conf.approvals,
          required_approvals: conf.requiredApprovals,
          requires_high_value_confirmation: conf.total > 2000,
        };
      }
    }

    res.json({ conversation: conv, messages: rows, pendingConfirmation });
  });

  return router;
}
