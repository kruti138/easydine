import { recordDatabaseOperation, recordPoolState, timed } from '../lib/timing.ts';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import dns from 'node:dns';
import { Resolver } from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import pg, { type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { getSecurityConfig, getTablePinPepper } from '../config/security.ts';
import { getDatabaseTenantContext } from './tenant-context.ts';

const { Pool } = pg;
pg.types.setTypeParser(20, (value) => Number.parseInt(value, 10));

function getRlsContextSecret(): Buffer {
  const secret = process.env.RLS_CONTEXT_SECRET;
  if (!secret || Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error('RLS_CONTEXT_SECRET must contain at least 32 bytes');
  }
  return Buffer.from(secret, 'utf8');
}

function signTenantContext(values: string[]): string {
  return crypto.createHmac('sha256', getRlsContextSecret()).update(values.join('\n'), 'utf8').digest('hex');
}

export interface RunResult {
  changes: number;
}

export interface PgStatement {
  get<T extends QueryResultRow = QueryResultRow>(...params: unknown[]): Promise<T | undefined>;
  all<T extends QueryResultRow = QueryResultRow>(...params: unknown[]): Promise<T[]>;
  run(...params: unknown[]): Promise<RunResult>;
}

function postgresPlaceholders(sql: string): string {
  let result = '';
  let parameterIndex = 0;
  let quote: "'" | '"' | '`' | null = null;
  let lineComment = false;
  let blockComment = false;

  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];
    const next = sql[i + 1];

    if (lineComment) {
      result += char;
      if (char === '\n') lineComment = false;
      continue;
    }
    if (blockComment) {
      result += char;
      if (char === '*' && next === '/') {
        result += next;
        i += 1;
        blockComment = false;
      }
      continue;
    }
    if (quote) {
      result += char;
      if (char === quote && next === quote) {
        result += next;
        i += 1;
      } else if (char === quote && sql[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }

    if (char === '-' && next === '-') {
      result += '--';
      i += 1;
      lineComment = true;
    } else if (char === '/' && next === '*') {
      result += '/*';
      i += 1;
      blockComment = true;
    } else if (char === "'" || char === '"' || char === '`') {
      quote = char;
      result += char;
    } else if (char === '?') {
      parameterIndex += 1;
      result += `$${parameterIndex}`;
    } else {
      result += char;
    }
  }

  return result;
}

export class Database {
  // These fields belong to a single transaction wrapper, never a pooled connection.
  private installedContext?: string[];
  private pending: Promise<void> = Promise.resolve();
  private finished = false;

  constructor(
    private readonly pool: pg.Pool,
    private readonly client?: PoolClient
  ) {}

  getPoolState(): { total: number; idle: number; waiting: number } {
    return {
      total: this.pool.totalCount,
      idle: this.pool.idleCount,
      waiting: this.pool.waitingCount,
    };
  }

  prepare(sql: string): PgStatement {
    const text = postgresPlaceholders(sql);
    return {
      get: async <T extends QueryResultRow = QueryResultRow>(...params: unknown[]) => {
        const result = await this.query<T>(text, params);
        return result.rows[0];
      },
      all: async <T extends QueryResultRow = QueryResultRow>(...params: unknown[]) => {
        const result = await this.query<T>(text, params);
        return result.rows;
      },
      run: async (...params: unknown[]) => {
        const result = await this.query(text, params);
        return { changes: result.rowCount ?? 0 };
      },
    };
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values: unknown[] = []
  ): Promise<QueryResult<T>> {
    databaseQueryCount += 1;
    recordDatabaseOperation(true);
    const context = getDatabaseTenantContext();
    const fields = [
      context.tenantId ?? '',
      context.userId ?? '',
      context.tableId ?? '',
      context.tableSessionId ?? '',
      context.customerSessionId ?? '',
      context.customerTokenHash ?? '',
      String(context.systemAccess),
      String(context.authLookup),
      String(context.publicLookup),
      String(context.webhookAccess),
    ];
    const setContext = (client: PoolClient) => client.query(
      `SELECT
         set_config('app.tenant_id', $1, true),
         set_config('app.user_id', $2, true),
         set_config('app.table_id', $3, true),
         set_config('app.table_session_id', $4, true),
         set_config('app.customer_session_id', $5, true),
         set_config('app.customer_token_hash', $6, true),
         set_config('app.system_access', $7, true),
         set_config('app.auth_lookup', $8, true),
         set_config('app.public_lookup', $9, true),
         set_config('app.webhook_access', $10, true),
         set_config('app.context_signature', $11, true)`,
      [...fields, signTenantContext(fields)]
    );

    const transactionClient = this.client;
    if (transactionClient) {
      if (this.finished) throw new Error('Transaction is closed');
      // Serialize setup and its statement together even when callers use Promise.all.
      const result = this.pending.then(async () => {
        if (!this.installedContext || fields.some((value, i) => this.installedContext?.[i] !== value)) {
          await timed('context', () => setContext(transactionClient));
          recordDatabaseOperation();
          this.installedContext = fields;
        }
        // Explicit setting changes and savepoint rollback invalidate our snapshot.
        if (/\b(?:set_config|reset|rollback|discard)\b|(?:^|;)\s*set\b/i.test(text)) {
          this.installedContext = undefined;
        }
        return timed('sql', () => transactionClient.query<T>(text, values));
      });
      this.pending = result.then(() => undefined, () => { this.installedContext = undefined; });
      return result;
    }

    recordPoolState(this.pool.totalCount, this.pool.idleCount, this.pool.waitingCount);
    const client = await timed('pool', () => this.pool.connect());
    try {
      await timed('transaction', () => client.query('BEGIN'));
      recordDatabaseOperation();
      await timed('context', () => setContext(client));
      recordDatabaseOperation();
      const result = await timed('sql', () => client.query<T>(text, values));
      recordDatabaseOperation();
      await timed('transaction', () => client.query('COMMIT'));
      recordDatabaseOperation();
      return result;
    } catch (error) {
      try {
        await timed('transaction', () => client.query('ROLLBACK'));
        recordDatabaseOperation();
      } catch (rollbackError) {
        console.error('Database query rollback failed:', rollbackError);
      }
      throw error;
    } finally {
      client.release();
    }
  }

  transaction<T>(work: (transactionDb: Database) => Promise<T> | T): () => Promise<T> {
    return async () => {
      recordPoolState(this.pool.totalCount, this.pool.idleCount, this.pool.waitingCount);
      const client = await timed('pool', () => this.pool.connect());
      try {
        await timed('transaction', () => client.query('BEGIN'));
        recordDatabaseOperation();
        const tx = new Database(this.pool, client);
        let result: T;
        try {
          result = await work(tx);
        } finally {
          tx.finished = true;
          await tx.pending;
        }
        await timed('transaction', () => client.query('COMMIT'));
        recordDatabaseOperation();
        return result;
      } catch (error) {
        try {
          await timed('transaction', () => client.query('ROLLBACK'));
          recordDatabaseOperation();
        } catch (rollbackError) {
          console.error('Database transaction rollback failed:', rollbackError);
        }
        throw error;
      } finally {
        client.release();
      }
    };
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  connect(): Promise<PoolClient> {
    return this.pool.connect();
  }
}

let dbInstance: Database | null = null;
let databaseQueryCount = 0;

export function getDatabaseQueryCount(): number {
  return databaseQueryCount;
}

export function getDatabasePoolState(): { total: number; idle: number; waiting: number } {
  return dbInstance?.getPoolState() ?? { total: 0, idle: 0, waiting: 0 };
}

const DNS_FALLBACK_TTL_MS = 60_000;
const dnsFallbackCache = new Map<string, { addresses: dns.LookupAddress[]; expiresAt: number }>();
let fallbackResolver: Resolver | null = null;

function getFallbackResolver(): Resolver {
  if (!fallbackResolver) {
    fallbackResolver = new Resolver();
    fallbackResolver.setServers(['1.1.1.1', '8.8.8.8']);
  }
  return fallbackResolver;
}

async function resolveWithFallback(hostname: string, family?: number | string): Promise<dns.LookupAddress[]> {
  const cacheKey = `${hostname}:${family ?? 0}`;
  const cached = dnsFallbackCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.addresses;
  }

  const resolver = getFallbackResolver();
  const want4 = family !== 6;
  const want6 = family !== 4;
  const [v4, v6] = await Promise.all([
    want4 ? resolver.resolve4(hostname).catch(() => [] as string[]) : Promise.resolve([] as string[]),
    want6 ? resolver.resolve6(hostname).catch(() => [] as string[]) : Promise.resolve([] as string[]),
  ]);
  const addresses: dns.LookupAddress[] = [
    ...v4.map((address) => ({ address, family: 4 })),
    ...v6.map((address) => ({ address, family: 6 })),
  ];
  if (addresses.length > 0) {
    dnsFallbackCache.set(cacheKey, { addresses, expiresAt: Date.now() + DNS_FALLBACK_TTL_MS });
  }
  return addresses;
}

const fallbackDnsLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, options, (err, address, family) => {
    if (!err) {
      if (options.all) {
        (callback as unknown as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(
          null,
          address as unknown as dns.LookupAddress[]
        );
      } else {
        callback(null, address as unknown as string, family);
      }
      return;
    }

    const code = (err as NodeJS.ErrnoException).code;
    if (
      !['ENOTFOUND', 'EAI_AGAIN'].includes(code ?? '') ||
      net.isIP(hostname) !== 0 ||
      hostname.toLowerCase() === 'localhost'
    ) {
      callback(err, '', 4);
      return;
    }

    resolveWithFallback(hostname, options.family)
      .then((addresses) => {
        if (addresses.length === 0) {
          callback(err, '', 4);
          return;
        }
        if (options.all) {
          (callback as unknown as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(
            null,
            addresses
          );
        } else {
          callback(null, addresses[0].address, addresses[0].family);
        }
      })
      .catch(() => {
        callback(err, '', 4);
      });
  });
};

function createPostgresSocketStream(): net.Socket {
  const socket = new net.Socket();
  const originalConnect = socket.connect.bind(socket);
  socket.connect = ((portOrOptions: unknown, hostOrListener?: unknown, listener?: unknown) => {
    if (typeof portOrOptions === 'number' && typeof hostOrListener === 'string') {
      return originalConnect(
        {
          port: portOrOptions,
          host: hostOrListener,
          lookup: fallbackDnsLookup,
        },
        typeof listener === 'function' ? (listener as () => void) : undefined
      );
    }
    return originalConnect(
      portOrOptions as net.SocketConnectOpts,
      hostOrListener as (() => void) | undefined
    );
  }) as typeof socket.connect;
  return socket;
}

function verifiedTlsConnectionString(connectionString: string): string {
  const isProd = process.env.NODE_ENV === 'production';
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    if (!isProd) return connectionString;
    throw new Error('DATABASE_URL must use a PostgreSQL URL');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('DATABASE_URL must use a PostgreSQL URL');
  }
  const mode = parsed.searchParams.get('sslmode');
  if (mode === 'disable' || mode === 'no-verify') {
    if (isProd) {
      throw new Error('Production PostgreSQL connections must verify the server certificate');
    }
    return connectionString;
  }
  // pg-connection-string warns that `require`, `prefer`, and `verify-ca` are
  // ambiguous/deprecated aliases. Normalize them to `verify-full` everywhere
  // (and always enforce `verify-full` in production).
  if (isProd || mode === 'require' || mode === 'prefer' || mode === 'verify-ca') {
    parsed.searchParams.set('sslmode', 'verify-full');
    return parsed.toString();
  }
  return connectionString;
}

export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error('DATABASE_URL must be configured for PostgreSQL access');
  }
  return verifiedTlsConnectionString(url);
}

export function getMigrationDatabaseUrl(): string {
  const url = process.env.MIGRATION_DATABASE_URL?.trim();
  if (url) return verifiedTlsConnectionString(url);
  if (process.env.NODE_ENV === 'production') {
    throw new Error('MIGRATION_DATABASE_URL must be configured separately from the application connection');
  }
  return getDatabaseUrl();
}

export function createDatabase(connectionString: string): Database {
  const maxConnections = Number(process.env.DB_POOL_MAX ?? 10);
  if (!Number.isInteger(maxConnections) || maxConnections < 1) {
    throw new Error('DB_POOL_MAX must be a positive integer');
  }
  const connectionTimeoutMillis = Number(process.env.DB_CONNECTION_TIMEOUT_MS ?? 30_000);
  if (!Number.isInteger(connectionTimeoutMillis) || connectionTimeoutMillis < 1) {
    throw new Error('DB_CONNECTION_TIMEOUT_MS must be a positive integer');
  }
  const schema = process.env.DB_SCHEMA;
  if (schema && !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema)) {
    throw new Error('DB_SCHEMA must be a valid PostgreSQL schema identifier');
  }

  const pool = new Pool({
    connectionString,
    stream: createPostgresSocketStream,
    max: maxConnections,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis,
    keepAlive: true,
    application_name: 'easydine',
    options: schema
      ? `-c search_path=${schema},public`
      : undefined,
  });

  pool.on('error', (error) => {
    console.error('Unexpected idle PostgreSQL client error', {
      errorType: error instanceof Error ? error.name : 'UnknownError',
      code: typeof (error as unknown as { code?: unknown }).code === 'string'
        ? (error as unknown as { code: string }).code
        : undefined,
    });
  });

  return new Database(pool);
}

export function initDatabase(): Database {
  if (dbInstance) return dbInstance;
  dbInstance = createDatabase(getDatabaseUrl());
  return dbInstance;
}

export async function assertRestrictedApplicationRole(db: Database = getDb()): Promise<void> {
  const role = await db.prepare(`
    SELECT rolname, rolsuper, rolbypassrls
    FROM pg_catalog.pg_roles
    WHERE rolname = current_user
  `).get() as { rolname: string; rolsuper: boolean; rolbypassrls: boolean } | undefined;
  if (!role || role.rolsuper || role.rolbypassrls) {
    throw new Error('DATABASE_URL must use a non-superuser application role with NOBYPASSRLS');
  }
}

export function getDb(): Database {
  if (!dbInstance) return initDatabase();
  return dbInstance;
}

export function setDbForTest(db: Database): void {
  dbInstance = db;
}

export async function runMigrations(db: Database = getDb()): Promise<void> {
  const client = await db.connect();

  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [7_410_202_026]);
    // Signed context functions reference public.hmac even with a tenant search path.
    await client.query('CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public');
    const pinPepper = getTablePinPepper().toString('base64');
    await client.query("SELECT set_config('app.pin_pepper', $1, true)", [pinPepper]);
    await client.query("SELECT set_config('app.rls_context_secret', $1, true)", [
      getRlsContextSecret().toString('base64'),
    ]);
    await client.query("SELECT set_config('app.legacy_qr_grace_days', $1, true)", [
      String(getSecurityConfig().legacyQrGraceDays),
    ]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP::text)
      )
    `);

    const migrationDirectory = path.resolve(process.cwd(), 'server/db/postgres/migrations');
    const files = (await fs.readdir(migrationDirectory))
      .filter((file) => file.endsWith('.sql'))
      .sort();
    const appliedResult = await client.query<{ filename: string }>(
      'SELECT filename FROM schema_migrations'
    );
    const applied = new Set(appliedResult.rows.map((row) => row.filename));

    for (const filename of files) {
      if (applied.has(filename)) continue;
      const sql = await fs.readFile(path.join(migrationDirectory, filename), 'utf8');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [filename]);
    }

    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      console.error('Database migration rollback failed', {
        errorType: rollbackError instanceof Error ? rollbackError.name : 'UnknownError',
      });
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function closeDatabase(): Promise<void> {
  const db = dbInstance;
  dbInstance = null;
  if (db) await db.close();
}

export async function withTransaction<T>(work: (db: Database) => Promise<T> | T): Promise<T> {
  return getDb().transaction(work)();
}
