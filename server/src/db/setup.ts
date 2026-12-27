import { runMigrations } from './migrate.js';
import { seedDataset } from './seed.js';
import { closePool } from './pool.js';

async function main(): Promise<void> {
  const applied = await runMigrations();
  const seeded = await seedDataset();
  console.log('Migrations applied:', applied.length ? applied.join(', ') : 'none (already current)');
  console.log('Seeded:', seeded.restaurants, 'restaurants,', seeded.dishes, 'dishes');
  await closePool();
}

main().catch(async (error) => {
  console.error(error);
  await closePool();
  process.exitCode = 1;
});
