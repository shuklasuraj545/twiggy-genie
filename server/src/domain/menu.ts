import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { dishes, restaurants } from '../db/schema.js';
import { checkDishSafety, mergeDietAndAllergens, type Diet } from './diet.js';
import { DomainError } from './errors.js';
import { computeTravelMinutes, isRestaurantOpen } from './eta.js';
import { toSafeRestaurant, type SafeRestaurant } from './sanitize.js';
import { formatDishOutput, type DishOutput, type UserContext } from './search.js';

export interface MenuFilters {
  include_unsafe?: boolean;
  category?: string;
  name_contains?: string;
  max_spice?: number;
  max_price?: number;
  exclude_allergens?: string[];
  require_diet?: Diet;
}

export interface MenuResult {
  restaurant: SafeRestaurant & { eta_minutes: number };
  dishes: DishOutput[];
  hidden_count: number;
}

export async function getMenu(
  db: Database,
  user: UserContext,
  restaurantId: string,
  filters: MenuFilters = {},
): Promise<MenuResult> {
  const [rest] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId));

  if (!rest) {
    throw new DomainError('NOT_FOUND', `Restaurant ${restaurantId} not found.`);
  }

  const effective = mergeDietAndAllergens(user, {
    require_diet: filters.require_diet,
    exclude_allergens: filters.exclude_allergens,
  });

  const restDishes = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, restaurantId));

  const travelMinutes = computeTravelMinutes(user.lat, user.lng, rest.lat, rest.lng);
  const includeUnsafe = filters.include_unsafe ?? false;
  const nameFilter = filters.name_contains?.trim().toLowerCase();

  let hiddenCount = 0;
  const outputDishes: DishOutput[] = [];

  for (const d of restDishes) {
    if (filters.category && d.category !== filters.category) continue;
    if (nameFilter && !d.name.toLowerCase().includes(nameFilter)) continue;
    if (filters.max_spice !== undefined && d.spiceLevel > filters.max_spice) continue;
    if (filters.max_price !== undefined && d.price > filters.max_price) continue;

    const safety = checkDishSafety(d, effective);
    if (!safety.safe && !includeUnsafe) {
      hiddenCount += 1;
      continue;
    }

    outputDishes.push(formatDishOutput(d, travelMinutes, safety));
  }

  outputDishes.sort((a, b) => {
    if (b.rating !== a.rating) return b.rating - a.rating;
    if (a.price !== b.price) return a.price - b.price;
    return a.dish_id.localeCompare(b.dish_id);
  });

  const safeRest = toSafeRestaurant(rest);
  return {
    restaurant: {
      ...safeRest,
      is_open: isRestaurantOpen(rest),
      eta_minutes: travelMinutes,
    },
    dishes: outputDishes,
    hidden_count: hiddenCount,
  };
}
