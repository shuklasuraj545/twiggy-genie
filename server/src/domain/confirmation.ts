import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { config } from '../config.js';
import type { Database } from '../db/client.js';
import { cartItems, carts, confirmations, dishes, restaurants } from '../db/schema.js';
import { loadActiveCart, voidOpenConfirmations, type CartOutput } from './cart.js';
import { checkDishSafety, formatAllergenSourceMessage, mergeDietAndAllergens, type Diet } from './diet.js';
import { DomainError } from './errors.js';
import { computeEtaMinutes, computeTravelMinutes, isRestaurantOpen } from './eta.js';
import type { UserContext } from './search.js';

export interface PendingSwapOffer {
  cart_item_id: string;
  replacement_dish_id: string;
  replacement_name: string;
  require_lower_spice: boolean;
}

export interface StoredConstraints {
  exclude_allergens?: string[];
  require_diet?: Diet;
  max_total?: number;
  max_eta_minutes?: number;
  awaiting_confirmation_id?: string;
  pending_swap?: PendingSwapOffer;
  pending_quantity?: number;
}

export function computeCartHash(params: {
  restaurantId: string;
  items: Array<{ dish_id: string; quantity: number; unit_price: number }>;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  constraints: StoredConstraints;
}): string {
  const sortedItems = [...params.items]
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
    .map((i) => ({ dish_id: i.dish_id, quantity: i.quantity, unit_price: i.unit_price }));

  const canonical = JSON.stringify({
    restaurant_id: params.restaurantId,
    items: sortedItems,
    address: { lat: params.lat, lng: params.lng },
    profile: { diet: params.diet, allergens: [...params.allergens].sort() },
    constraints: {
      exclude_allergens: [...(params.constraints.exclude_allergens ?? [])].sort(),
      require_diet: params.constraints.require_diet ?? null,
      max_total: params.constraints.max_total ?? null,
      max_eta_minutes: params.constraints.max_eta_minutes ?? null,
    },
  });

  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export interface PreviewOrderInput {
  max_total?: number;
  max_eta_minutes?: number;
  exclude_allergens?: string[];
  require_diet?: Diet;
  conversation_id?: string;
}

export interface PreviewOrderOutput {
  confirmation_id: string;
  expires_at: string;
  cart: CartOutput;
  total: number;
  delivery_address: { city: string; address_line: string; lat: number; lng: number };
  requires_high_value_confirmation: boolean;
  awaiting_user_approval: boolean;
  warnings: string[];
}

export async function validateCartForCheckout(
  db: Database,
  user: UserContext,
  constraints: StoredConstraints,
) {
  const [cart] = await db
    .select()
    .from(carts)
    .where(and(eq(carts.userId, user.id), eq(carts.status, 'ACTIVE')));

  if (!cart) {
    throw new DomainError('CART_EMPTY', 'Your cart is empty.');
  }

  const [rest] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId));
  if (!rest) {
    throw new DomainError('NOT_FOUND', 'Restaurant not found.');
  }

  if (rest.city !== user.city) {
    throw new DomainError(
      'WRONG_CITY',
      `Restaurant ${rest.name} is in ${rest.city}, but your delivery city is ${user.city}.`,
    );
  }

  if (!isRestaurantOpen(rest)) {
    throw new DomainError('RESTAURANT_CLOSED', `Restaurant ${rest.name} is currently closed.`);
  }

  const rows = await db
    .select({
      dishId: dishes.id,
      name: dishes.name,
      quantity: cartItems.quantity,
      price: dishes.price,
      prepMinutes: dishes.prepMinutes,
      vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly,
      allergens: dishes.allergens,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cart.id));

  if (rows.length === 0) {
    throw new DomainError('CART_EMPTY', 'Your cart is empty.');
  }

  const effective = mergeDietAndAllergens(user, {
    require_diet: constraints.require_diet,
    exclude_allergens: constraints.exclude_allergens,
  });

  let total = 0;
  let maxPrep = 0;

  for (const row of rows) {
    const safety = checkDishSafety(row, effective);
    if (!safety.allergenOk) {
      const sourceMsg = formatAllergenSourceMessage(
        safety.matchedAllergens,
        user.allergens,
        constraints.exclude_allergens,
      );
      const otherReasons = safety.blockedReasons.filter(
        (r) => !r.startsWith('Contains blocked allergen(s):'),
      );
      const message = [otherReasons.join('; '), sourceMsg].filter(Boolean).join('; ');
      throw new DomainError('ALLERGEN_BLOCKED', message, {
        dish_id: row.dishId,
      });
    }
    if (!safety.dietOk) {
      throw new DomainError('DIET_BLOCKED', safety.blockedReasons.join('; '), {
        dish_id: row.dishId,
      });
    }
    total += row.price * row.quantity;
    if (row.prepMinutes > maxPrep) maxPrep = row.prepMinutes;
  }

  const travelMinutes = computeTravelMinutes(user.lat, user.lng, rest.lat, rest.lng);
  const etaMinutes = computeEtaMinutes(maxPrep, travelMinutes);

  if (constraints.max_total !== undefined && total > constraints.max_total) {
    throw new DomainError(
      'MAX_TOTAL_EXCEEDED',
      `Order total Rs ${total} exceeds max total of Rs ${constraints.max_total}.`,
      { total, max_total: constraints.max_total },
    );
  }

  if (constraints.max_eta_minutes !== undefined && etaMinutes > constraints.max_eta_minutes) {
    throw new DomainError(
      'MAX_ETA_EXCEEDED',
      `Estimated delivery time (${etaMinutes} min) exceeds max ETA of ${constraints.max_eta_minutes} min.`,
      { eta_minutes: etaMinutes, max_eta_minutes: constraints.max_eta_minutes },
    );
  }

  return {
    cart,
    rest,
    rows,
    total,
    etaMinutes,
  };
}

export async function previewOrder(
  db: Database,
  user: UserContext,
  channel: 'external' | 'genie',
  input: PreviewOrderInput = {},
): Promise<PreviewOrderOutput> {
  const storedConstraints: StoredConstraints = {
    max_total: input.max_total,
    max_eta_minutes: input.max_eta_minutes,
    exclude_allergens: input.exclude_allergens,
    require_diet: input.require_diet,
  };

  const { cart, rest, rows, total } = await validateCartForCheckout(
    db,
    user,
    storedConstraints,
  );

  const cartHash = computeCartHash({
    restaurantId: rest.id,
    items: rows.map((r) => ({ dish_id: r.dishId, quantity: r.quantity, unit_price: r.price })),
    lat: user.lat,
    lng: user.lng,
    diet: user.diet,
    allergens: user.allergens,
    constraints: storedConstraints,
  });

  const confirmationId = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + config.CONFIRMATION_TTL_SECONDS * 1000);
  const requiredApprovals = total > 2000 ? 2 : 1;

  await db.transaction(async (tx) => {
    await voidOpenConfirmations(tx as unknown as Database, user.id);
    await tx.insert(confirmations).values({
      id: confirmationId,
      userId: user.id,
      cartId: cart.id,
      channel,
      status: 'PENDING',
      cartHash,
      total,
      constraints: storedConstraints,
      requiredApprovals,
      approvals: 0,
      conversationId: input.conversation_id ?? null,
      expiresAt,
    });
  });

  const cartOutput = await loadActiveCart(db, user);
  const warnings: string[] = [];
  if (total > user.budget) {
    warnings.push(
      `Total Rs ${total} is over the user's budget of Rs ${user.budget}. Tell the user and get a clear yes before place_order.`,
    );
  }

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    cart: cartOutput,
    total,
    delivery_address: {
      city: user.city,
      address_line: user.addressLine,
      lat: user.lat,
      lng: user.lng,
    },
    requires_high_value_confirmation: total > 2000,
    awaiting_user_approval: channel === 'genie',
    warnings,
  };
}

export async function approveConfirmation(
  db: Database,
  user: UserContext,
  confirmationId: string,
): Promise<{
  confirmation_id: string;
  status: string;
  approvals: number;
  required_approvals: number;
}> {
  return db.transaction(async (tx) => {
    const [conf] = await tx
      .select()
      .from(confirmations)
      .where(and(eq(confirmations.id, confirmationId), eq(confirmations.userId, user.id)))
      .for('update');

    if (!conf || conf.status === 'VOID') {
      throw new DomainError('CONFIRMATION_INVALID', 'Confirmation is invalid or voided.');
    }
    if (conf.status === 'USED') {
      throw new DomainError('CONFIRMATION_USED', 'Confirmation has already been used.');
    }
    if (conf.expiresAt.getTime() <= Date.now()) {
      throw new DomainError('CONFIRMATION_EXPIRED', 'Confirmation has expired.');
    }

    const nextApprovals = conf.approvals + 1;
    const nextStatus = nextApprovals >= conf.requiredApprovals ? 'APPROVED' : 'PENDING';

    await tx
      .update(confirmations)
      .set({ approvals: nextApprovals, status: nextStatus })
      .where(eq(confirmations.id, conf.id));

    return {
      confirmation_id: conf.id,
      status: nextStatus,
      approvals: nextApprovals,
      required_approvals: conf.requiredApprovals,
    };
  });
}
