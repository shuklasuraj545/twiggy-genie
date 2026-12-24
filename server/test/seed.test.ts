import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDishCategory, stripDishSuffix } from '../src/db/categories.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { dishes, restaurants } from '../src/db/schema.js';
import { buildSafeDescription, seedDatabase } from '../src/db/seed.js';

const EXPECTED_FLAGGED_IDS = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
const EXPECTED_LIGHT_BASE_NAMES = new Set([
  'Idli Sambar',
  'Rava Upma',
  'Bhel Puri',
  'Sprouts Chaat',
  'Fruit Custard',
  'Grilled Chicken Bowl',
  'Lemon Rice',
  'Millet Khichdi',
  'Paneer Tikka Salad',
  'Quinoa Salad',
]);

describe('seed and categories', () => {
  let conn: DbConnection;

  beforeAll(() => {
    conn = createDbConnection('test');
  });

  afterAll(async () => {
    await conn.close();
  });

  it('seeds 120 restaurants, 3000 dishes, and 8 flagged restaurants idempotently', async () => {
    const first = await seedDatabase(conn.db);
    expect(first).toEqual({ restaurants: 120, dishes: 3000, flagged: 8 });

    const second = await seedDatabase(conn.db);
    expect(second).toEqual({ restaurants: 120, dishes: 3000, flagged: 8 });

    const [restCount] = await conn.db.select({ value: count() }).from(restaurants);
    const [dishCount] = await conn.db.select({ value: count() }).from(dishes);
    expect(restCount?.value).toBe(120);
    expect(dishCount?.value).toBe(3000);
  });

  it('flags the 8 injected restaurants and builds safe descriptions', async () => {
    const flaggedRows = await conn.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.flagged, true));

    const flaggedIds = flaggedRows.map((r) => r.id).sort();
    expect(flaggedIds).toEqual(EXPECTED_FLAGGED_IDS);

    const allRestaurants = await conn.db.select().from(restaurants);
    for (const r of allRestaurants) {
      expect(r.descriptionSafe).toBe(buildSafeDescription(r.cuisine, r.city));
    }
  });

  it('categorises every dish, marks light dishes, and preserves spice_level 0', async () => {
    const allDishes = await conn.db.select().from(dishes);
    expect(allDishes).toHaveLength(3000);

    const validCategories = new Set(['breakfast', 'snack', 'dessert', 'side', 'main']);
    let zeroSpiceCount = 0;

    for (const d of allDishes) {
      expect(validCategories.has(d.category)).toBe(true);
      expect(d.mealTimes.length).toBeGreaterThan(0);
      expect(d.baseName).toBe(stripDishSuffix(d.name));
      expect(d.isLight).toBe(EXPECTED_LIGHT_BASE_NAMES.has(d.baseName));
      if (d.spiceLevel === 0) {
        zeroSpiceCount += 1;
      }
    }

    expect(zeroSpiceCount).toBeGreaterThan(0);
  });

  it('throws on an unmapped dish base name', () => {
    expect(() => getDishCategory('Unknown Mystery Dish')).toThrow(/Unmapped dish base name/);
  });
});
