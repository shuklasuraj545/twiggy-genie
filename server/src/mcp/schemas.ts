import { fromJsonSchema, type StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { DIETS } from '../domain/diet.js';

function rewriteTypeArrays(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(rewriteTypeArrays);
  }
  if (!node || typeof node !== 'object') {
    return node;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === 'type' && Array.isArray(v)) {
      out.anyOf = v.map((t) => ({ type: t }));
    } else {
      out[k] = rewriteTypeArrays(v);
    }
  }
  return out;
}

export function toPortableSchema<T extends z.ZodType>(schema: T): StandardSchemaWithJSON<z.infer<T>> {
  const jsonSchema = rewriteTypeArrays(z.toJSONSchema(schema)) as Record<string, unknown>;
  return fromJsonSchema<z.infer<T>>(jsonSchema);
}

export const dietSchema = z.enum(DIETS);

export const extrasShape = {
  exclude_allergens: z.array(z.string()).optional(),
  require_diet: dietSchema.optional(),
};

export const dishOutputSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  variant: z.string().nullable(),
  price: z.number(),
  rating: z.number(),
  spice_level: z.number(),
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  allergens: z.array(z.string()),
  category: z.string(),
  is_light: z.boolean(),
  prep_minutes: z.number(),
  eta_minutes: z.number(),
  safe: z.boolean(),
  blocked_reasons: z.array(z.string()),
});

export const cartItemOutputSchema = z.object({
  cart_item_id: z.string(),
  dish_id: z.string(),
  name: z.string(),
  quantity: z.number(),
  unit_price: z.number(),
  line_total: z.number(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
});

export const cartOutputSchema = z.object({
  restaurant: z.object({ id: z.string(), name: z.string() }).nullable(),
  items: z.array(cartItemOutputSchema),
  total: z.number(),
  eta_minutes: z.number().nullable(),
  warnings: z.array(z.string()),
});

export const orderItemOutputSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  quantity: z.number(),
  unit_price: z.number(),
  line_total: z.number(),
});

export const orderOutputSchema = z.object({
  order_id: z.string(),
  status: z.string(),
  restaurant_name: z.string(),
  items: z.array(orderItemOutputSchema),
  total: z.number(),
  eta_minutes: z.number(),
  status_note: z.string().optional(),
  placed_at: z.string(),
  history: z.array(z.object({ status: z.string(), at: z.string() })),
});

export const searchRestaurantsInputSchema = z
  .object({
    query: z.string().optional(),
    dish_name: z.string().optional(),
    cuisine: z.string().optional(),
    category: z.string().optional(),
    meal_time: z.string().optional(),
    veg_only: z.boolean().optional(),
    light: z.boolean().optional(),
    min_spice: z.number().int().min(0).max(5).optional(),
    max_spice: z.number().int().min(0).max(5).optional(),
    max_price: z.number().int().positive().optional(),
    min_rating: z.number().min(0).max(5).optional(),
    max_eta_minutes: z.number().int().positive().optional(),
    include_unsafe: z.boolean().optional(),
    limit: z.number().int().min(1).max(20).optional(),
    require_allergens: z.array(z.string()).optional(),
    ...extrasShape,
  })
  .strict();

export const searchRestaurantsOutputSchema = z.object({
  restaurants: z.array(
    z.object({
      restaurant_id: z.string(),
      name: z.string(),
      cuisine: z.string(),
      rating: z.number(),
      price_band: z.number(),
      is_open: z.boolean(),
      eta_minutes: z.number(),
      matching_dishes: z.array(dishOutputSchema),
    }),
  ),
  hidden_count: z.number(),
  suggestion: z.string().optional(),
});

export const getMenuInputSchema = z
  .object({
    restaurant_id: z.string().min(1),
    include_unsafe: z.boolean().optional(),
    category: z.string().optional(),
    name_contains: z.string().optional(),
    max_spice: z.number().int().min(0).max(5).optional(),
    max_price: z.number().int().positive().optional(),
    ...extrasShape,
  })
  .strict();

export const getMenuOutputSchema = z.object({
  restaurant: z.object({
    restaurant_id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    rating: z.number(),
    price_band: z.number(),
    is_open: z.boolean(),
    eta_minutes: z.number(),
  }),
  dishes: z.array(dishOutputSchema),
  hidden_count: z.number(),
  hidden_reason: z.string().optional(),
  closed_message: z.string().optional(),
});

export const addToCartInputSchema = z
  .object({
    dish_id: z.string().min(1),
    restaurant_id: z.string().min(1).optional(),
    quantity: z.number().int().min(1).max(50).optional(),
    replace_cart: z.boolean().optional(),
    ...extrasShape,
  })
  .strict();

export const addToCartOutputSchema = z.object({
  cart: cartOutputSchema,
  added: z.object({
    dish_id: z.string(),
    name: z.string(),
    quantity: z.number(),
  }),
});

export const viewCartInputSchema = z.object({}).strict();

export const viewCartOutputSchema = z.object({
  cart: cartOutputSchema,
});

export const updateCartItemInputSchema = z
  .object({
    action: z.enum(['set_quantity', 'remove', 'swap']),
    cart_item_id: z.string().min(1),
    quantity: z.number().int().min(1).max(50).optional(),
    replacement_dish_id: z.string().min(1).optional(),
    require_lower_spice: z.boolean().optional(),
    ...extrasShape,
  })
  .strict();

export const updateCartItemOutputSchema = z.object({
  cart: cartOutputSchema,
});

export const previewOrderInputSchema = z
  .object({
    max_total: z.number().int().positive().optional(),
    max_eta_minutes: z.number().int().positive().optional(),
    ...extrasShape,
  })
  .strict();

export const previewOrderOutputSchema = z.object({
  confirmation_id: z.string(),
  expires_at: z.string(),
  cart: cartOutputSchema,
  total: z.number(),
  delivery_address: z.object({
    city: z.string(),
    address_line: z.string(),
    lat: z.number(),
    lng: z.number(),
  }),
  requires_high_value_confirmation: z.boolean(),
  awaiting_user_approval: z.boolean(),
  warnings: z.array(z.string()),
});

export const placeOrderInputSchema = z
  .object({
    confirmation_id: z.string().min(1),
    confirm_high_value: z.boolean().optional(),
  })
  .strict();

export const placeOrderOutputSchema = z.object({
  order: orderOutputSchema,
});

export const orderIdInputSchema = z
  .object({
    order_id: z.string().min(1),
  })
  .strict();

export const orderResultOutputSchema = z.object({
  order: orderOutputSchema,
});
