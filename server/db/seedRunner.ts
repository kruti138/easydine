import 'dotenv/config';
import { createDatabase, getMigrationDatabaseUrl, runMigrations } from './database.ts';
import { seedDatabase } from './seed.ts';

async function seed(): Promise<void> {
  if (process.env.SEED_DEMO_DATA !== 'true') {
    throw new Error('Set SEED_DEMO_DATA=true to seed local demo fixtures');
  }
  const db = createDatabase(getMigrationDatabaseUrl());
  try {
    await runMigrations(db);
    await seedDatabase(db);
    console.log('RestaurantOS PostgreSQL database migrated and seeded successfully.');
  } finally {
    await db.close();
  }
}

seed().catch((error) => {
  console.error('Failed to migrate or seed the PostgreSQL database:', error);
  process.exitCode = 1;
});
