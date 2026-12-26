import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { dishes, restaurants } from '../src/db/schema.js';
import { addToCart, updateCartItem } from '../src/domain/cart.js';
import { previewOrder } from '../src/domain/confirmation.js';
import { DomainError } from '../src/domain/errors.js';
import { findMilderSwapOptions, getMenu } from '../src/domain/menu.js';
import { createTestUser, ensureSeeded } from './helpers.js';

describe('cart rules', () => {
  let conn: DbConnection;

  beforeAll(async () => {
    conn = createDbConnection('test');
    await ensureSeeded(conn.db);
  });

  afterAll(async () => {
    await conn.close();
  });

  it('blocks allergen and diet violations on add_to_cart', async () => {
    const user = await createTestUser(conn.db, {
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
    });

    const [nonvegDish] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(restaurants.isOpen, true))
      .then((rows) => rows.filter((r) => r.dishes.vegType === 'nonveg'));

    await expect(
      addToCart(conn.db, user, { dish_id: nonvegDish!.dishes.id }),
    ).rejects.toMatchObject({ code: 'DIET_BLOCKED' });

    const [peanutDish] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(restaurants.isOpen, true))
      .then((rows) =>
        rows.filter((r) => r.dishes.vegType === 'veg' && r.dishes.allergens.includes('peanut')),
      );

    await expect(
      addToCart(conn.db, user, { dish_id: peanutDish!.dishes.id }),
    ).rejects.toMatchObject({ code: 'ALLERGEN_BLOCKED' });

    const [closedRest] = await conn.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.isOpen, false));
    if (closedRest) {
      const [closedDish] = await conn.db
        .select()
        .from(dishes)
        .where(eq(dishes.restaurantId, closedRest.id));
      await expect(
        addToCart(conn.db, user, { dish_id: closedDish!.id }),
      ).rejects.toMatchObject({ code: 'RESTAURANT_CLOSED' });
    }
  });

  it('blocks allergen and diet violations on swap', async () => {
    const user = await createTestUser(conn.db, {
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
    });

    const openRests = await conn.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.isOpen, true));

    let safeDish: typeof dishes.$inferSelect | null = null;
    let nonvegSameCat: typeof dishes.$inferSelect | null = null;
    let peanutSameCat: typeof dishes.$inferSelect | null = null;

    for (const r of openRests) {
      const rDishes = await conn.db.select().from(dishes).where(eq(dishes.restaurantId, r.id));
      for (const s of rDishes) {
        if (s.vegType === 'veg' && !s.allergens.includes('peanut')) {
          const nv = rDishes.find(
            (x) =>
              x.category === s.category &&
              x.vegType === 'nonveg' &&
              !x.allergens.includes('peanut'),
          );
          const pn = rDishes.find(
            (x) => x.category === s.category && x.vegType === 'veg' && x.allergens.includes('peanut'),
          );
          if (nv) {
            safeDish = s;
            nonvegSameCat = nv;
            peanutSameCat = pn ?? null;
            break;
          }
        }
      }
      if (safeDish) break;
    }

    expect(safeDish).not.toBeNull();
    const added = await addToCart(conn.db, user, { dish_id: safeDish!.id });
    const itemId = added.cart.items[0]!.cart_item_id;

    await expect(
      updateCartItem(conn.db, user, {
        action: 'swap',
        cart_item_id: itemId,
        replacement_dish_id: nonvegSameCat!.id,
      }),
    ).rejects.toMatchObject({ code: 'DIET_BLOCKED' });

    if (peanutSameCat) {
      await expect(
        updateCartItem(conn.db, user, {
          action: 'swap',
          cart_item_id: itemId,
          replacement_dish_id: peanutSameCat.id,
        }),
      ).rejects.toMatchObject({ code: 'ALLERGEN_BLOCKED' });
    }
  });

  it('enforces single-restaurant cart, validates new dish before replacing, and checks restaurant_id', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const openRests = await conn.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.isOpen, true));
    const r1 = openRests[0]!;
    const r2 = openRests[1]!;

    const [d1] = await conn.db.select().from(dishes).where(eq(dishes.restaurantId, r1.id));
    const [d2] = await conn.db.select().from(dishes).where(eq(dishes.restaurantId, r2.id));

    await expect(
      addToCart(conn.db, user, { dish_id: d1!.id, restaurant_id: r2.id }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await addToCart(conn.db, user, { dish_id: d1!.id });

    await expect(addToCart(conn.db, user, { dish_id: d2!.id })).rejects.toMatchObject({
      code: 'CART_OTHER_RESTAURANT',
    });

    const replaced = await addToCart(conn.db, user, {
      dish_id: d2!.id,
      replace_cart: true,
    });
    expect(replaced.cart.restaurant?.id).toBe(r2.id);
    expect(replaced.cart.items).toHaveLength(1);
  });

  it('swaps within same restaurant and category with strictly lower spice', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg' });
    const openRests = await conn.db
      .select()
      .from(restaurants)
      .where(eq(restaurants.isOpen, true));

    let pair: { high: typeof dishes.$inferSelect; low: typeof dishes.$inferSelect } | null = null;
    for (const r of openRests) {
      const rDishes = await conn.db.select().from(dishes).where(eq(dishes.restaurantId, r.id));
      for (const h of rDishes) {
        const l = rDishes.find(
          (x) => x.category === h.category && x.spiceLevel < h.spiceLevel && x.id !== h.id,
        );
        if (l) {
          pair = { high: h, low: l };
          break;
        }
      }
      if (pair) break;
    }

    expect(pair).not.toBeNull();
    const added = await addToCart(conn.db, user, { dish_id: pair!.high.id, quantity: 2 });
    const itemId = added.cart.items[0]!.cart_item_id;

    // Swapping to same spice should fail when require_lower_spice=true
    await expect(
      updateCartItem(conn.db, user, {
        action: 'swap',
        cart_item_id: itemId,
        replacement_dish_id: pair!.high.id,
        require_lower_spice: true,
      }),
    ).rejects.toBeInstanceOf(DomainError);

    const swapped = await updateCartItem(conn.db, user, {
      action: 'swap',
      cart_item_id: itemId,
      replacement_dish_id: pair!.low.id,
      require_lower_spice: true,
    });
    expect(swapped.cart.items[0]!.dish_id).toBe(pair!.low.id);
    expect(swapped.cart.items[0]!.quantity).toBe(2);
  });

  it('warns when adding dish from another city and fails preview_order with WRONG_CITY', async () => {
    const puneUser = await createTestUser(conn.db, { city: 'Pune', diet: 'nonveg' });
    // R001 is in Bengaluru
    const [r001Dish] = await conn.db
      .select()
      .from(dishes)
      .where(eq(dishes.restaurantId, 'R001'));

    const added = await addToCart(conn.db, puneUser, { dish_id: r001Dish!.id });
    expect(added.cart.warnings.length).toBeGreaterThan(0);

    await expect(previewOrder(conn.db, puneUser, 'external')).rejects.toMatchObject({
      code: 'WRONG_CITY',
    });
  });

  it('offers a spice 0 dish in the same category when Paneer Butter Masala (spice 1, R049) has no milder paneer dish', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'veg' });
    // D1206 is Paneer Butter Masala (spice 1) at R049
    const menuZero = await getMenu(conn.db, user, 'R049', { category: 'main', max_spice: 0 });
    expect(menuZero.dishes.some((d) => d.spice_level === 0)).toBe(true);

    const options = await findMilderSwapOptions(conn.db, user, 'D1206');
    expect(options.current.spice_level).toBe(1);
    expect(options.sameIngredient).toHaveLength(0);
    expect(options.fallbackSameCategory.length).toBeGreaterThan(0);
    expect(options.fallbackSameCategory[0]!.spice_level).toBe(0);
    expect(options.fallbackSameCategory[0]!.dish_id).toBe('D1213');

    // D1819 is Paneer Butter Masala (Large) (spice 1, Rs 272) at R073
    // R073 has no milder paneer dish, so fallbackSameCategory[0] must be Dal Makhani (Regular) (D1809, spice 0, Rs 341)
    const r073Options = await findMilderSwapOptions(conn.db, user, 'D1819');
    expect(r073Options.current.spice_level).toBe(1);
    expect(r073Options.sameIngredient).toHaveLength(0);
    expect(r073Options.fallbackSameCategory[0]).toMatchObject({
      dish_id: 'D1809',
      name: 'Dal Makhani (Regular)',
      spice_level: 0,
      price: 341,
    });
  });
});
