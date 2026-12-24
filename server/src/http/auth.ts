import { eq } from 'drizzle-orm';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import {
  createSession,
  deleteSession,
  getSessionCookieOptions,
  hashPassword,
  SESSION_COOKIE_NAME,
  verifyPassword,
} from '../auth/session.js';
import type { Database } from '../db/client.js';
import { users } from '../db/schema.js';
import { DIETS, normalizeAllergens } from '../domain/diet.js';
import { DomainError } from '../domain/errors.js';
import { CITY_DEFAULT_POINTS, normalizeCity } from '../domain/eta.js';

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1).max(100),
  city: z.string().min(1),
  address_line: z.string().min(1).max(300),
  lat: z.number().finite().optional(),
  lng: z.number().finite().optional(),
  diet: z.enum(DIETS),
  allergens: z.array(z.string()).default([]),
  budget: z.number().int().positive().default(500),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const DEMO_PRESETS: Record<
  string,
  { name: string; diet: (typeof DIETS)[number]; allergens: string[]; city: string; budget: number }
> = {
  veg_peanut: {
    name: 'Demo Veg + Peanut',
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 500,
  },
  jain_gluten: {
    name: 'Demo Jain + Gluten',
    diet: 'jain',
    allergens: ['gluten'],
    city: 'Mumbai',
    budget: 600,
  },
  nonveg_egg: {
    name: 'Demo Nonveg + Egg',
    diet: 'nonveg',
    allergens: ['egg'],
    city: 'Hyderabad',
    budget: 700,
  },
  nonveg: {
    name: 'Demo Nonveg',
    diet: 'nonveg',
    allergens: [],
    city: 'Delhi',
    budget: 800,
  },
};

const demoSchema = z.object({
  preset: z.enum(['veg_peanut', 'jain_gluten', 'nonveg_egg', 'nonveg']).default('veg_peanut'),
});

export function createAuthRouter(db: Database): Router {
  const router = Router();

  const authLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
  });

  router.use(authLimiter);

  router.post('/signup', async (req, res) => {
    const body = signupSchema.parse(req.body);
    const city = normalizeCity(body.city);
    const allergens = normalizeAllergens(body.allergens);
    const point = CITY_DEFAULT_POINTS[city];
    const lat = body.lat ?? point.lat;
    const lng = body.lng ?? point.lng;
    const passwordHash = await hashPassword(body.password);

    const [existing] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, body.email.toLowerCase()));
    if (existing) {
      throw new DomainError('VALIDATION_ERROR', 'An account with this email already exists.');
    }

    const [created] = await db
      .insert(users)
      .values({
        email: body.email.toLowerCase(),
        passwordHash,
        name: body.name,
        city,
        addressLine: body.address_line,
        lat,
        lng,
        diet: body.diet,
        allergens,
        budget: body.budget,
      })
      .returning();

    const sessionId = await createSession(db, created!.id);
    res.cookie(SESSION_COOKIE_NAME, sessionId, getSessionCookieOptions());
    res.status(201).json({
      user: {
        id: created!.id,
        email: created!.email,
        name: created!.name,
        city: created!.city,
        address_line: created!.addressLine,
        lat: created!.lat,
        lng: created!.lng,
        diet: created!.diet,
        allergens: created!.allergens,
        budget: created!.budget,
      },
    });
  });

  router.post('/login', async (req, res) => {
    const body = loginSchema.parse(req.body);
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, body.email.toLowerCase()));

    if (!user || !user.passwordHash) {
      throw new DomainError('UNAUTHORIZED', 'Invalid email or password.');
    }

    const ok = await verifyPassword(user.passwordHash, body.password);
    if (!ok) {
      throw new DomainError('UNAUTHORIZED', 'Invalid email or password.');
    }

    const sessionId = await createSession(db, user.id);
    res.cookie(SESSION_COOKIE_NAME, sessionId, getSessionCookieOptions());
    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        city: user.city,
        address_line: user.addressLine,
        lat: user.lat,
        lng: user.lng,
        diet: user.diet,
        allergens: user.allergens,
        budget: user.budget,
      },
    });
  });

  router.post('/logout', async (req, res) => {
    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    const rawSession = cookies?.[SESSION_COOKIE_NAME];
    if (rawSession) {
      await deleteSession(db, rawSession);
    }
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  router.post('/demo', async (req, res) => {
    const body = demoSchema.parse(req.body ?? {});
    const preset = DEMO_PRESETS[body.preset]!;
    const city = normalizeCity(preset.city);
    const point = CITY_DEFAULT_POINTS[city];

    const [created] = await db
      .insert(users)
      .values({
        name: preset.name,
        city,
        addressLine: `${city} Central Demo Address`,
        lat: point.lat,
        lng: point.lng,
        diet: preset.diet,
        allergens: preset.allergens,
        budget: preset.budget,
      })
      .returning();

    const sessionId = await createSession(db, created!.id);
    res.cookie(SESSION_COOKIE_NAME, sessionId, getSessionCookieOptions());
    res.status(201).json({
      user: {
        id: created!.id,
        name: created!.name,
        city: created!.city,
        address_line: created!.addressLine,
        lat: created!.lat,
        lng: created!.lng,
        diet: created!.diet,
        allergens: created!.allergens,
        budget: created!.budget,
      },
    });
  });

  return router;
}
