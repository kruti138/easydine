import pg from 'pg';

function target(value: string): string {
  const url = new URL(value);
  return url.hostname.replace(/-pooler(?=\.)/, '') + ':' + url.port + url.pathname;
}

// Grants apply only to the freshly created disposable test schema.
export async function provisionRestrictedTestRole(schema: string, migrationUrl: string, appUrl: string, productionUrl?: string) {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema) || target(migrationUrl) !== target(appUrl) ||
      (productionUrl && target(migrationUrl) === target(productionUrl))) {
    throw new Error('A separate disposable test database and valid schema are required');
  }
  const app = new pg.Pool({ connectionString: appUrl });
  const migration = new pg.Pool({ connectionString: migrationUrl });
  try {
    const result = await app.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user'
    );
    const role = result.rows[0];
    if (!role || role.rolsuper || role.rolbypassrls) throw new Error('A restricted test application role is required');
    const identifier = '"' + role.rolname.replace(/"/g, '""') + '"';
    await migration.query('GRANT USAGE ON SCHEMA "' + schema + '" TO ' + identifier);
    await migration.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "' + schema + '" TO ' + identifier);
  } finally {
    await Promise.all([app.end(), migration.end()]);
  }
}
