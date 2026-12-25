import { Router } from 'express';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware.js';
import type { Database } from '../db/client.js';
import { addToCart, loadActiveCart, updateCartItem } from '../domain/cart.js';
import { DIETS } from '../domain/diet.js';
import { getMenu } from '../domain/menu.js';
import { searchRestaurants } from '../domain/search.js';

const boolQuery = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((v) => v === true || v === 'true');

const arrayQuery = z
  .union([z.array(z.string()), z.string()])
  .transform((v) => (Array.isArray(v) ? v : v.split(',').map((s) => s.trim()).filter(Boolean)));

const searchQuerySchema = z.object({
  query: z.string().optional(),
  dish_name: z.string().optional(),
  cuisine: z.string().optional(),
  category: z.string().optional(),
  meal_time: z.string().optional(),
  veg_only: boolQuery.optional(),
  light: boolQuery.optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_price: z.coerce.number().int().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  include_unsafe: boolQuery.optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
  exclude_allergens: arrayQuery.optional(),
  require_diet: z.enum(DIETS).optional(),
});

const menuQuerySchema = z.object({
  include_unsafe: boolQuery.optional(),
  category: z.string().optional(),
  name_contains: z.string().optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_price: z.coerce.number().int().positive().optional(),
  exclude_allergens: arrayQuery.optional(),
  require_diet: z.enum(DIETS).optional(),
});

const addCartItemSchema = z.object({
  dish_id: z.string().min(1),
  restaurant_id: z.string().min(1).optional(),
  quantity: z.number().int().min(1).max(50).optional(),
  replace_cart: z.boolean().optional(),
  exclude_allergens: z.array(z.string()).optional(),
  require_diet: z.enum(DIETS).optional(),
});

const updateCartItemSchema = z.object({
  action: z.enum(['set_quantity', 'remove', 'swap']),
  quantity: z.number().int().min(1).max(50).optional(),
  replacement_dish_id: z.string().min(1).optional(),
  require_lower_spice: z.boolean().optional(),
  exclude_allergens: z.array(z.string()).optional(),
  require_diet: z.enum(DIETS).optional(),
});

export function createCommerceRouter(db: Database): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(db, 'any');

  router.use(requireAuth);

  router.get('/restaurants', async (req, res) => {
    const filters = searchQuerySchema.parse(req.query);
    const result = await searchRestaurants(db, req.authContext!.user, filters);
    res.json(result);
  });

  router.get('/restaurants/:id/menu', async (req, res) => {
    const filters = menuQuerySchema.parse(req.query);
    const result = await getMenu(db, req.authContext!.user, String(req.params.id), filters);
    res.json(result);
  });

  router.get('/cart', async (req, res) => {
    const cart = await loadActiveCart(db, req.authContext!.user);
    res.json({ cart });
  });

  router.post('/cart/items', async (req, res) => {
    const body = addCartItemSchema.parse(req.body);
    const result = await addToCart(db, req.authContext!.user, body);
    res.status(201).json(result);
  });

  router.patch('/cart/items/:id', async (req, res) => {
    const body = updateCartItemSchema.parse(req.body);
    const result = await updateCartItem(db, req.authContext!.user, {
      ...body,
      cart_item_id: String(req.params.id),
    });
    res.json(result);
  });

  return router;
}
