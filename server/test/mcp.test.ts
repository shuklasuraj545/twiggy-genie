import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createApiToken } from '../src/auth/tokens.js';
import { loadConfig } from '../src/config.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { dishes, restaurants } from '../src/db/schema.js';
import { createTestUser, ensureSeeded } from './helpers.js';

describe('MCP server and tools', () => {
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

  async function connectClient(token: string): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(transport);
    return client;
  }

  it('returns 401 when /mcp is called without a bearer token', async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(401);
  });

  it('lists all 9 tools and completes full order flow with no description in output', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg', budget: 5000 });
    const { token } = await createApiToken(conn.db, user.id, 'external', 3600);
    const client = await connectClient(token);

    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'update_cart_item',
        'view_cart',
      ]);

      // Ensure no schema in tools/list uses array "type" (e.g. ["number", "null"])
      const hasTypeArray = (node: unknown): boolean => {
        if (Array.isArray(node)) return node.some(hasTypeArray);
        if (!node || typeof node !== 'object') return false;
        for (const [k, v] of Object.entries(node)) {
          if (k === 'type' && Array.isArray(v)) return true;
          if (hasTypeArray(v)) return true;
        }
        return false;
      };
      for (const tool of listed.tools) {
        expect(hasTypeArray(tool.inputSchema)).toBe(false);
        expect(hasTypeArray(tool.outputSchema)).toBe(false);
      }

      const searchRes = await client.callTool({
        name: 'search_restaurants',
        arguments: { limit: 5 },
      });
      expect(searchRes.isError).toBeFalsy();
      expect(JSON.stringify(searchRes)).not.toContain('description');

      const menuRes = await client.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: 'R001' },
      });
      expect(menuRes.isError).toBeFalsy();
      expect(JSON.stringify(menuRes)).not.toContain('description');

      const addRes = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: 'D0001', quantity: 1 },
      });
      expect(addRes.isError).toBeFalsy();
      const addStructured = addRes.structuredContent as {
        cart: { items: Array<{ cart_item_id: string }> };
      };
      const cartItemId = addStructured.cart.items[0]!.cart_item_id;

      const viewRes = await client.callTool({ name: 'view_cart', arguments: {} });
      expect(viewRes.isError).toBeFalsy();

      const updateRes = await client.callTool({
        name: 'update_cart_item',
        arguments: { action: 'set_quantity', cart_item_id: cartItemId, quantity: 2 },
      });
      expect(updateRes.isError).toBeFalsy();

      const fakePlace = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: 'fake' },
      });
      expect(fakePlace.isError).toBe(true);
      expect(JSON.stringify(fakePlace.content)).toContain('CONFIRMATION_INVALID');

      const previewRes = await client.callTool({
        name: 'preview_order',
        arguments: {},
      });
      expect(previewRes.isError).toBeFalsy();
      const confId = (previewRes.structuredContent as { confirmation_id: string }).confirmation_id;

      const placeRes = await client.callTool({
        name: 'place_order',
        arguments: { confirmation_id: confId, confirm_high_value: true },
      });
      expect(placeRes.isError).toBeFalsy();
      const placedOrder = (
        placeRes.structuredContent as { order: { order_id: string; status_note?: string } }
      ).order;
      const orderId = placedOrder.order_id;
      expect(placedOrder.status_note).toMatch(/SIMULATED/);

      const trackRes = await client.callTool({
        name: 'track_order',
        arguments: { order_id: orderId },
      });
      expect(trackRes.isError).toBeFalsy();
      expect(
        (trackRes.structuredContent as { order: { status_note?: string } }).order.status_note,
      ).toMatch(/SIMULATED/);

      const cancelRes = await client.callTool({
        name: 'cancel_order',
        arguments: { order_id: orderId },
      });
      expect(cancelRes.isError).toBeFalsy();
      expect((cancelRes.structuredContent as { order: { status: string } }).order.status).toBe(
        'CANCELLED',
      );
    } finally {
      await client.close();
    }
  });

  it('blocks allergen and diet violations over MCP add_to_cart and swap', async () => {
    const user = await createTestUser(conn.db, {
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
    });
    const { token } = await createApiToken(conn.db, user.id, 'external', 3600);
    const client = await connectClient(token);

    try {
      const openRests = await conn.db
        .select()
        .from(restaurants)
        .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)));

      let safeDishId: string | null = null;
      let nonvegDishId: string | null = null;
      let peanutDishId: string | null = null;

      for (const r of openRests) {
        const rDishes = await conn.db.select().from(dishes).where(eq(dishes.restaurantId, r.id));
        for (const s of rDishes) {
          if (s.vegType === 'veg' && !s.allergens.includes('peanut')) {
            const nv = rDishes.find((x) => x.category === s.category && x.vegType === 'nonveg');
            const pn = rDishes.find(
              (x) =>
                x.category === s.category && x.vegType === 'veg' && x.allergens.includes('peanut'),
            );
            if (nv) {
              safeDishId = s.id;
              nonvegDishId = nv.id;
              peanutDishId = pn?.id ?? null;
              break;
            }
          }
        }
        if (safeDishId) break;
      }

      expect(safeDishId).not.toBeNull();

      const blockedDiet = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: nonvegDishId! },
      });
      expect(blockedDiet.isError).toBe(true);
      expect(JSON.stringify(blockedDiet.content)).toContain('DIET_BLOCKED');

      if (peanutDishId) {
        const blockedAllergen = await client.callTool({
          name: 'add_to_cart',
          arguments: { dish_id: peanutDishId },
        });
        expect(blockedAllergen.isError).toBe(true);
        const errText = JSON.stringify(blockedAllergen.content);
        expect(errText).toContain('ALLERGEN_BLOCKED');
        expect(errText).toContain("user's saved profile");
      }

      const menuRes = await client.callTool({
        name: 'get_menu',
        arguments: { restaurant_id: 'R001' },
      });
      const menuContent = menuRes.structuredContent as {
        hidden_count: number;
        hidden_reason?: string;
      };
      if (menuContent.hidden_count > 0) {
        expect(menuContent.hidden_reason).toMatch(/diet|allergy/i);
      }

      const added = await client.callTool({
        name: 'add_to_cart',
        arguments: { dish_id: safeDishId! },
      });
      const cartItemId = (
        added.structuredContent as { cart: { items: Array<{ cart_item_id: string }> } }
      ).cart.items[0]!.cart_item_id;

      const blockedSwap = await client.callTool({
        name: 'update_cart_item',
        arguments: {
          action: 'swap',
          cart_item_id: cartItemId,
          replacement_dish_id: nonvegDishId!,
        },
      });
      expect(blockedSwap.isError).toBe(true);
      expect(JSON.stringify(blockedSwap.content)).toContain('DIET_BLOCKED');
    } finally {
      await client.close();
    }
  });

  it('does not require TEST_DATABASE_URL or GOOGLE_GENERATIVE_AI_API_KEY in production config', () => {
    const prevEnv = {
      NODE_ENV: process.env.NODE_ENV,
      TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
      GOOGLE_GENERATIVE_AI_API_KEY: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    };

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.TEST_DATABASE_URL;
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      const cfg = loadConfig();
      expect(cfg.NODE_ENV).toBe('production');
      expect(cfg.TEST_DATABASE_URL).toBeUndefined();
      expect(cfg.GOOGLE_GENERATIVE_AI_API_KEY).toBeUndefined();
    } finally {
      if (prevEnv.NODE_ENV !== undefined) process.env.NODE_ENV = prevEnv.NODE_ENV;
      if (prevEnv.TEST_DATABASE_URL !== undefined)
        process.env.TEST_DATABASE_URL = prevEnv.TEST_DATABASE_URL;
      if (prevEnv.GOOGLE_GENERATIVE_AI_API_KEY !== undefined)
        process.env.GOOGLE_GENERATIVE_AI_API_KEY = prevEnv.GOOGLE_GENERATIVE_AI_API_KEY;
    }
  });
});
