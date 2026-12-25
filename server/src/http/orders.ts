import { Router } from 'express';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware.js';
import type { Database } from '../db/client.js';
import { approveConfirmation, previewOrder } from '../domain/confirmation.js';
import { DIETS } from '../domain/diet.js';
import { subscribeOrderUpdates } from '../domain/events.js';
import { cancelOrder, getOrder, listOrders, placeOrder } from '../domain/orders.js';
import type { OrderSimulator } from '../domain/simulator.js';

const previewSchema = z.object({
  max_total: z.number().int().positive().optional(),
  max_eta_minutes: z.number().int().positive().optional(),
  exclude_allergens: z.array(z.string()).optional(),
  require_diet: z.enum(DIETS).optional(),
});

const placeSchema = z.object({
  confirmation_id: z.string().min(1),
  confirm_high_value: z.boolean().optional(),
});

export function createOrdersRouter(db: Database, simulator: OrderSimulator): Router {
  const router = Router();
  const requireAny = createAuthMiddleware(db, 'any');
  const requireCookie = createAuthMiddleware(db, 'cookie');

  router.get('/orders/stream', requireCookie, async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const user = req.authContext!.user;
    const current = await listOrders(db, user);
    res.write(`event: snapshot\ndata: ${JSON.stringify(current)}\n\n`);

    const unsubscribe = subscribeOrderUpdates(user.id, (event) => {
      res.write(`event: order_update\ndata: ${JSON.stringify(event)}\n\n`);
    });

    const heartbeat = setInterval(() => {
      res.write(': heartbeat\n\n');
    }, 20_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  router.post('/orders/preview', requireAny, async (req, res) => {
    const body = previewSchema.parse(req.body ?? {});
    const result = await previewOrder(db, req.authContext!.user, req.authContext!.channel, body);
    res.json(result);
  });

  router.post('/orders', requireAny, async (req, res) => {
    const body = placeSchema.parse(req.body);
    const result = await placeOrder(db, req.authContext!.user, req.authContext!.channel, body, () => {
      void simulator.reschedule();
    });
    res.status(201).json(result);
  });

  router.get('/orders', requireAny, async (req, res) => {
    const result = await listOrders(db, req.authContext!.user);
    res.json(result);
  });

  router.get('/orders/:id', requireAny, async (req, res) => {
    const result = await getOrder(db, req.authContext!.user, String(req.params.id));
    res.json(result);
  });

  router.post('/orders/:id/cancel', requireAny, async (req, res) => {
    const result = await cancelOrder(db, req.authContext!.user, String(req.params.id));
    res.json(result);
  });

  router.post('/confirmations/:id/approve', requireCookie, async (req, res) => {
    const result = await approveConfirmation(db, req.authContext!.user, String(req.params.id));
    res.json(result);
  });

  return router;
}
