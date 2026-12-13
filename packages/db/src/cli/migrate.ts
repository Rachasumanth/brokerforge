import { closePool } from '../client.js';
import { runMigrations } from '../migrate.js';

async function main() {
  const applied = await runMigrations();
  console.log(
    applied.length > 0
      ? `Applied migrations: ${applied.join(', ')}`
      : 'Database schema already up to date (0 new migrations).'
  );
}

main()
  .catch((err) => {
    console.error('Migration failed:', err);
    process.exitCode = 1;
  })
  .finally(() => closePool());
