import { and, count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { dishes, orders, restaurants } from '../src/db/schema.js';
import { addToCart } from '../src/domain/cart.js';
import { previewOrder } from '../src/domain/confirmation.js';
import { placeOrder } from '../src/domain/orders.js';
import { createTestUser, ensureSeeded } from './helpers.js';

describe('place_order concurrency', () => {
  let conn: DbConnection;

  beforeAll(async () => {
    conn = createDbConnection('test');
    await ensureSeeded(conn.db);
  });

  afterAll(async () => {
    await conn.close();
  });

  it('creates exactly one order when two place_order calls run in parallel', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)));

    await addToCart(conn.db, user, { dish_id: row!.dishes.id, quantity: 1 });
    const preview = await previewOrder(conn.db, user, 'external');

    const results = await Promise.allSettled([
      placeOrder(conn.db, user, 'external', { confirmation_id: preview.confirmation_id }),
      placeOrder(conn.db, user, 'external', { confirmation_id: preview.confirmation_id }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 'CONFIRMATION_USED',
    });

    const [orderCount] = await conn.db
      .select({ value: count() })
      .from(orders)
      .where(eq(orders.userId, user.id));
    expect(orderCount?.value).toBe(1);
  });
});
