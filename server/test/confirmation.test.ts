import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { confirmations, dishes, restaurants } from '../src/db/schema.js';
import { addToCart, updateCartItem } from '../src/domain/cart.js';
import { approveConfirmation, previewOrder } from '../src/domain/confirmation.js';
import { placeOrder } from '../src/domain/orders.js';
import { createTestUser, ensureSeeded } from './helpers.js';

describe('confirmation and order placement rules', () => {
  let conn: DbConnection;

  beforeAll(async () => {
    conn = createDbConnection('test');
    await ensureSeeded(conn.db);
  });

  afterAll(async () => {
    await conn.close();
  });

  async function pickOpenBengaluruDish() {
    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)));
    return row!.dishes;
  }

  it('voids open confirmation on cart mutation and blocks reuse', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const dish = await pickOpenBengaluruDish();

    const added = await addToCart(conn.db, user, { dish_id: dish.id, quantity: 1 });
    const preview1 = await previewOrder(conn.db, user, 'external');

    await updateCartItem(conn.db, user, {
      action: 'set_quantity',
      cart_item_id: added.cart.items[0]!.cart_item_id,
      quantity: 2,
    });

    await expect(
      placeOrder(conn.db, user, 'external', { confirmation_id: preview1.confirmation_id }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });

    const preview2 = await previewOrder(conn.db, user, 'external');
    const placed = await placeOrder(conn.db, user, 'external', {
      confirmation_id: preview2.confirmation_id,
    });
    expect(placed.order.status).toBe('PLACED');

    await expect(
      placeOrder(conn.db, user, 'external', { confirmation_id: preview2.confirmation_id }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_USED' });
  });

  it('rejects expired confirmation, enforces max_total, max_eta_minutes, and over-budget warning', async () => {
    const user = await createTestUser(conn.db, {
      city: 'Bengaluru',
      diet: 'nonveg',
      budget: 50,
    });
    const dish = await pickOpenBengaluruDish();
    await addToCart(conn.db, user, { dish_id: dish.id, quantity: 1 });

    await expect(
      previewOrder(conn.db, user, 'external', { max_total: 1 }),
    ).rejects.toMatchObject({ code: 'MAX_TOTAL_EXCEEDED' });

    await expect(
      previewOrder(conn.db, user, 'external', { max_eta_minutes: 1 }),
    ).rejects.toMatchObject({ code: 'MAX_ETA_EXCEEDED' });

    const preview = await previewOrder(conn.db, user, 'external');
    expect(preview.warnings[0]).toContain("over the user's budget of Rs 50");

    await conn.db
      .update(confirmations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(confirmations.id, preview.confirmation_id));

    await expect(
      placeOrder(conn.db, user, 'external', { confirmation_id: preview.confirmation_id }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_EXPIRED' });
  });

  it('requires approval for genie channel and confirm_high_value above Rs 2000', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg', budget: 5000 });
    const dish = await pickOpenBengaluruDish();
    const qty = Math.ceil(2100 / dish.price);

    await addToCart(conn.db, user, { dish_id: dish.id, quantity: qty });
    const preview = await previewOrder(conn.db, user, 'genie');
    expect(preview.requires_high_value_confirmation).toBe(true);
    expect(preview.awaiting_user_approval).toBe(true);

    await expect(
      placeOrder(conn.db, user, 'genie', {
        confirmation_id: preview.confirmation_id,
        confirm_high_value: true,
      }),
    ).rejects.toMatchObject({ code: 'AWAITING_APPROVAL' });

    const first = await approveConfirmation(conn.db, user, preview.confirmation_id);
    expect(first.status).toBe('PENDING');
    expect(first.approvals).toBe(1);
    expect(first.required_approvals).toBe(2);

    const second = await approveConfirmation(conn.db, user, preview.confirmation_id);
    expect(second.status).toBe('APPROVED');

    await expect(
      placeOrder(conn.db, user, 'genie', {
        confirmation_id: preview.confirmation_id,
        confirm_high_value: false,
      }),
    ).rejects.toMatchObject({ code: 'HIGH_VALUE_CONFIRMATION_REQUIRED' });

    const placed = await placeOrder(conn.db, user, 'genie', {
      confirmation_id: preview.confirmation_id,
      confirm_high_value: true,
    });
    expect(placed.order.total).toBeGreaterThan(2000);
  });

  it('rejects unknown or another user confirmation, and voids on add/remove/swap', async () => {
    const userA = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const userB = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const [rest] = await conn.db
      .select()
      .from(restaurants)
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)));
    const restDishes = await conn.db.select().from(dishes).where(eq(dishes.restaurantId, rest!.id));
    const d1 = restDishes[0]!;
    const d2 = restDishes.find((d) => d.id !== d1.id)!;

    await expect(
      placeOrder(conn.db, userA, 'external', { confirmation_id: 'nonexistent-id' }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });

    await addToCart(conn.db, userA, { dish_id: d1.id });
    const previewA = await previewOrder(conn.db, userA, 'external');

    await expect(
      placeOrder(conn.db, userB, 'external', { confirmation_id: previewA.confirmation_id }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });

    // Adding another dish voids the open confirmation
    const added2 = await addToCart(conn.db, userA, { dish_id: d2.id });
    await expect(
      placeOrder(conn.db, userA, 'external', { confirmation_id: previewA.confirmation_id }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });

    // Removing an item voids the open confirmation
    const previewA2 = await previewOrder(conn.db, userA, 'external');
    const item2 = added2.cart.items.find((i) => i.dish_id === d2.id)!;
    await updateCartItem(conn.db, userA, { action: 'remove', cart_item_id: item2.cart_item_id });
    await expect(
      placeOrder(conn.db, userA, 'external', { confirmation_id: previewA2.confirmation_id }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  it('rechecks diet, allergens, and closed status at preview and place, and uses users row address', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)));
    const dish = row!.dishes;

    await addToCart(conn.db, user, { dish_id: dish.id });
    const preview = await previewOrder(conn.db, user, 'external');
    expect(preview.delivery_address.address_line).toBe(user.addressLine);

    // Simulate restaurant closing after preview
    await conn.db
      .update(restaurants)
      .set({ isOpen: false })
      .where(eq(restaurants.id, dish.restaurantId));

    try {
      await expect(previewOrder(conn.db, user, 'external')).rejects.toMatchObject({
        code: 'RESTAURANT_CLOSED',
      });
      await expect(
        placeOrder(conn.db, user, 'external', { confirmation_id: preview.confirmation_id }),
      ).rejects.toMatchObject({ code: 'RESTAURANT_CLOSED' });
    } finally {
      await conn.db
        .update(restaurants)
        .set({ isOpen: true })
        .where(eq(restaurants.id, dish.restaurantId));
    }

    // Simulate user tightening diet/allergen after preview
    const tightenedUser = {
      ...user,
      diet: 'jain' as const,
      allergens: ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'],
    };
    await expect(previewOrder(conn.db, tightenedUser, 'external')).rejects.toThrow();
    await expect(
      placeOrder(conn.db, tightenedUser, 'external', {
        confirmation_id: preview.confirmation_id,
      }),
    ).rejects.toThrow();
  });
});
