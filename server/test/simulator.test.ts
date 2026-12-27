import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createSession, SESSION_COOKIE_NAME } from '../src/auth/session.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { dishes, restaurants } from '../src/db/schema.js';
import { addToCart } from '../src/domain/cart.js';
import { previewOrder } from '../src/domain/confirmation.js';
import { cancelOrder, getOrder, placeOrder } from '../src/domain/orders.js';
import { OrderSimulator } from '../src/domain/simulator.js';
import { createTestUser, ensureSeeded } from './helpers.js';

describe('order simulator and cancellation', () => {
  let conn: DbConnection;

  beforeAll(async () => {
    conn = createDbConnection('test');
    await ensureSeeded(conn.db);
  });

  afterAll(async () => {
    await conn.close();
  });

  it('advances through all statuses with a fake clock and blocks cancel after ACCEPTED', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)));

    await addToCart(conn.db, user, { dish_id: row!.dishes.id });
    const preview = await previewOrder(conn.db, user, 'external');
    const placed = await placeOrder(conn.db, user, 'external', {
      confirmation_id: preview.confirmation_id,
    });

    const orderId = placed.order.order_id;
    let fakeNow = Date.now() + 60_000;
    const sim = new OrderSimulator(conn.db, {
      stepSeconds: 30,
      nowFn: () => new Date(fakeNow),
    });

    // PLACED -> ACCEPTED
    await sim.tick(new Date(fakeNow));
    expect((await getOrder(conn.db, user, orderId)).order.status).toBe('ACCEPTED');

    // ACCEPTED -> PREPARING
    fakeNow += 35_000;
    await sim.tick(new Date(fakeNow));
    expect((await getOrder(conn.db, user, orderId)).order.status).toBe('PREPARING');

    // Cancel must fail in PREPARING
    await expect(cancelOrder(conn.db, user, orderId)).rejects.toMatchObject({
      code: 'CANNOT_CANCEL',
    });

    // PREPARING -> OUT_FOR_DELIVERY
    fakeNow += 35_000;
    await sim.tick(new Date(fakeNow));
    expect((await getOrder(conn.db, user, orderId)).order.status).toBe('OUT_FOR_DELIVERY');

    // OUT_FOR_DELIVERY -> DELIVERED
    fakeNow += 35_000;
    await sim.tick(new Date(fakeNow));
    const delivered = (await getOrder(conn.db, user, orderId)).order;
    expect(delivered.status).toBe('DELIVERED');
    expect(delivered.history.map((h) => h.status)).toEqual([
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]);
  });

  it('allows cancelling an order in PLACED state', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)));

    await addToCart(conn.db, user, { dish_id: row!.dishes.id });
    const preview = await previewOrder(conn.db, user, 'external');
    const placed = await placeOrder(conn.db, user, 'external', {
      confirmation_id: preview.confirmation_id,
    });

    const cancelled = await cancelOrder(conn.db, user, placed.order.order_id);
    expect(cancelled.order.status).toBe('CANCELLED');
  });

  it('streams only the authenticated user orders over SSE and emits live transitions', async () => {
    const userA = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const userB = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const sessionA = await createSession(conn.db, userA.id);
    const sessionB = await createSession(conn.db, userB.id);

    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)));

    await addToCart(conn.db, userA, { dish_id: row!.dishes.id });
    const preview = await previewOrder(conn.db, userA, 'external');
    const placed = await placeOrder(conn.db, userA, 'external', {
      confirmation_id: preview.confirmation_id,
    });

    const { app } = createApp(conn.db);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // User B's snapshot must NOT contain User A's order
      const abortB = new AbortController();
      const resB = await fetch(`${baseUrl}/api/orders/stream`, {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionB}` },
        signal: abortB.signal,
      });
      const readerB = resB.body!.getReader();
      const chunkB = await readerB.read();
      const textB = new TextDecoder().decode(chunkB.value);
      expect(textB).toContain('event: snapshot');
      expect(textB).not.toContain(placed.order.order_id);
      abortB.abort();

      // User A's snapshot MUST contain their order and receive live ACCEPTED transition
      const abortA = new AbortController();
      const resA = await fetch(`${baseUrl}/api/orders/stream`, {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionA}` },
        signal: abortA.signal,
      });
      const readerA = resA.body!.getReader();
      const decoder = new TextDecoder();
      const snapChunk = await readerA.read();
      const snapText = decoder.decode(snapChunk.value);
      expect(snapText).toContain(placed.order.order_id);

      const sim = new OrderSimulator(conn.db, { stepSeconds: 30 });
      await sim.tick(new Date(Date.now() + 60_000));

      const updChunk = await readerA.read();
      const updText = decoder.decode(updChunk.value);
      expect(updText).toContain('event: order_update');
      expect(updText).toContain('ACCEPTED');
      abortA.abort();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('catches transient DB errors without unhandled rejections, logs without secrets, retries, and stops cleanly when pool closes', async () => {
    const logs: string[] = [];
    let calls = 0;

    const fakeDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async () => {
                calls += 1;
                if (calls === 1) {
                  throw Object.assign(
                    new Error('read ECONNRESET postgres://user:secret@host/db'),
                    { code: 'ECONNRESET' },
                  );
                }
                if (calls === 2) {
                  throw new Error('Cannot use a pool after calling end on the pool');
                }
                return [];
              },
            }),
          }),
        }),
      }),
    };

    const sim = new OrderSimulator(fakeDb as never, {
      retryDelayMs: 25,
      onLog: (msg) => logs.push(msg),
    });

    await expect(sim.reschedule()).resolves.toBeUndefined();
    expect(calls).toBe(1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('ECONNRESET');
    expect(logs[0]).not.toContain('postgres://');
    expect(logs[0]).not.toContain('secret');

    // Wait for retry; second call hits "pool closed" and stops cleanly.
    await new Promise((r) => setTimeout(r, 80));
    expect(calls).toBe(2);
    expect(logs).toHaveLength(1);

    // Subsequent reschedule() after pool close is a no-op.
    await sim.reschedule();
    expect(calls).toBe(2);
  });
});
