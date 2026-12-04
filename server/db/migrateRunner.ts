import 'dotenv/config';
import { createDatabase, getMigrationDatabaseUrl, runMigrations } from './database.ts';

async function migrate(): Promise<void> {
  const migrationDb = createDatabase(getMigrationDatabaseUrl());
  try {
    await runMigrations(migrationDb);
    console.log('PostgreSQL migrations completed successfully.');
  } finally {
    await migrationDb.close();
  }
}

migrate().catch((error) => {
  console.error('Failed to run PostgreSQL migrations:', error);
  process.exitCode = 1;
});
