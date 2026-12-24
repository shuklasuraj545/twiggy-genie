import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
});
