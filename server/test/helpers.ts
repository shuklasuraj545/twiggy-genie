import { count } from 'drizzle-orm';
import type { Database } from '../src/db/client.js';
import { restaurants, users } from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';
import type { Diet } from '../src/domain/diet.js';
import { CITY_DEFAULT_POINTS, normalizeCity } from '../src/domain/eta.js';
import type { UserContext } from '../src/domain/search.js';

export async function ensureSeeded(db: Database): Promise<void> {
  const [row] = await db.select({ value: count() }).from(restaurants);
  if ((row?.value ?? 0) < 120) {
    await seedDatabase(db);
  }
}

export async function createTestUser(
  db: Database,
  overrides?: Partial<{
    city: string;
    diet: Diet;
    allergens: string[];
    budget: number;
    lat: number;
    lng: number;
  }>,
): Promise<UserContext> {
  const city = normalizeCity(overrides?.city ?? 'Bengaluru');
  const pt = CITY_DEFAULT_POINTS[city];
  const [created] = await db
    .insert(users)
    .values({
      name: 'Test User',
      city,
      addressLine: `${city} Test Street`,
      lat: overrides?.lat ?? pt.lat,
      lng: overrides?.lng ?? pt.lng,
      diet: overrides?.diet ?? 'nonveg',
      allergens: overrides?.allergens ?? [],
      budget: overrides?.budget ?? 500,
    })
    .returning();

  return {
    id: created!.id,
    city: created!.city,
    addressLine: created!.addressLine,
    lat: created!.lat,
    lng: created!.lng,
    diet: created!.diet as Diet,
    allergens: created!.allergens,
    budget: created!.budget,
  };
}
