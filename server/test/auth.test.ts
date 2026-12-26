import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createApiToken } from '../src/auth/tokens.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { confirmations, conversations, dishes, messages, restaurants } from '../src/db/schema.js';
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

  it('enforces cross-user isolation on orders, cart, and REST allergen/diet guardrails', async () => {
    const userA = await createTestUser(conn.db, {
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
    });
    const userB = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });

    const { token: tokenA } = await createApiToken(conn.db, userA.id, 'external', 3600);
    const { token: tokenB } = await createApiToken(conn.db, userB.id, 'external', 3600);

    // REST path blocks nonveg dish for veg userA
    const [nonvegRow] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)))
      .then((rows) => rows.filter((r) => r.dishes.vegType === 'nonveg'));

    const blockedAdd = await fetch(`${baseUrl}/api/cart/items`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ dish_id: nonvegRow!.dishes.id }),
    });
    expect(blockedAdd.status).toBe(422);

    const [vegRow] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)))
      .then((rows) =>
        rows.filter((r) => r.dishes.vegType === 'veg' && !r.dishes.allergens.includes('peanut')),
      );

    const added = await addToCart(conn.db, userA, { dish_id: vegRow!.dishes.id });
    const itemId = added.cart.items[0]!.cart_item_id;

    // User B cannot mutate User A's cart item
    const crossCartPatch = await fetch(`${baseUrl}/api/cart/items/${itemId}`, {
      method: 'PATCH',
      headers: {
        authorization: `Bearer ${tokenB}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ action: 'remove' }),
    });
    expect(crossCartPatch.status).toBe(404);

    // User B's cart is empty
    const cartB = await fetch(`${baseUrl}/api/cart`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    const cartBJson = (await cartB.json()) as { cart: { items: unknown[] } };
    expect(cartBJson.cart.items).toHaveLength(0);

    const preview = await previewOrder(conn.db, userA, 'external');
    const placed = await placeOrder(conn.db, userA, 'external', {
      confirmation_id: preview.confirmation_id,
    });

    // User B cannot read or cancel User A's order
    const res = await fetch(`${baseUrl}/api/orders/${placed.order.order_id}`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('NOT_FOUND');

    const cancelCross = await fetch(`${baseUrl}/api/orders/${placed.order.order_id}/cancel`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(cancelCross.status).toBe(404);

    // User B's order list is empty
    const listB = await fetch(`${baseUrl}/api/orders`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    const listBJson = (await listB.json()) as { orders: unknown[] };
    expect(listBJson.orders).toHaveLength(0);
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

  it('allows http://localhost:5173 in development, rejects it in production, and always rejects unknown origins', async () => {
    const demoRes = await fetch(`${baseUrl}/api/auth/demo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ preset: 'veg_peanut' }),
    });
    const setCookie = demoRes.headers.get('set-cookie')!;
    const sessionCookie = setCookie.split(';')[0]!;

    const prevEnv = process.env.NODE_ENV;
    try {
      // Development allows http://localhost:5173
      process.env.NODE_ENV = 'development';
      const devAllowed = await fetch(`${baseUrl}/api/me`, {
        method: 'PUT',
        headers: {
          cookie: sessionCookie,
          origin: 'http://localhost:5173',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Dev Origin User' }),
      });
      expect(devAllowed.status).toBe(200);

      // Unknown origin rejected in development
      const devEvil = await fetch(`${baseUrl}/api/me`, {
        method: 'PUT',
        headers: {
          cookie: sessionCookie,
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Evil User' }),
      });
      expect(devEvil.status).toBe(401);

      // Production rejects http://localhost:5173 and unknown origins, allows PUBLIC_BASE_URL
      process.env.NODE_ENV = 'production';
      const prodDevOrigin = await fetch(`${baseUrl}/api/me`, {
        method: 'PUT',
        headers: {
          cookie: sessionCookie,
          origin: 'http://localhost:5173',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Prod Dev Origin' }),
      });
      expect(prodDevOrigin.status).toBe(401);

      const prodEvil = await fetch(`${baseUrl}/api/me`, {
        method: 'PUT',
        headers: {
          cookie: sessionCookie,
          origin: 'https://evil.example',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Prod Evil' }),
      });
      expect(prodEvil.status).toBe(401);

      const prodPublic = await fetch(`${baseUrl}/api/me`, {
        method: 'PUT',
        headers: {
          cookie: sessionCookie,
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Prod Public Origin' }),
      });
      expect(prodPublic.status).toBe(200);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }
  });

  it('supports signup, profile update voiding pending confirmation, and MCP token creation', async () => {
    const email = `signup-${Date.now()}@example.com`;
    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Asha',
        email,
        password: 'password123',
        city: 'Bengaluru',
        address_line: '12 MG Road, Bengaluru',
        diet: 'veg',
        allergens: [],
        budget: 500,
      }),
    });
    expect(signupRes.status).toBe(201);
    const cookie = signupRes.headers.get('set-cookie')!.split(';')[0]!;
    const signupJson = (await signupRes.json()) as { user: { id: string } };

    // Mint MCP token via cookie
    const tokenRes = await fetch(`${baseUrl}/api/me/token`, {
      method: 'POST',
      headers: { cookie, origin: 'http://localhost:5173' },
    });
    expect(tokenRes.status).toBe(200);
    const tokenJson = (await tokenRes.json()) as { token: string; expires_at: string };
    expect(tokenJson.token.length).toBeGreaterThanOrEqual(40);

    // Add a veg dish and create a pending preview
    const [vegRow] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)))
      .then((rows) => rows.filter((r) => r.dishes.vegType === 'veg'));

    const userObj = {
      id: signupJson.user.id,
      city: 'Bengaluru',
      addressLine: '12 MG Road, Bengaluru',
      lat: 12.96801,
      lng: 77.5871,
      diet: 'veg' as const,
      allergens: [],
      budget: 500,
    };
    await addToCart(conn.db, userObj, { dish_id: vegRow!.dishes.id });
    const preview = await previewOrder(conn.db, userObj, 'external');

    // Update profile -> must void the pending confirmation
    const updateRes = await fetch(`${baseUrl}/api/me`, {
      method: 'PUT',
      headers: {
        cookie,
        origin: 'http://localhost:5173',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ address_line: '99 Indiranagar, Bengaluru', budget: 400 }),
    });
    expect(updateRes.status).toBe(200);

    // Using the old confirmation_id must now fail with CONFIRMATION_INVALID
    const placeRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tokenJson.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ confirmation_id: preview.confirmation_id }),
    });
    expect(placeRes.status).toBe(400);
    const placeJson = (await placeRes.json()) as { error: { code: string } };
    expect(placeJson.error.code).toBe('CONFIRMATION_INVALID');
  });

  it('isolates GET /api/conversations/:id so users can only load their own conversations', async () => {
    const userA = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'veg' });
    const userB = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'veg' });
    const { token: tokenA } = await createApiToken(conn.db, userA.id, 'external', 3600);
    const { token: tokenB } = await createApiToken(conn.db, userB.id, 'external', 3600);

    const [conv] = await conn.db
      .insert(conversations)
      .values({ userId: userA.id, constraints: {} })
      .returning();
    await conn.db.insert(messages).values({
      conversationId: conv!.id,
      role: 'user',
      parts: { role: 'user', content: 'hello genie' },
    });

    const ownRes = await fetch(`${baseUrl}/api/conversations/${conv!.id}`, {
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(ownRes.status).toBe(200);
    const ownJson = (await ownRes.json()) as { messages: Array<{ role: string }> };
    expect(ownJson.messages).toHaveLength(1);

    const otherRes = await fetch(`${baseUrl}/api/conversations/${conv!.id}`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(otherRes.status).toBe(404);
  });

  it('returns pendingConfirmation metadata with high-value step progress and null when expired', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg', budget: 5000 });
    const { token } = await createApiToken(conn.db, user.id, 'external', 3600);
    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)));
    const dish = row!.dishes;
    const qty = Math.ceil(2100 / dish.price);

    const [conv] = await conn.db
      .insert(conversations)
      .values({ userId: user.id, constraints: {} })
      .returning();

    await addToCart(conn.db, user, { dish_id: dish.id, quantity: qty });
    const preview = await previewOrder(conn.db, user, 'genie', { conversation_id: conv!.id });

    await conn.db
      .update(conversations)
      .set({ constraints: { awaiting_confirmation_id: preview.confirmation_id } })
      .where(eq(conversations.id, conv!.id));

    const res1 = await fetch(`${baseUrl}/api/conversations/${conv!.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res1.status).toBe(200);
    const json1 = (await res1.json()) as {
      pendingConfirmation: {
        id: string;
        approvals: number;
        required_approvals: number;
        requires_high_value_confirmation: boolean;
      } | null;
    };
    expect(json1.pendingConfirmation).toMatchObject({
      id: preview.confirmation_id,
      approvals: 0,
      required_approvals: 2,
      requires_high_value_confirmation: true,
    });

    // After first approval, GET /api/conversations/:id reports Step 2 of 2 (approvals: 1)
    const { approveConfirmation } = await import('../src/domain/confirmation.js');
    await approveConfirmation(conn.db, user, preview.confirmation_id);

    const res2 = await fetch(`${baseUrl}/api/conversations/${conv!.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const json2 = (await res2.json()) as {
      pendingConfirmation: { approvals: number; required_approvals: number } | null;
    };
    expect(json2.pendingConfirmation).toMatchObject({
      approvals: 1,
      required_approvals: 2,
    });

    // Voided preview must return null
    await conn.db
      .update(confirmations)
      .set({ status: 'VOID' })
      .where(eq(confirmations.id, preview.confirmation_id));

    const res3 = await fetch(`${baseUrl}/api/conversations/${conv!.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const json3 = (await res3.json()) as { pendingConfirmation: unknown };
    expect(json3.pendingConfirmation).toBeNull();
  });
});
