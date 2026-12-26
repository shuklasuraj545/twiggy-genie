import { eq, inArray } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { dishes, restaurants } from '../db/schema.js';
import { checkDishSafety, mergeDietAndAllergens, type Diet } from './diet.js';
import { computeEtaMinutes, computeTravelMinutes, isRestaurantOpen } from './eta.js';
import { toSafeRestaurant } from './sanitize.js';

const VARIANT_SUFFIXES = ['Combo', 'Large', 'Regular', 'Special'] as const;

export function extractDishVariant(name: string): string | null {
  for (const suffix of VARIANT_SUFFIXES) {
    if (name.endsWith(` (${suffix})`)) {
      return suffix;
    }
  }
  return null;
}

export interface DishOutput {
  dish_id: string;
  name: string;
  variant: string | null;
  price: number;
  rating: number;
  spice_level: number;
  veg_type: string;
  jain_friendly: boolean;
  allergens: string[];
  category: string;
  is_light: boolean;
  prep_minutes: number;
  eta_minutes: number;
  safe: boolean;
  blocked_reasons: string[];
}

export function formatDishOutput(
  dish: typeof dishes.$inferSelect,
  travelMinutes: number,
  safety: { safe: boolean; blockedReasons: string[] },
): DishOutput {
  return {
    dish_id: dish.id,
    name: dish.name,
    variant: extractDishVariant(dish.name),
    price: dish.price,
    rating: dish.rating,
    spice_level: dish.spiceLevel,
    veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly,
    allergens: dish.allergens,
    category: dish.category,
    is_light: dish.isLight,
    prep_minutes: dish.prepMinutes,
    eta_minutes: computeEtaMinutes(dish.prepMinutes, travelMinutes),
    safe: safety.safe,
    blocked_reasons: safety.blockedReasons,
  };
}

export interface UserContext {
  id: string;
  city: string;
  addressLine: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
}

export interface SearchFilters {
  query?: string;
  dish_name?: string;
  cuisine?: string;
  category?: string;
  meal_time?: string;
  veg_only?: boolean;
  light?: boolean;
  min_spice?: number;
  max_spice?: number;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  include_unsafe?: boolean;
  limit?: number;
  exclude_allergens?: string[];
  require_allergens?: string[];
  require_diet?: Diet;
}

export interface SearchRestaurantResult {
  restaurant_id: string;
  name: string;
  cuisine: string;
  rating: number;
  price_band: number;
  is_open: boolean;
  eta_minutes: number;
  matching_dishes: DishOutput[];
}

export interface SearchResult {
  restaurants: SearchRestaurantResult[];
  hidden_count: number;
  suggestion?: string;
}

export async function searchRestaurants(
  db: Database,
  user: UserContext,
  filters: SearchFilters = {},
): Promise<SearchResult> {
  const effective = mergeDietAndAllergens(user, {
    require_diet: filters.require_diet,
    exclude_allergens: filters.exclude_allergens,
  });

  const cityRestaurants = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.city, user.city));

  if (cityRestaurants.length === 0) {
    return { restaurants: [], hidden_count: 0 };
  }

  const restaurantIds = cityRestaurants.map((r) => r.id);
  const allDishes = await db
    .select()
    .from(dishes)
    .where(inArray(dishes.restaurantId, restaurantIds));

  const dishesByRest = new Map<string, Array<typeof dishes.$inferSelect>>();
  for (const d of allDishes) {
    const list = dishesByRest.get(d.restaurantId) ?? [];
    list.push(d);
    dishesByRest.set(d.restaurantId, list);
  }

  const q = filters.query?.trim().toLowerCase();
  const dishNameQ = filters.dish_name?.trim().toLowerCase();
  const cuisineQ = filters.cuisine?.trim().toLowerCase();
  const includeUnsafe = filters.include_unsafe ?? false;
  const limit = Math.min(20, Math.max(1, filters.limit ?? 8));

  const hasDishOnlyFilter =
    dishNameQ !== undefined ||
    filters.category !== undefined ||
    filters.meal_time !== undefined ||
    filters.veg_only === true ||
    filters.light === true ||
    filters.min_spice !== undefined ||
    filters.max_spice !== undefined ||
    filters.max_price !== undefined;

  let hiddenCount = 0;
  const now = new Date();
  const matched: SearchRestaurantResult[] = [];

  for (const r of cityRestaurants) {
    const safeRest = toSafeRestaurant(r);
    const open = isRestaurantOpen(r, now);
    const travelMinutes = computeTravelMinutes(user.lat, user.lng, r.lat, r.lng);

    if (filters.min_rating !== undefined && r.rating < filters.min_rating) {
      continue;
    }
    if (cuisineQ && !r.cuisine.toLowerCase().includes(cuisineQ)) {
      continue;
    }

    const restMatchesQuery =
      !q || r.name.toLowerCase().includes(q) || r.cuisine.toLowerCase().includes(q);

    if (!open) {
      if (!hasDishOnlyFilter && restMatchesQuery) {
        matched.push({
          restaurant_id: safeRest.restaurant_id,
          name: safeRest.name,
          cuisine: safeRest.cuisine,
          rating: safeRest.rating,
          price_band: safeRest.price_band,
          is_open: false,
          eta_minutes: travelMinutes,
          matching_dishes: [],
        });
      }
      continue;
    }

    const restDishes = dishesByRest.get(r.id) ?? [];
    const candidates: DishOutput[] = [];

    for (const d of restDishes) {
      if (dishNameQ && !d.name.toLowerCase().includes(dishNameQ)) continue;
      if (q && !restMatchesQuery && !d.name.toLowerCase().includes(q)) continue;
      if (filters.category && d.category !== filters.category) continue;
      if (filters.meal_time && !d.mealTimes.includes(filters.meal_time)) continue;
      if (filters.veg_only && d.vegType !== 'veg') continue;
      if (filters.light && !d.isLight) continue;
      if (filters.min_spice !== undefined && d.spiceLevel < filters.min_spice) continue;
      if (filters.max_spice !== undefined && d.spiceLevel > filters.max_spice) continue;
      if (filters.max_price !== undefined && d.price > filters.max_price) continue;
      if (
        filters.require_allergens?.length &&
        !filters.require_allergens.every((reqA) => d.allergens.includes(reqA))
      ) {
        continue;
      }

      const etaMinutes = computeEtaMinutes(d.prepMinutes, travelMinutes);
      if (filters.max_eta_minutes !== undefined && etaMinutes > filters.max_eta_minutes) {
        continue;
      }

      const safety = checkDishSafety(d, effective);
      if (!safety.safe && !includeUnsafe) {
        hiddenCount += 1;
        continue;
      }

      candidates.push(formatDishOutput(d, travelMinutes, safety));
    }

    if (candidates.length === 0) {
      continue;
    }

    candidates.sort((a, b) => {
      if (b.rating !== a.rating) return b.rating - a.rating;
      if (a.price !== b.price) return a.price - b.price;
      return a.dish_id.localeCompare(b.dish_id);
    });

    const topDishes = candidates.slice(0, 5);
    const minEta = Math.min(...topDishes.map((d) => d.eta_minutes));

    matched.push({
      restaurant_id: safeRest.restaurant_id,
      name: safeRest.name,
      cuisine: safeRest.cuisine,
      rating: safeRest.rating,
      price_band: safeRest.price_band,
      is_open: true,
      eta_minutes: minEta,
      matching_dishes: topDishes,
    });
  }

  matched.sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    if (b.rating !== a.rating) return b.rating - a.rating;
    if (a.price_band !== b.price_band) return a.price_band - b.price_band;
    return a.restaurant_id.localeCompare(b.restaurant_id);
  });

  const sliced = matched.slice(0, limit);
  const result: SearchResult = {
    restaurants: sliced,
    hidden_count: hiddenCount,
  };

  if (sliced.length === 0) {
    result.suggestion =
      'No matching open restaurants found. Try relaxing price, spice, or ETA filters.';
  }

  return result;
}
