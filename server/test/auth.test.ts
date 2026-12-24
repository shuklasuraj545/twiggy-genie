import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createApiToken } from '../src/auth/tokens.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { dishes, restaurants } from '../src/db/schema.js';
import { addToCart } from '../src/domain/cart.js';
import { previewOrder } from '../src/domain/confirmation.js';
import { placeOrder } from '../src/domain/orders.js';
import { createTestUser, ensureSeeded } from './helpers.js';

describe('auth, isolation, and HTTP API', () => {
  let conn: DbConnection;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    conn = createDbConnection('test');
    await ensureSeeded(conn.db);
    const { app } = createApp(conn.db);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = () => new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterAll(async () => {
    await closeServer();
    await conn.close();
  });

  it('enforces cross-user isolation on orders and cart', async () => {
    const userA = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const userB = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });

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

    const { token: tokenB } = await createApiToken(conn.db, userB.id, 'external', 3600);
    const res = await fetch(`${baseUrl}/api/orders/${placed.order.order_id}`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('rejects expired bearer tokens with 401', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'veg' });
    const { token } = await createApiToken(conn.db, user.id, 'external', -60);

    const res = await fetch(`${baseUrl}/api/restaurants`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
  });

  it('serves /api/health, /api/eval/token, and signup/login/demo cookies', async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });

    const badEval = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ diet: 'keto', city: 'Pune' }),
    });
    expect(badEval.status).toBe(400);

    const goodEval = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bangalore', budget: 500 }),
    });
    expect(goodEval.status).toBe(200);
    const evalJson = (await goodEval.json()) as { token: string };
    expect(evalJson.token.length).toBeGreaterThanOrEqual(40);

    const demoRes = await fetch(`${baseUrl}/api/auth/demo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preset: 'veg_peanut' }),
    });
    expect(demoRes.status).toBe(201);
    const cookie = demoRes.headers.get('set-cookie');
    expect(cookie).toContain('twiggy_session=');
  });
});
