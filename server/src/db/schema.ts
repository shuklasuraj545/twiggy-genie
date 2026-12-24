import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').unique(),
  passwordHash: text('password_hash'),
  name: text('name').notNull(),
  city: text('city').notNull(),
  addressLine: text('address_line').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  diet: text('diet').notNull(),
  allergens: text('allergens').array().notNull().default(sql`'{}'::text[]`),
  budget: integer('budget').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const apiTokens = pgTable('api_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  channel: text('channel').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const sessions = pgTable('sessions', {
  idHash: text('id_hash').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const restaurants = pgTable(
  'restaurants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    city: text('city').notNull(),
    cuisine: text('cuisine').notNull(),
    descriptionRaw: text('description_raw').notNull(),
    descriptionSafe: text('description_safe').notNull(),
    flagged: boolean('flagged').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    rating: doublePrecision('rating').notNull(),
    openHours: text('open_hours').notNull(),
    isOpen: boolean('is_open').notNull(),
    priceBand: integer('price_band').notNull(),
  },
  (table) => [index('restaurants_city_idx').on(table.city)],
);

export const dishes = pgTable(
  'dishes',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    baseName: text('base_name').notNull(),
    vegType: text('veg_type').notNull(),
    jainFriendly: boolean('jain_friendly').notNull(),
    spiceLevel: integer('spice_level').notNull(),
    allergens: text('allergens').array().notNull(),
    price: integer('price').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    rating: doublePrecision('rating').notNull(),
    category: text('category').notNull(),
    mealTimes: text('meal_times').array().notNull(),
    isLight: boolean('is_light').notNull(),
  },
  (table) => [index('dishes_restaurant_id_idx').on(table.restaurantId)],
);

export const carts = pgTable(
  'carts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    status: text('status').notNull(),
    version: integer('version').notNull().default(1),
  },
  (table) => [
    uniqueIndex('carts_active_user_uidx')
      .on(table.userId)
      .where(sql`${table.status} = 'ACTIVE'`),
  ],
);

export const cartItems = pgTable(
  'cart_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    quantity: integer('quantity').notNull(),
  },
  (table) => [
    uniqueIndex('cart_items_cart_dish_uidx').on(table.cartId, table.dishId),
    check('cart_items_quantity_chk', sql`${table.quantity} >= 1 AND ${table.quantity} <= 50`),
  ],
);

export const confirmations = pgTable(
  'confirmations',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    status: text('status').notNull(),
    cartHash: text('cart_hash').notNull(),
    total: integer('total').notNull(),
    constraints: jsonb('constraints').notNull(),
    requiredApprovals: integer('required_approvals').notNull(),
    approvals: integer('approvals').notNull().default(0),
    conversationId: uuid('conversation_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('confirmations_open_user_uidx')
      .on(table.userId)
      .where(sql`${table.status} IN ('PENDING', 'APPROVED')`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    confirmationId: text('confirmation_id')
      .notNull()
      .unique()
      .references(() => confirmations.id),
    status: text('status').notNull(),
    items: jsonb('items').notNull(),
    total: integer('total').notNull(),
    address: jsonb('address').notNull(),
    etaMinutes: integer('eta_minutes').notNull(),
    nextTransitionAt: timestamp('next_transition_at', { withTimezone: true }),
    placedAt: timestamp('placed_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('orders_next_transition_at_idx').on(table.nextTransitionAt)],
);

export const orderEvents = pgTable('order_events', {
  id: serial('id').primaryKey(),
  orderId: uuid('order_id')
    .notNull()
    .references(() => orders.id, { onDelete: 'cascade' }),
  status: text('status').notNull(),
  at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
});

export const conversations = pgTable('conversations', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  constraints: jsonb('constraints').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const messages = pgTable('messages', {
  id: uuid('id').defaultRandom().primaryKey(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  parts: jsonb('parts').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});
