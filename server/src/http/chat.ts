import { and, asc, eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware.js';
import type { Database } from '../db/client.js';
import { conversations, messages } from '../db/schema.js';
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

    res.json({ conversation: conv, messages: rows });
  });

  return router;
}
