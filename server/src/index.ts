import pino from 'pino';
import { createApp } from './app.js';
import { config } from './config.js';
import { createDbConnection } from './db/client.js';
import { OrderSimulator } from './domain/simulator.js';

const logger = pino();
const conn = createDbConnection('app');
const simulator = new OrderSimulator(conn.db);
const { app } = createApp(conn.db, simulator);

const server = app.listen(config.PORT, '0.0.0.0', () => {
  logger.info({ port: config.PORT }, 'Twiggy Genie server listening');
  void simulator.start().catch((err) => {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, 'Simulator start failed');
  });
});

function shutdown() {
  simulator.stop();
  server.close(() => {
    void conn.close().finally(() => process.exit(0));
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
