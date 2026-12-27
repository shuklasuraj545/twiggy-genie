import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import pino from 'pino';
import { getDatabaseUrl } from '../config.js';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

export interface DbConnection {
  db: Database;
  pool: Pool;
  close: () => Promise<void>;
}

const logger = pino({ name: 'db' });

export function attachPoolErrorHandler(
  pool: Pool,
  logError: (msg: string) => void = (msg) => logger.warn(msg),
): void {
  pool.on('error', (err: Error & { code?: string }) => {
    const code = typeof err.code === 'string' && err.code ? err.code : 'UNKNOWN';
    logError(`Idle database connection error (${code}); pool will reconnect on next query.`);
  });
}

export function createDbConnection(target: 'app' | 'test' = 'app'): DbConnection {
  const connectionString = getDatabaseUrl(target);
  const pool = new Pool({ connectionString });
  attachPoolErrorHandler(pool);
  const db = drizzle(pool, { schema });
  return {
    db,
    pool,
    close: async () => {
      await pool.end();
    },
  };
}
