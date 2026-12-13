import { closePool } from '@brokerforge/db';
import { getConfig, loadApiEnv } from './config.js';
import { buildServer } from './server.js';

async function main(): Promise<void> {
  loadApiEnv();
  const config = getConfig();
  const app = await buildServer();

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Shutting down BrokerForge API...');
    await app.close();
    await closePool();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`BrokerForge API listening on http://${config.host}:${config.port}`);
}

main().catch((err) => {
  console.error('Fatal API startup error:', err);
  process.exit(1);
});
