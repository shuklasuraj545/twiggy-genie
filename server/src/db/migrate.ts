import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDbConnection } from './client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsFolder = path.resolve(__dirname, '../../drizzle');

export async function runMigrations(target: 'app' | 'test' = 'app'): Promise<void> {
  const conn = createDbConnection(target);
  try {
    await migrate(conn.db, { migrationsFolder });
  } finally {
    await conn.close();
  }
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const target = process.argv.includes('--test') ? 'test' : 'app';
  runMigrations(target)
    .then(() => {
      console.log(`Migrations applied to ${target} database.`);
    })
    .catch((err) => {
      console.error('Migration failed:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
