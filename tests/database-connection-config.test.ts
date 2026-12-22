import { afterEach, describe, expect, it } from 'vitest';
import { getDatabaseUrl, getMigrationDatabaseUrl } from '../server/db/database.ts';

const original = {
  nodeEnv: process.env.NODE_ENV,
  databaseUrl: process.env.DATABASE_URL,
  migrationDatabaseUrl: process.env.MIGRATION_DATABASE_URL,
};

afterEach(() => {
  process.env.NODE_ENV = original.nodeEnv;
  if (original.databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = original.databaseUrl;
  if (original.migrationDatabaseUrl === undefined) delete process.env.MIGRATION_DATABASE_URL;
  else process.env.MIGRATION_DATABASE_URL = original.migrationDatabaseUrl;
});

describe('production PostgreSQL TLS configuration', () => {
  it('normalizes application and migration URLs to verify-full in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL = 'postgresql://app:secret@db.example.test/easydine?sslmode=require';
    process.env.MIGRATION_DATABASE_URL = 'postgresql://migration:secret@db.example.test/easydine?sslmode=require';

    expect(new URL(getDatabaseUrl()).searchParams.get('sslmode')).toBe('verify-full');
    expect(new URL(getMigrationDatabaseUrl()).searchParams.get('sslmode')).toBe('verify-full');
  });

  it('rejects explicitly unverified production TLS modes', () => {
    process.env.NODE_ENV = 'production';
    process.env.DATABASE_URL = 'postgresql://app:secret@db.example.test/easydine?sslmode=no-verify';

    expect(() => getDatabaseUrl()).toThrow(/verify the server certificate/i);
  });
});
