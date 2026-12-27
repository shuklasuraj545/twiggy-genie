import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ZodError } from 'zod';
import type { Database } from './db/client.js';
import { DomainError } from './domain/errors.js';
import { OrderSimulator } from './domain/simulator.js';
import { createAuthRouter } from './http/auth.js';
import { createChatRouter } from './http/chat.js';
import { createCommerceRouter } from './http/commerce.js';
import { createEvalRouter } from './http/eval.js';
import { createOrdersRouter } from './http/orders.js';
import { createProfileRouter } from './http/profile.js';
import { createVoiceRouter } from './http/voice.js';
import type { AudioTranscriber } from './agent/transcribe.js';
import { createMcpExpressMiddleware } from './mcp/handler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp(
  db: Database,
  simulator: OrderSimulator = new OrderSimulator(db),
  getPort: () => number = () => 3000,
  options?: { transcriber?: AudioTranscriber },
) {
  const app = express();
  app.set('trust proxy', 1);

  app.use(express.json());
  app.use(cookieParser());

  // Health check must not query the database (Neon free compute hours).
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api/auth', createAuthRouter(db));
  app.use('/api/me', createProfileRouter(db));
  app.use('/api/eval', createEvalRouter(db));
  app.use('/api/voice', createVoiceRouter(db, options?.transcriber));
  app.use('/api', createChatRouter(db, getPort));
  app.use('/api', createCommerceRouter(db));
  app.use('/api', createOrdersRouter(db, simulator));

  const { authMiddleware, mcpHandler } = createMcpExpressMiddleware(db, simulator);
  app.all('/mcp', authMiddleware, mcpHandler);

  const webDistDir = path.resolve(__dirname, '../../web/dist');
  if (fs.existsSync(webDistDir)) {
    app.use(express.static(webDistDir));
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/mcp')) {
        next();
        return;
      }
      res.sendFile(path.join(webDistDir, 'index.html'));
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof DomainError) {
      res.status(err.status).json({ error: err.toPayload() });
      return;
    }
    if (err instanceof ZodError) {
      const msg = err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
      res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: msg } });
      return;
    }
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message } });
  });

  return { app, simulator };
}
