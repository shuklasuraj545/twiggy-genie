import type { AddressInfo } from 'node:net';
import pino from 'pino';
import { createApp } from './app.js';
import { config } from './config.js';
import { createDbConnection } from './db/client.js';
import { OrderSimulator } from './domain/simulator.js';

const logger = pino();
const conn = createDbConnection('app');
const simulator = new OrderSimulator(conn.db);
let boundPort = config.PORT;
const { app } = createApp(conn.db, simulator, () => boundPort);

const server = app.listen(config.PORT, '0.0.0.0', () => {
  const addr = server.address();
  if (addr && typeof addr !== 'string') {
    boundPort = (addr as AddressInfo).port;
  }
  logger.info({ port: boundPort }, 'Twiggy Genie server listening');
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
process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason instanceof Error ? reason.message : String(reason) }, 'Unhandled rejection');
});
