import crypto from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { apiTokens, users } from '../db/schema.js';
import type { Diet } from '../domain/diet.js';
import type { UserContext } from '../domain/search.js';

export type TokenChannel = 'external' | 'genie';

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateRawToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export async function createApiToken(
  db: Database,
  userId: string,
  channel: TokenChannel,
  ttlSeconds: number,
): Promise<{ token: string; expiresAt: Date }> {
  const token = generateRawToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

  await db.insert(apiTokens).values({
    userId,
    tokenHash,
    channel,
    expiresAt,
  });

  return { token, expiresAt };
}

export interface AuthenticatedToken {
  userId: string;
  channel: TokenChannel;
  expiresAt: Date;
  user: UserContext;
}

export async function findLiveToken(
  db: Database,
  rawToken: string,
): Promise<AuthenticatedToken | null> {
  const tokenHash = hashToken(rawToken);
  const now = new Date();

  const [row] = await db
    .select({
      userId: apiTokens.userId,
      channel: apiTokens.channel,
      expiresAt: apiTokens.expiresAt,
      city: users.city,
      addressLine: users.addressLine,
      lat: users.lat,
      lng: users.lng,
      diet: users.diet,
      allergens: users.allergens,
      budget: users.budget,
    })
    .from(apiTokens)
    .innerJoin(users, eq(apiTokens.userId, users.id))
    .where(
      and(
        eq(apiTokens.tokenHash, tokenHash),
        isNull(apiTokens.revokedAt),
        gt(apiTokens.expiresAt, now),
      ),
    );

  if (!row) {
    return null;
  }

  return {
    userId: row.userId,
    channel: row.channel as TokenChannel,
    expiresAt: row.expiresAt,
    user: {
      id: row.userId,
      city: row.city,
      addressLine: row.addressLine,
      lat: row.lat,
      lng: row.lng,
      diet: row.diet as Diet,
      allergens: row.allergens,
      budget: row.budget,
    },
  };
}

export async function revokeToken(db: Database, rawToken: string): Promise<void> {
  const tokenHash = hashToken(rawToken);
  await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(eq(apiTokens.tokenHash, tokenHash));
}
