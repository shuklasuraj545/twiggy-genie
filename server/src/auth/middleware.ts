import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import type { Database } from '../db/client.js';
import { DomainError } from '../domain/errors.js';
import type { UserContext } from '../domain/search.js';
import { findSessionUser, SESSION_COOKIE_NAME } from './session.js';
import { findLiveToken, type TokenChannel } from './tokens.js';

export interface AuthContext {
  user: UserContext;
  channel: TokenChannel;
  via: 'cookie' | 'bearer';
}

declare global {
  namespace Express {
    interface Request {
      authContext?: AuthContext;
    }
  }
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isAllowedOrigin(originValue: string, hostHeader: string | undefined): boolean {
  let parsed: URL;
  try {
    parsed = new URL(originValue);
  } catch {
    return false;
  }

  const publicOrigin = new URL(config.PUBLIC_BASE_URL).origin;
  const env = process.env.NODE_ENV ?? config.NODE_ENV;

  if (env === 'production') {
    return parsed.origin === publicOrigin;
  }

  if (parsed.origin === 'http://localhost:5173' || parsed.origin === publicOrigin) {
    return true;
  }

  return Boolean(hostHeader && parsed.host === hostHeader);
}

function verifySameOrigin(req: Request): void {
  if (!STATE_CHANGING_METHODS.has(req.method)) return;

  const host = req.get('host');
  const origin = req.get('origin');
  if (origin) {
    if (!isAllowedOrigin(origin, host)) {
      throw new DomainError('UNAUTHORIZED', 'Cross-origin request rejected.');
    }
    return;
  }

  const referer = req.get('referer');
  if (referer) {
    if (!isAllowedOrigin(referer, host)) {
      throw new DomainError('UNAUTHORIZED', 'Cross-origin referer rejected.');
    }
  }
}

export function createAuthMiddleware(db: Database, mode: 'cookie' | 'any') {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.get('authorization');
    if (mode === 'any' && authHeader?.startsWith('Bearer ')) {
      const rawToken = authHeader.slice('Bearer '.length).trim();
      const found = rawToken ? await findLiveToken(db, rawToken) : null;
      if (!found) {
        next(new DomainError('UNAUTHORIZED', 'Invalid or expired bearer token.'));
        return;
      }
      req.authContext = {
        user: found.user,
        channel: found.channel,
        via: 'bearer',
      };
      next();
      return;
    }

    const cookies = req.cookies as Record<string, string | undefined> | undefined;
    const rawSession = cookies?.[SESSION_COOKIE_NAME];
    if (!rawSession) {
      next(new DomainError('UNAUTHORIZED', 'Authentication required.'));
      return;
    }

    verifySameOrigin(req);

    const user = await findSessionUser(db, rawSession);
    if (!user) {
      next(new DomainError('UNAUTHORIZED', 'Invalid or expired session.'));
      return;
    }

    req.authContext = {
      user,
      channel: 'external',
      via: 'cookie',
    };
    next();
  };
}
