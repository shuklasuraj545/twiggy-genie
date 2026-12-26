import { and, desc, eq, inArray } from 'drizzle-orm';
import { config } from '../config.js';
import type { Database } from '../db/client.js';
import { carts, confirmations, orderEvents, orders, restaurants } from '../db/schema.js';
import {
  computeCartHash,
  validateCartForCheckout,
  type StoredConstraints,
} from './confirmation.js';
import { DomainError } from './errors.js';
import { emitOrderUpdate } from './events.js';
import type { UserContext } from './search.js';

export interface OrderOutput {
  order_id: string;
  status: string;
  restaurant_name: string;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
  total: number;
  eta_minutes: number;
  status_note: string;
  placed_at: string;
  history: Array<{ status: string; at: string }>;
}

function buildStatusNote(etaMinutes: number): string {
  const step = config.SIM_STEP_SECONDS;
  const totalSim = step * 4;
  return `Order status is SIMULATED and runs faster than the real ETA (${etaMinutes} minutes) for demo purposes (advances every ${step}s, reaching DELIVERED in ~${totalSim}s).`;
}

async function formatOrder(
  db: Database,
  orderRow: typeof orders.$inferSelect,
  restaurantName: string,
): Promise<OrderOutput> {
  const events = await db
    .select()
    .from(orderEvents)
    .where(eq(orderEvents.orderId, orderRow.id))
    .orderBy(orderEvents.id);

  return {
    order_id: orderRow.id,
    status: orderRow.status,
    restaurant_name: restaurantName,
    items: orderRow.items as OrderOutput['items'],
    total: orderRow.total,
    eta_minutes: orderRow.etaMinutes,
    status_note: buildStatusNote(orderRow.etaMinutes),
    placed_at: orderRow.placedAt.toISOString(),
    history: events.map((e) => ({ status: e.status, at: e.at.toISOString() })),
  };
}

export async function placeOrder(
  db: Database,
  user: UserContext,
  channel: 'external' | 'genie',
  input: { confirmation_id: string; confirm_high_value?: boolean },
  onOrderPlaced?: () => void,
): Promise<{ order: OrderOutput }> {
  const created = await db.transaction(async (tx) => {
    const [conf] = await tx
      .select()
      .from(confirmations)
      .where(eq(confirmations.id, input.confirmation_id))
      .for('update');

    if (!conf || conf.userId !== user.id) {
      throw new DomainError('CONFIRMATION_INVALID', 'Confirmation is invalid.');
    }

    if (conf.status === 'USED') {
      const [existingOrder] = await tx
        .select()
        .from(orders)
        .where(eq(orders.confirmationId, conf.id));
      throw new DomainError('CONFIRMATION_USED', 'Confirmation has already been used.', {
        order_id: existingOrder?.id,
      });
    }

    if (conf.status === 'VOID') {
      throw new DomainError('CONFIRMATION_INVALID', 'Confirmation has been voided.');
    }

    if (conf.expiresAt.getTime() <= Date.now()) {
      throw new DomainError('CONFIRMATION_EXPIRED', 'Confirmation has expired.');
    }

    if ((channel === 'genie' || conf.channel === 'genie') && conf.status !== 'APPROVED') {
      throw new DomainError(
        'AWAITING_APPROVAL',
        'Order confirmation has not been approved by the user yet.',
      );
    }

    if (conf.total > 2000 && input.confirm_high_value !== true) {
      throw new DomainError(
        'HIGH_VALUE_CONFIRMATION_REQUIRED',
        'Orders above Rs 2000 require explicit high-value confirmation.',
      );
    }

    const storedConstraints = (conf.constraints ?? {}) as StoredConstraints;
    const { cart, rest, rows, total, etaMinutes } = await validateCartForCheckout(
      tx as unknown as Database,
      user,
      storedConstraints,
    );

    if (cart.id !== conf.cartId) {
      throw new DomainError('CONFIRMATION_INVALID', 'Cart no longer matches confirmation.');
    }

    const recomputedHash = computeCartHash({
      restaurantId: rest.id,
      items: rows.map((r) => ({ dish_id: r.dishId, quantity: r.quantity, unit_price: r.price })),
      lat: user.lat,
      lng: user.lng,
      diet: user.diet,
      allergens: user.allergens,
      constraints: storedConstraints,
    });

    if (recomputedHash !== conf.cartHash) {
      throw new DomainError('CONFIRMATION_INVALID', 'Cart or profile changed after preview.');
    }

    const now = new Date();
    const nextTransitionAt = new Date(now.getTime() + config.SIM_STEP_SECONDS * 1000);
    const itemsSnapshot = rows.map((r) => ({
      dish_id: r.dishId,
      name: r.name,
      quantity: r.quantity,
      unit_price: r.price,
      line_total: r.price * r.quantity,
    }));
    const addressSnapshot = {
      city: user.city,
      address_line: user.addressLine,
      lat: user.lat,
      lng: user.lng,
    };

    const [insertedOrder] = await tx
      .insert(orders)
      .values({
        userId: user.id,
        restaurantId: rest.id,
        confirmationId: conf.id,
        status: 'PLACED',
        items: itemsSnapshot,
        total,
        address: addressSnapshot,
        etaMinutes,
        nextTransitionAt,
        placedAt: now,
        updatedAt: now,
      })
      .returning();

    await tx.insert(orderEvents).values({
      orderId: insertedOrder!.id,
      status: 'PLACED',
      at: now,
    });

    await tx
      .update(confirmations)
      .set({ status: 'USED' })
      .where(eq(confirmations.id, conf.id));

    await tx
      .update(carts)
      .set({ status: 'ORDERED' })
      .where(eq(carts.id, cart.id));

    const formatted = await formatOrder(tx as unknown as Database, insertedOrder!, rest.name);
    return { formatted, userId: user.id };
  });

  emitOrderUpdate({ ...created.formatted, user_id: created.userId });
  onOrderPlaced?.();
  return { order: created.formatted };
}

export async function getOrder(
  db: Database,
  user: UserContext,
  orderId: string,
): Promise<{ order: OrderOutput }> {
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)));

  if (!row) {
    throw new DomainError('NOT_FOUND', `Order ${orderId} not found.`);
  }

  const [rest] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, row.restaurantId));

  return { order: await formatOrder(db, row, rest?.name ?? row.restaurantId) };
}

export async function listOrders(
  db: Database,
  user: UserContext,
): Promise<{ orders: OrderOutput[] }> {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt));

  if (rows.length === 0) {
    return { orders: [] };
  }

  const restIds = [...new Set(rows.map((r) => r.restaurantId))];
  const restRows = await db
    .select()
    .from(restaurants)
    .where(inArray(restaurants.id, restIds));
  const restNameById = new Map(restRows.map((r) => [r.id, r.name]));

  const output: OrderOutput[] = [];
  for (const row of rows) {
    output.push(await formatOrder(db, row, restNameById.get(row.restaurantId) ?? row.restaurantId));
  }
  return { orders: output };
}

export async function cancelOrder(
  db: Database,
  user: UserContext,
  orderId: string,
): Promise<{ order: OrderOutput }> {
  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)))
      .for('update');

    if (!row) {
      throw new DomainError('NOT_FOUND', `Order ${orderId} not found.`);
    }

    if (row.status !== 'PLACED' && row.status !== 'ACCEPTED') {
      throw new DomainError(
        'CANNOT_CANCEL',
        `Order in status ${row.status} cannot be cancelled.`,
      );
    }

    const now = new Date();
    const [updated] = await tx
      .update(orders)
      .set({ status: 'CANCELLED', nextTransitionAt: null, updatedAt: now })
      .where(and(eq(orders.id, row.id), inArray(orders.status, ['PLACED', 'ACCEPTED'])))
      .returning();

    if (!updated) {
      throw new DomainError('CANNOT_CANCEL', 'Order could not be cancelled.');
    }

    await tx.insert(orderEvents).values({
      orderId: updated.id,
      status: 'CANCELLED',
      at: now,
    });

    const [rest] = await tx
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, updated.restaurantId));

    return await formatOrder(
      tx as unknown as Database,
      updated,
      rest?.name ?? updated.restaurantId,
    );
  });

  emitOrderUpdate({ ...result, user_id: user.id });
  return { order: result };
}
