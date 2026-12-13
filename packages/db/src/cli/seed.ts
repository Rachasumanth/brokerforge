import { closePool } from '../client.js';
import { seedDatabase } from '../seed.js';

async function main() {
  const summary = await seedDatabase();
  console.log('BrokerForge DB seeded:', JSON.stringify(summary));
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
