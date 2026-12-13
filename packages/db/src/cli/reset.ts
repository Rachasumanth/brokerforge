import { closePool } from '../client.js';
import { resetDatabase } from '../migrate.js';
import { seedDatabase } from '../seed.js';

async function main() {
  await resetDatabase();
  const summary = await seedDatabase();
  console.log('BrokerForge DB reset & re-seeded:', JSON.stringify(summary));
}

main()
  .catch((err) => {
    console.error('Reset failed:', err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
