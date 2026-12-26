import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { cartItems, carts, confirmations, dishes, restaurants } from '../db/schema.js';
import { checkDishSafety, formatAllergenSourceMessage, mergeDietAndAllergens, type Diet } from './diet.js';
import { DomainError } from './errors.js';
import { computeEtaMinutes, computeTravelMinutes, isRestaurantOpen } from './eta.js';
import type { UserContext } from './search.js';

export interface CartItemOutput {
  cart_item_id: string;
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  spice_level: number;
  allergens: string[];
}

export interface CartOutput {
  restaurant: { id: string; name: string } | null;
  items: CartItemOutput[];
  total: number;
  eta_minutes: number | null;
  warnings: string[];
}

export function emptyCart(): CartOutput {
  return {
    restaurant: null,
    items: [],
    total: 0,
    eta_minutes: null,
    warnings: [],
  };
}

export async function loadActiveCart(db: Database, user: UserContext): Promise<CartOutput> {
  const [cart] = await db
    .select()
    .from(carts)
    .where(and(eq(carts.userId, user.id), eq(carts.status, 'ACTIVE')));

  if (!cart) {
    return emptyCart();
  }

  const [rest] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId));

  if (!rest) {
    return emptyCart();
  }

  const rows = await db
    .select({
      cartItemId: cartItems.id,
      dishId: dishes.id,
      name: dishes.name,
      quantity: cartItems.quantity,
      price: dishes.price,
      spiceLevel: dishes.spiceLevel,
      allergens: dishes.allergens,
      prepMinutes: dishes.prepMinutes,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id));

  if (rows.length === 0) {
    return emptyCart();
  }

  const travelMinutes = computeTravelMinutes(user.lat, user.lng, rest.lat, rest.lng);
  let maxPrep = 0;
  let total = 0;

  const items: CartItemOutput[] = rows.map((row) => {
    if (row.prepMinutes > maxPrep) maxPrep = row.prepMinutes;
    const lineTotal = row.price * row.quantity;
    total += lineTotal;
    return {
      cart_item_id: row.cartItemId,
      dish_id: row.dishId,
      name: row.name,
      quantity: row.quantity,
      unit_price: row.price,
      line_total: lineTotal,
      spice_level: row.spiceLevel,
      allergens: row.allergens,
    };
  });

  items.sort((a, b) => a.dish_id.localeCompare(b.dish_id));

  const warnings: string[] = [];
  if (rest.city !== user.city) {
    warnings.push(
      `Restaurant ${rest.name} is in ${rest.city}, which differs from your city (${user.city}). Orders cannot be placed across cities.`,
    );
  }
  if (total > user.budget) {
    warnings.push(`Total Rs ${total} exceeds your budget of Rs ${user.budget}.`);
  }

  return {
    restaurant: { id: rest.id, name: rest.name },
    items,
    total,
    eta_minutes: computeEtaMinutes(maxPrep, travelMinutes),
    warnings,
  };
}

export async function voidOpenConfirmations(db: Database, userId: string): Promise<void> {
  await db
    .update(confirmations)
    .set({ status: 'VOID' })
    .where(
      and(
        eq(confirmations.userId, userId),
        inArray(confirmations.status, ['PENDING', 'APPROVED']),
      ),
    );
}

function assertDishAllowed(
  dish: typeof dishes.$inferSelect,
  rest: typeof restaurants.$inferSelect,
  user: UserContext,
  extras?: { require_diet?: Diet; exclude_allergens?: string[] },
): void {
  if (!isRestaurantOpen(rest)) {
    throw new DomainError('RESTAURANT_CLOSED', `Restaurant ${rest.name} is currently closed.`);
  }

  const effective = mergeDietAndAllergens(user, extras);
  const safety = checkDishSafety(dish, effective);

  if (!safety.allergenOk) {
    const sourceMsg = formatAllergenSourceMessage(
      safety.matchedAllergens,
      user.allergens,
      extras?.exclude_allergens,
    );
    const otherReasons = safety.blockedReasons.filter(
      (r) => !r.startsWith('Contains blocked allergen(s):'),
    );
    const message = [otherReasons.join('; '), sourceMsg].filter(Boolean).join('; ');
    throw new DomainError('ALLERGEN_BLOCKED', message, {
      dish_id: dish.id,
      allergens: dish.allergens,
    });
  }
  if (!safety.dietOk) {
    throw new DomainError('DIET_BLOCKED', safety.blockedReasons.join('; '), {
      dish_id: dish.id,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
    });
  }
}

export interface AddToCartInput {
  dish_id: string;
  restaurant_id?: string;
  quantity?: number;
  replace_cart?: boolean;
  exclude_allergens?: string[];
  require_diet?: Diet;
}

export async function addToCart(
  db: Database,
  user: UserContext,
  input: AddToCartInput,
): Promise<{ cart: CartOutput; added: { dish_id: string; name: string; quantity: number } }> {
  const quantity = input.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new DomainError('VALIDATION_ERROR', 'Quantity must be an integer between 1 and 50.');
  }

  const [dish] = await db.select().from(dishes).where(eq(dishes.id, input.dish_id));
  if (!dish) {
    throw new DomainError('NOT_FOUND', `Dish ${input.dish_id} not found.`);
  }

  if (input.restaurant_id !== undefined && input.restaurant_id !== dish.restaurantId) {
    throw new DomainError(
      'VALIDATION_ERROR',
      `Dish ${dish.id} belongs to restaurant ${dish.restaurantId}, not ${input.restaurant_id}.`,
    );
  }

  const [rest] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, dish.restaurantId));
  if (!rest) {
    throw new DomainError('NOT_FOUND', `Restaurant ${dish.restaurantId} not found.`);
  }

  // Validate dish, restaurant open, diet, and allergens BEFORE touching any existing cart.
  assertDishAllowed(dish, rest, user, {
    require_diet: input.require_diet,
    exclude_allergens: input.exclude_allergens,
  });

  await db.transaction(async (tx) => {
    let [activeCart] = await tx
      .select()
      .from(carts)
      .where(and(eq(carts.userId, user.id), eq(carts.status, 'ACTIVE')));

    if (activeCart && activeCart.restaurantId !== rest.id) {
      if (!input.replace_cart) {
        const [currentRest] = await tx
          .select()
          .from(restaurants)
          .where(eq(restaurants.id, activeCart.restaurantId));
        throw new DomainError(
          'CART_OTHER_RESTAURANT',
          `Your cart has items from ${currentRest?.name ?? activeCart.restaurantId}. Set replace_cart=true to replace it.`,
          {
            current_restaurant_id: activeCart.restaurantId,
            current_restaurant_name: currentRest?.name ?? activeCart.restaurantId,
          },
        );
      }

      await tx
        .update(carts)
        .set({ status: 'ABANDONED' })
        .where(eq(carts.id, activeCart.id));
      activeCart = undefined;
    }

    if (!activeCart) {
      const [created] = await tx
        .insert(carts)
        .values({
          userId: user.id,
          restaurantId: rest.id,
          status: 'ACTIVE',
          version: 1,
        })
        .returning();
      activeCart = created!;
    } else {
      await tx
        .update(carts)
        .set({ version: sql`${carts.version} + 1` })
        .where(eq(carts.id, activeCart.id));
    }

    const [existingItem] = await tx
      .select()
      .from(cartItems)
      .where(and(eq(cartItems.cartId, activeCart.id), eq(cartItems.dishId, dish.id)));

    if (existingItem) {
      const nextQty = existingItem.quantity + quantity;
      if (nextQty > 50) {
        throw new DomainError('VALIDATION_ERROR', 'Cart line quantity cannot exceed 50.');
      }
      await tx
        .update(cartItems)
        .set({ quantity: nextQty })
        .where(eq(cartItems.id, existingItem.id));
    } else {
      await tx.insert(cartItems).values({
        cartId: activeCart.id,
        dishId: dish.id,
        quantity,
      });
    }

    await voidOpenConfirmations(tx as unknown as Database, user.id);
  });

  const cart = await loadActiveCart(db, user);
  return {
    cart,
    added: { dish_id: dish.id, name: dish.name, quantity },
  };
}

export interface UpdateCartItemInput {
  action: 'set_quantity' | 'remove' | 'swap';
  cart_item_id: string;
  quantity?: number;
  replacement_dish_id?: string;
  require_lower_spice?: boolean;
  exclude_allergens?: string[];
  require_diet?: Diet;
}

export async function updateCartItem(
  db: Database,
  user: UserContext,
  input: UpdateCartItemInput,
): Promise<{ cart: CartOutput }> {
  await db.transaction(async (tx) => {
    const [activeCart] = await tx
      .select()
      .from(carts)
      .where(and(eq(carts.userId, user.id), eq(carts.status, 'ACTIVE')));

    if (!activeCart) {
      throw new DomainError('NOT_FOUND', 'No active cart found.');
    }

    const [item] = await tx
      .select()
      .from(cartItems)
      .where(and(eq(cartItems.id, input.cart_item_id), eq(cartItems.cartId, activeCart.id)));

    if (!item) {
      throw new DomainError('NOT_FOUND', `Cart item ${input.cart_item_id} not found.`);
    }

    if (input.action === 'remove') {
      await tx.delete(cartItems).where(eq(cartItems.id, item.id));
      const remaining = await tx
        .select()
        .from(cartItems)
        .where(eq(cartItems.cartId, activeCart.id));
      if (remaining.length === 0) {
        await tx
          .update(carts)
          .set({ status: 'ABANDONED', version: sql`${carts.version} + 1` })
          .where(eq(carts.id, activeCart.id));
      } else {
        await tx
          .update(carts)
          .set({ version: sql`${carts.version} + 1` })
          .where(eq(carts.id, activeCart.id));
      }
      await voidOpenConfirmations(tx as unknown as Database, user.id);
      return;
    }

    if (input.action === 'set_quantity') {
      const qty = input.quantity;
      if (qty === undefined || !Number.isInteger(qty) || qty < 1 || qty > 50) {
        throw new DomainError('VALIDATION_ERROR', 'Quantity must be an integer between 1 and 50.');
      }
      await tx.update(cartItems).set({ quantity: qty }).where(eq(cartItems.id, item.id));
      await tx
        .update(carts)
        .set({ version: sql`${carts.version} + 1` })
        .where(eq(carts.id, activeCart.id));
      await voidOpenConfirmations(tx as unknown as Database, user.id);
      return;
    }

    // action === 'swap'
    if (!input.replacement_dish_id) {
      throw new DomainError('VALIDATION_ERROR', 'replacement_dish_id is required for swap.');
    }
    const [currentDish] = await tx.select().from(dishes).where(eq(dishes.id, item.dishId));
    const [replacementDish] = await tx
      .select()
      .from(dishes)
      .where(eq(dishes.id, input.replacement_dish_id));
    if (!currentDish || !replacementDish) {
      throw new DomainError('NOT_FOUND', 'Dish not found for swap.');
    }

    if (replacementDish.restaurantId !== activeCart.restaurantId) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Replacement dish must belong to the same restaurant.',
      );
    }
    if (replacementDish.category !== currentDish.category) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Replacement dish must be in the same category (${currentDish.category}).`,
      );
    }
    if (input.require_lower_spice && replacementDish.spiceLevel >= currentDish.spiceLevel) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Replacement dish spice level (${replacementDish.spiceLevel}) must be strictly lower than ${currentDish.spiceLevel}.`,
      );
    }

    const [rest] = await tx
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, activeCart.restaurantId));
    if (!rest) {
      throw new DomainError('NOT_FOUND', 'Restaurant not found.');
    }

    assertDishAllowed(replacementDish, rest, user, {
      require_diet: input.require_diet,
      exclude_allergens: input.exclude_allergens,
    });

    const [existingReplacementLine] = await tx
      .select()
      .from(cartItems)
      .where(
        and(eq(cartItems.cartId, activeCart.id), eq(cartItems.dishId, replacementDish.id)),
      );

    if (existingReplacementLine && existingReplacementLine.id !== item.id) {
      const combinedQty = existingReplacementLine.quantity + item.quantity;
      if (combinedQty > 50) {
        throw new DomainError('VALIDATION_ERROR', 'Cart line quantity cannot exceed 50.');
      }
      await tx.delete(cartItems).where(eq(cartItems.id, item.id));
      await tx
        .update(cartItems)
        .set({ quantity: combinedQty })
        .where(eq(cartItems.id, existingReplacementLine.id));
    } else {
      await tx
        .update(cartItems)
        .set({ dishId: replacementDish.id })
        .where(eq(cartItems.id, item.id));
    }

    await tx
      .update(carts)
      .set({ version: sql`${carts.version} + 1` })
      .where(eq(carts.id, activeCart.id));
    await voidOpenConfirmations(tx as unknown as Database, user.id);
  });

  const cart = await loadActiveCart(db, user);
  return { cart };
}
