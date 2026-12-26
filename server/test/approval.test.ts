import { and, count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  handlePendingApproval,
  isApprovalMessage,
  isRejectionMessage,
} from '../src/agent/approval.js';
import {
  extractConstraints,
  mergeConversationConstraints,
} from '../src/agent/constraints.js';
import { createDbConnection, type DbConnection } from '../src/db/client.js';
import { conversations, dishes, orders, restaurants } from '../src/db/schema.js';
import { addToCart, voidOpenConfirmations } from '../src/domain/cart.js';
import { previewOrder } from '../src/domain/confirmation.js';
import { createTestUser, ensureSeeded } from './helpers.js';

describe('approval matching and pending confirmation flow', () => {
  let conn: DbConnection;

  beforeAll(async () => {
    conn = createDbConnection('test');
    await ensureSeeded(conn.db);
  });

  afterAll(async () => {
    await conn.close();
  });

  it('matches all whole-message approval and rejection phrases and rejects partial ones', () => {
    const validApprovals = [
      'yes',
      'Yes!',
      'yes please',
      'y',
      'confirm',
      'confirm order',
      'place order',
      'place the order',
      'go ahead',
      'haan',
      'haan ji',
      'order kar do',
      'kar do',
      'ok',
      'okay',
      'sure',
      'yep',
      'yes confirm',
      'yes order it',
      'yes place the order',
      'theek hai',
    ];
    for (const phrase of validApprovals) {
      expect(isApprovalMessage(phrase)).toBe(true);
    }

    expect(isApprovalMessage('Yes but make it two')).toBe(false);
    expect(isApprovalMessage('yes please add a brownie')).toBe(false);

    expect(isRejectionMessage('no')).toBe(true);
    expect(isRejectionMessage('cancel')).toBe(true);
    expect(isRejectionMessage('nahi')).toBe(true);
    expect(isRejectionMessage('no, make it spicy')).toBe(false);
  });

  it('requires two approvals above Rs 2000 and prompts "yes" on unclear reply', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'nonveg', budget: 5000 });
    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)));
    const dish = row!.dishes;
    const qty = Math.ceil(2100 / dish.price);

    const [conv] = await conn.db
      .insert(conversations)
      .values({ userId: user.id, constraints: {} })
      .returning();

    await addToCart(conn.db, user, { dish_id: dish.id, quantity: qty });
    const preview = await previewOrder(conn.db, user, 'genie', {
      conversation_id: conv!.id,
    });

    const unclear = await handlePendingApproval(
      conn.db,
      user,
      conv!.id,
      'hmm',
      preview.confirmation_id,
    );
    expect(unclear.kind).toBe('unclear');

    const maybe = await handlePendingApproval(
      conn.db,
      user,
      conv!.id,
      'maybe',
      preview.confirmation_id,
    );
    expect(maybe.kind).toBe('unclear');

    // Non-yes/no requests must pass through to the model and never count as approval
    const otherOption = await handlePendingApproval(
      conn.db,
      user,
      conv!.id,
      'any other option',
      preview.confirmation_id,
    );
    expect(otherOption.kind).toBe('none');

    const swapReq = await handlePendingApproval(
      conn.db,
      user,
      conv!.id,
      'swap it for something less spicy',
      preview.confirmation_id,
    );
    expect(swapReq.kind).toBe('none');

    const first = await handlePendingApproval(
      conn.db,
      user,
      conv!.id,
      'ok',
      preview.confirmation_id,
    );
    expect(first.kind).toBe('needs_second_approval');
    if (first.kind === 'needs_second_approval') {
      expect(first.message).toContain('Step 2 of 2');
    }

    const second = await handlePendingApproval(
      conn.db,
      user,
      conv!.id,
      'theek hai',
      preview.confirmation_id,
    );
    expect(second).toEqual({
      kind: 'approved',
      confirmationId: preview.confirmation_id,
      confirmHighValue: true,
    });
  });

  it('never approves an order on "yes" after a swap question (awaiting_confirmation_id cleared)', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'veg', budget: 500 });
    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)))
      .then((rows) => rows.filter((r) => r.dishes.vegType === 'veg'));

    const [conv] = await conn.db
      .insert(conversations)
      .values({ userId: user.id, constraints: {} })
      .returning();

    await addToCart(conn.db, user, { dish_id: row!.dishes.id, quantity: 1 });
    await previewOrder(conn.db, user, 'genie', { conversation_id: conv!.id });

    // Genie asked a swap question instead of confirmation, so awaitingConfirmationId is undefined.
    const outcome = await handlePendingApproval(conn.db, user, conv!.id, 'yes', undefined);
    expect(outcome.kind).toBe('none');
  });

  it('after preview, "how long will it take?" voids confirmation and "yes" creates a fresh preview instead of placing an order', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'veg', budget: 500 });
    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)))
      .then((rows) => rows.filter((r) => r.dishes.vegType === 'veg'));

    const [conv] = await conn.db
      .insert(conversations)
      .values({ userId: user.id, constraints: {} })
      .returning();

    await addToCart(conn.db, user, { dish_id: row!.dishes.id, quantity: 1 });
    const preview1 = await previewOrder(conn.db, user, 'genie', { conversation_id: conv!.id });

    // User asks "how long will it take?" -> non-preview turn voids open confirmation & clears awaiting_confirmation_id
    await voidOpenConfirmations(conn.db, user.id);

    // User then says "yes" -> must NOT approve or place an order
    const outcome = await handlePendingApproval(conn.db, user, conv!.id, 'yes', undefined);
    expect(outcome.kind).toBe('none');

    const [orderCount] = await conn.db
      .select({ value: count() })
      .from(orders)
      .where(eq(orders.userId, user.id));
    expect(orderCount?.value).toBe(0);

    // Instead, server issues a fresh preview with a new confirmation_id
    const preview2 = await previewOrder(conn.db, user, 'genie', { conversation_id: conv!.id });
    expect(preview2.confirmation_id).not.toBe(preview1.confirmation_id);
  });

  it('never raises limit or places an order on "yes" alone; raising limit to 1000 requires a fresh preview and separate "yes"', async () => {
    const user = await createTestUser(conn.db, { city: 'Bengaluru', diet: 'veg', budget: 1500 });
    const [row] = await conn.db
      .select()
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, 'Bengaluru'), eq(restaurants.isOpen, true)))
      .then((rows) => rows.filter((r) => r.dishes.vegType === 'veg' && r.dishes.price >= 200 && r.dishes.price <= 300));

    const [conv] = await conn.db
      .insert(conversations)
      .values({ userId: user.id, constraints: { max_total: 300 } })
      .returning();

    // 3 portions -> total between 600 and 900, exceeding max_total=300
    await addToCart(conn.db, user, { dish_id: row!.dishes.id, quantity: 3 });

    // preview_order with max_total=300 must reject with MAX_TOTAL_EXCEEDED
    await expect(
      previewOrder(conn.db, user, 'genie', { conversation_id: conv!.id, max_total: 300 }),
    ).rejects.toMatchObject({ code: 'MAX_TOTAL_EXCEEDED' });

    // "yes" alone does not raise the limit or approve any order
    const yesOutcome = await handlePendingApproval(conn.db, user, conv!.id, 'yes', undefined);
    expect(yesOutcome.kind).toBe('none');

    // User says "exceed the budget to 1000" -> constraint updates to 1000, limitChanged=true
    const merged = mergeConversationConstraints(
      { max_total: 300 },
      extractConstraints('exceed the budget to 1000'),
    );
    expect(merged.limitChanged).toBe(true);
    expect(merged.next.max_total).toBe(1000);

    // Fresh preview succeeds at 1000, and still no order is placed yet
    const freshPreview = await previewOrder(conn.db, user, 'genie', {
      conversation_id: conv!.id,
      max_total: merged.next.max_total,
    });
    expect(freshPreview.confirmation_id).toBeTruthy();

    const [orderCountBeforeYes] = await conn.db
      .select({ value: count() })
      .from(orders)
      .where(eq(orders.userId, user.id));
    expect(orderCountBeforeYes?.value).toBe(0);

    // Separate "yes" now approves that fresh preview
    const approved = await handlePendingApproval(
      conn.db,
      user,
      conv!.id,
      'yes',
      freshPreview.confirmation_id,
    );
    expect(approved).toEqual({
      kind: 'approved',
      confirmationId: freshPreview.confirmation_id,
      confirmHighValue: false,
    });
  });
});
