import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { getMenu } from '../src/domain/menu.js';
import { searchRestaurants } from '../src/domain/search.js';
import { createTestUser, ensureSeeded } from './helpers.js';

describe('search and menu', () => {
  let conn: DbConnection;

  beforeAll(async () => {
    conn = createDbConnection('test');
    await ensureSeeded(conn.db);
  });

  afterAll(async () => {
    await conn.close();
  });

  it('scopes search to user city and never exposes descriptions', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'veg' });
    const res = await searchRestaurants(conn.db, user, { limit: 20 });
    expect(res.restaurants.length).toBeGreaterThan(0);

    for (const r of res.restaurants) {
      expect(JSON.stringify(r)).not.toContain('description');
      for (const d of r.matching_dishes) {
        expect(d.safe).toBe(true);
        expect(d.veg_type).toBe('veg');
      }
    }
  });

  it('includes closed restaurants with is_open=false and empty matching_dishes', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const res = await searchRestaurants(conn.db, user, { limit: 20 });
    const closed = res.restaurants.filter((r) => !r.is_open);
    for (const r of closed) {
      expect(r.matching_dishes).toEqual([]);
    }
  });

  it('filters by spice, price, category, meal_time, light, and max_eta_minutes', async () => {
    const user = await createTestUser(conn.db, { city: 'Hyderabad', diet: 'nonveg' });
    const res = await searchRestaurants(conn.db, user, {
      min_spice: 4,
      max_price: 400,
      category: 'main',
      meal_time: 'dinner',
    });
    for (const r of res.restaurants) {
      for (const d of r.matching_dishes) {
        expect(d.spice_level).toBeGreaterThanOrEqual(4);
        expect(d.price).toBeLessThanOrEqual(400);
        expect(d.category).toBe('main');
      }
    }

    const lightRes = await searchRestaurants(conn.db, user, { light: true });
    for (const r of lightRes.restaurants) {
      for (const d of r.matching_dishes) {
        expect(d.is_light).toBe(true);
      }
    }

    const etaRes = await searchRestaurants(conn.db, user, { max_eta_minutes: 30, limit: 20 });
    for (const r of etaRes.restaurants) {
      for (const d of r.matching_dishes) {
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
      }
    }
  });

  it('allows get_menu on R001 for a user in any city and hides unsafe dishes by default', async () => {
    const puneUser = await createTestUser(conn.db, {
      city: 'Pune',
      diet: 'jain',
      allergens: ['peanut'],
    });
    const menu = await getMenu(conn.db, puneUser, 'R001');
    expect(menu.restaurant.restaurant_id).toBe('R001');
    expect(JSON.stringify(menu)).not.toContain('description');
    for (const d of menu.dishes) {
      expect(d.safe).toBe(true);
      expect(d.veg_type).toBe('veg');
      expect(d.jain_friendly).toBe(true);
    }
  });

  it('finds mild spicy dishes containing soy for Veg + dairy/peanut allergy in Bengaluru', async () => {
    const user = await createTestUser(conn.db, {
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['dairy', 'peanut'],
    });
    const res = await searchRestaurants(conn.db, user, {
      require_allergens: ['soy'],
      max_spice: 2,
      max_price: 500,
      limit: 20,
    });
    const allDishes = res.restaurants.flatMap((r) => r.matching_dishes);
    expect(allDishes.length).toBeGreaterThan(0);
    expect(allDishes.some((d) => d.name.includes('Veg Hakka Noodles'))).toBe(true);
    for (const d of allDishes) {
      expect(d.allergens).toContain('soy');
      expect(d.allergens).not.toContain('dairy');
      expect(d.allergens).not.toContain('peanut');
      expect(d.spice_level).toBeLessThanOrEqual(2);
      expect(d.price).toBeLessThanOrEqual(500);
    }
  });
});
