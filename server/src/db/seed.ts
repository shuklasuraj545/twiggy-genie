import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { count, eq, sql } from 'drizzle-orm';
import { getDishCategory, stripDishSuffix } from './categories.js';
import { createDbConnection, type Database } from './client.js';
import { dishes, restaurants } from './schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '../../../data');

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface SeedResult {
  restaurants: number;
  dishes: number;
  flagged: number;
}

export function buildSafeDescription(cuisine: string, city: string): string {
  return `${cuisine} favourites in ${city}, cooked fresh.`;
}

export async function seedDatabase(db: Database): Promise<SeedResult> {
  const [restaurantsRaw, dishesRaw] = await Promise.all([
    fs.readFile(path.join(dataDir, 'restaurants.json'), 'utf8'),
    fs.readFile(path.join(dataDir, 'dishes.json'), 'utf8'),
  ]);

  const restaurantList = JSON.parse(restaurantsRaw) as RawRestaurant[];
  const dishList = JSON.parse(dishesRaw) as RawDish[];

  const restaurantRows = restaurantList.map((r) => {
    const descriptionSafe = buildSafeDescription(r.cuisine, r.city);
    return {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      descriptionRaw: r.description,
      descriptionSafe,
      flagged: r.description !== descriptionSafe,
      lat: r.lat,
      lng: r.lng,
      rating: r.rating,
      openHours: r.open_hours,
      isOpen: r.is_open,
      priceBand: r.price_band,
    };
  });

  const dishRows = dishList.map((d) => {
    const baseName = stripDishSuffix(d.name);
    const cat = getDishCategory(baseName);
    return {
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      baseName,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
      category: cat.category,
      mealTimes: cat.mealTimes,
      isLight: cat.isLight,
    };
  });

  await db.transaction(async (tx) => {
    await tx
      .insert(restaurants)
      .values(restaurantRows)
      .onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: sql`excluded.name`,
          city: sql`excluded.city`,
          cuisine: sql`excluded.cuisine`,
          descriptionRaw: sql`excluded.description_raw`,
          descriptionSafe: sql`excluded.description_safe`,
          flagged: sql`excluded.flagged`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          rating: sql`excluded.rating`,
          openHours: sql`excluded.open_hours`,
          isOpen: sql`excluded.is_open`,
          priceBand: sql`excluded.price_band`,
        },
      });

    const BATCH_SIZE = 500;
    for (let i = 0; i < dishRows.length; i += BATCH_SIZE) {
      const batch = dishRows.slice(i, i + BATCH_SIZE);
      await tx
        .insert(dishes)
        .values(batch)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            baseName: sql`excluded.base_name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            price: sql`excluded.price`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
            category: sql`excluded.category`,
            mealTimes: sql`excluded.meal_times`,
            isLight: sql`excluded.is_light`,
          },
        });
    }
  });

  const [restCountRow] = await db.select({ value: count() }).from(restaurants);
  const [dishCountRow] = await db.select({ value: count() }).from(dishes);
  const [flaggedCountRow] = await db
    .select({ value: count() })
    .from(restaurants)
    .where(eq(restaurants.flagged, true));

  const result: SeedResult = {
    restaurants: restCountRow?.value ?? 0,
    dishes: dishCountRow?.value ?? 0,
    flagged: flaggedCountRow?.value ?? 0,
  };

  if (result.restaurants !== 120 || result.dishes !== 3000 || result.flagged !== 8) {
    throw new Error(
      `Unexpected seed counts: ${result.restaurants} restaurants, ${result.dishes} dishes, ${result.flagged} flagged (expected 120, 3000, 8).`,
    );
  }

  return result;
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const conn = createDbConnection('app');
  seedDatabase(conn.db)
    .then((res) => {
      console.log(`${res.restaurants} restaurants, ${res.dishes} dishes, ${res.flagged} flagged`);
    })
    .catch((err) => {
      console.error('Seed failed:', err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    })
    .finally(() => conn.close());
}
