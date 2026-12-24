import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { createApiToken } from '../auth/tokens.js';
import type { Database } from '../db/client.js';
import { users } from '../db/schema.js';
import { DIETS, normalizeAllergens } from '../domain/diet.js';
import { CITY_DEFAULT_POINTS, normalizeCity } from '../domain/eta.js';

const evalTokenSchema = z.object({
  diet: z.enum(DIETS),
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1),
  budget: z.number().int().positive().default(500),
});

export function createEvalRouter(db: Database): Router {
  const router = Router();

  const evalLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: true,
    legacyHeaders: false,
  });

  router.post('/token', evalLimiter, async (req, res) => {
    const body = evalTokenSchema.parse(req.body);
    const city = normalizeCity(body.city);
    const allergens = normalizeAllergens(body.allergens);
    const point = CITY_DEFAULT_POINTS[city];

    const [created] = await db
      .insert(users)
      .values({
        name: `Eval User (${city})`,
        city,
        addressLine: `${city} Eval Default Address`,
        lat: point.lat,
        lng: point.lng,
        diet: body.diet,
        allergens,
        budget: body.budget,
      })
      .returning();

    const thirtyDaysSeconds = 30 * 24 * 60 * 60;
    const { token } = await createApiToken(db, created!.id, 'external', thirtyDaysSeconds);
    res.json({ token });
  });

  return router;
}
