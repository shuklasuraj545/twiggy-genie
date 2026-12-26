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
  hidden_reason?: string;
  closed_message?: string;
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
  const open = isRestaurantOpen(rest);
  const hiddenReason =
    hiddenCount > 0
      ? `${hiddenCount} dish(es) hidden because of diet (${effective.diet}) or allergy rules (${effective.allergens.length > 0 ? effective.allergens.join(', ') : 'none'}).`
      : undefined;
  return {
    restaurant: {
      ...safeRest,
      is_open: open,
      eta_minutes: travelMinutes,
    },
    dishes: outputDishes,
    hidden_count: hiddenCount,
    ...(hiddenReason ? { hidden_reason: hiddenReason } : {}),
    ...(open ? {} : { closed_message: `${safeRest.name} (${safeRest.restaurant_id}) is currently closed and cannot take orders.` }),
  };
}

const MAIN_INGREDIENTS = [
  'paneer',
  'chicken',
  'mutton',
  'egg',
  'prawn',
  'fish',
  'crab',
  'aloo',
  'dal',
  'chole',
] as const;

export function extractMainIngredient(dishName: string): string | null {
  const lower = dishName.toLowerCase();
  for (const ing of MAIN_INGREDIENTS) {
    if (new RegExp(`\\b${ing}\\b`, 'i').test(lower)) {
      return ing;
    }
  }
  return null;
}

export async function findMilderSwapOptions(
  db: Database,
  user: UserContext,
  dishId: string,
): Promise<{
  current: { dish_id: string; name: string; spice_level: number; category: string; price: number };
  sameIngredient: DishOutput[];
  fallbackSameCategory: DishOutput[];
}> {
  const [dish] = await db.select().from(dishes).where(eq(dishes.id, dishId));
  if (!dish) {
    throw new DomainError('NOT_FOUND', `Dish ${dishId} not found.`);
  }
  if (dish.spiceLevel <= 0) {
    return {
      current: {
        dish_id: dish.id,
        name: dish.name,
        spice_level: dish.spiceLevel,
        category: dish.category,
        price: dish.price,
      },
      sameIngredient: [],
      fallbackSameCategory: [],
    };
  }

  const menu = await getMenu(db, user, dish.restaurantId, {
    category: dish.category,
    max_spice: dish.spiceLevel - 1,
  });

  const candidates = menu.dishes
    .filter((d) => d.dish_id !== dish.id && d.spice_level < dish.spiceLevel)
    .sort((a, b) => {
      const priceDiff = Math.abs(a.price - dish.price) - Math.abs(b.price - dish.price);
      if (priceDiff !== 0) return priceDiff;
      if (b.rating !== a.rating) return b.rating - a.rating;
      return a.dish_id.localeCompare(b.dish_id);
    });

  const ingredient = extractMainIngredient(dish.name);
  const sameIngredient = ingredient
    ? candidates.filter((d) => extractMainIngredient(d.name) === ingredient)
    : [];
  const fallbackSameCategory = sameIngredient.length === 0 ? candidates : [];

  return {
    current: {
      dish_id: dish.id,
      name: dish.name,
      spice_level: dish.spiceLevel,
      category: dish.category,
      price: dish.price,
    },
    sameIngredient,
    fallbackSameCategory,
  };
}
