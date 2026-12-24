import crypto from 'node:crypto';
import argon2 from 'argon2';
import { and, eq, gt } from 'drizzle-orm';
import type { CookieOptions } from 'express';
import { config } from '../config.js';
import type { Database } from '../db/client.js';
import { sessions, users } from '../db/schema.js';
import type { Diet } from '../domain/diet.js';
import type { UserContext } from '../domain/search.js';
import { generateRawToken, hashToken } from './tokens.js';

export const SESSION_COOKIE_NAME = 'twiggy_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function getSessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_TTL_MS,
  };
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  return argon2.verify(hash, password);
}

export async function createSession(db: Database, userId: string): Promise<string> {
  const rawId = generateRawToken();
  const idHash = hashToken(rawId);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await db.insert(sessions).values({
    idHash,
    userId,
    expiresAt,
  });

  return rawId;
}

export async function findSessionUser(
  db: Database,
  rawSessionId: string,
): Promise<UserContext | null> {
  const idHash = hashToken(rawSessionId);
  const [row] = await db
    .select({
      id: users.id,
      city: users.city,
      addressLine: users.addressLine,
      lat: users.lat,
      lng: users.lng,
      diet: users.diet,
      allergens: users.allergens,
      budget: users.budget,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.idHash, idHash), gt(sessions.expiresAt, new Date())));

  if (!row) return null;

  return {
    id: row.id,
    city: row.city,
    addressLine: row.addressLine,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet as Diet,
    allergens: row.allergens,
    budget: row.budget,
  };
}

export async function deleteSession(db: Database, rawSessionId: string): Promise<void> {
  const idHash = hashToken(rawSessionId);
  await db.delete(sessions).where(eq(sessions.idHash, idHash));
}

// Unused crypto import guard (kept for future HMAC if needed, remove if unused)
void crypto;
