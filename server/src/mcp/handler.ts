import { requireBearerAuth } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer, OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';
import type { RequestHandler } from 'express';
import { findLiveToken, type TokenChannel } from '../auth/tokens.js';
import type { Database } from '../db/client.js';
import type { UserContext } from '../domain/search.js';
import type { OrderSimulator } from '../domain/simulator.js';
import { registerTools } from './tools.js';

export function createMcpExpressMiddleware(db: Database, simulator: OrderSimulator): {
  authMiddleware: RequestHandler;
  mcpHandler: RequestHandler;
} {
  const handler = createMcpHandler((ctx) => {
    const server = new McpServer({ name: 'twiggy', version: '1.0.0' });
    const extra = ctx.authInfo?.extra as { user: UserContext; channel: TokenChannel } | undefined;
    if (!extra?.user) {
      throw new OAuthError(OAuthErrorCode.InvalidToken, 'Missing authenticated user');
    }
    registerTools(server, db, simulator, { user: extra.user, channel: extra.channel });
    return server;
  });

  const nodeHandler = toNodeHandler(handler);

  const authMiddleware = requireBearerAuth({
    verifier: {
      async verifyAccessToken(token: string) {
        const row = await findLiveToken(db, token);
        if (!row) {
          throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid token');
        }
        return {
          token,
          clientId: row.userId,
          scopes: [],
          extra: { user: row.user, channel: row.channel },
          expiresAt: Math.floor(row.expiresAt.getTime() / 1000),
        };
      },
    },
  });

  const mcpHandler: RequestHandler = async (req, res, next) => {
    try {
      await nodeHandler(req, res, req.body);
    } catch (err) {
      next(err);
    }
  };

  return { authMiddleware, mcpHandler };
}
