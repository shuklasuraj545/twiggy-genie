import { eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware.js';
import { createApiToken } from '../auth/tokens.js';
import type { Database } from '../db/client.js';
import { conversations, users } from '../db/schema.js';
import { voidOpenConfirmations } from '../domain/cart.js';
import { DIETS, normalizeAllergens } from '../domain/diet.js';
import { CITY_DEFAULT_POINTS, normalizeCity } from '../domain/eta.js';

const updateProfileSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  city: z.string().min(1).optional(),
  address_line: z.string().min(1).max(300).optional(),
  lat: z.number().finite().optional(),
  lng: z.number().finite().optional(),
  diet: z.enum(DIETS).optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().int().positive().optional(),
});

export function createProfileRouter(db: Database): Router {
  const router = Router();
  const requireCookie = createAuthMiddleware(db, 'cookie');

  router.use(requireCookie);

  router.get('/', async (req, res) => {
    const [row] = await db
      .select()
      .from(users)
      .where(eq(users.id, req.authContext!.user.id));

    res.json({
      user: {
        id: row!.id,
        email: row!.email,
        name: row!.name,
        city: row!.city,
        address_line: row!.addressLine,
        lat: row!.lat,
        lng: row!.lng,
        diet: row!.diet,
        allergens: row!.allergens,
        budget: row!.budget,
      },
    });
  });

  router.put('/', async (req, res) => {
    const body = updateProfileSchema.parse(req.body);
    const updates: Partial<typeof users.$inferInsert> = {};

    if (body.name !== undefined) updates.name = body.name;
    if (body.address_line !== undefined) updates.addressLine = body.address_line;
    if (body.diet !== undefined) updates.diet = body.diet;
    if (body.budget !== undefined) updates.budget = body.budget;
    if (body.allergens !== undefined) updates.allergens = normalizeAllergens(body.allergens);
    if (body.city !== undefined) {
      const city = normalizeCity(body.city);
      updates.city = city;
      if (body.lat === undefined && body.lng === undefined) {
        const pt = CITY_DEFAULT_POINTS[city];
        updates.lat = pt.lat;
        updates.lng = pt.lng;
      }
    }
    if (body.lat !== undefined) updates.lat = body.lat;
    if (body.lng !== undefined) updates.lng = body.lng;

    const userId = req.authContext!.user.id;
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(users)
        .set(updates)
        .where(eq(users.id, userId))
        .returning();

      // Any profile change voids open order confirmations and clears awaiting_confirmation_id.
      await voidOpenConfirmations(tx as unknown as Database, userId);

      const userConvs = await tx
        .select({ id: conversations.id, constraints: conversations.constraints })
        .from(conversations)
        .where(eq(conversations.userId, userId));
      for (const conv of userConvs) {
        const c = (conv.constraints ?? {}) as Record<string, unknown>;
        if ('awaiting_confirmation_id' in c) {
          const { awaiting_confirmation_id: _, ...rest } = c;
          await tx
            .update(conversations)
            .set({ constraints: rest })
            .where(eq(conversations.id, conv.id));
        }
      }

      return row!;
    });

    res.json({
      user: {
        id: updated.id,
        email: updated.email,
        name: updated.name,
        city: updated.city,
        address_line: updated.addressLine,
        lat: updated.lat,
        lng: updated.lng,
        diet: updated.diet,
        allergens: updated.allergens,
        budget: updated.budget,
      },
    });
  });

  router.post('/token', async (req, res) => {
    const thirtyDaysSeconds = 30 * 24 * 60 * 60;
    const { token, expiresAt } = await createApiToken(
      db,
      req.authContext!.user.id,
      'external',
      thirtyDaysSeconds,
    );
    res.json({ token, expires_at: expiresAt.toISOString() });
  });

  return router;
}
