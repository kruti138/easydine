import 'dotenv/config';
import Sqlite from 'better-sqlite3';
import path from 'node:path';
import { closeDatabase, getDb, runMigrations, withTransaction } from './database.ts';

const IMPORT_ORDER = [
  'plans',
  'restaurants',
  'restaurant_settings',
  'subscriptions',
  'roles',
  'permissions',
  'kitchen_stations',
  'staff_sections',
  'users',
  'floors',
  'tables',
  'table_sessions',
  'categories',
  'menu_items',
  'food_variants',
  'add_ons',
  'customers',
  'orders',
  'order_items',
  'order_status_history',
  'kitchen_tickets',
  'staff_assignments',
  'service_requests',
  'bills',
  'payments',
  'suppliers',
  'ingredients',
  'recipes',
  'inventory_transactions',
  'loyalty_accounts',
  'loyalty_transactions',
  'achievements',
  'customer_achievements',
  'reviews',
  'notifications',
  'games',
  'game_questions',
  'game_sessions',
  'game_scores',
  'game_rooms',
  'game_room_players',
  'rewards',
  'spin_wheel_slices',
  'coupons',
  'coupon_redemptions',
  'game_campaigns',
  'audit_logs',
  'support_tickets',
  'staff_invitations',
] as const;

const BATCH_SIZE = 200;
const quoteIdentifier = (identifier: string): string => {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(identifier)) {
    throw new Error(`Unexpected database identifier: ${identifier}`);
  }
  return `"${identifier}"`;
};

async function importSqliteData(): Promise<void> {
  const configuredPath = process.env.SQLITE_IMPORT_PATH?.trim() || 'data/restaurantos.db';
  const sqlitePath = path.isAbsolute(configuredPath)
    ? configuredPath
    : path.resolve(process.cwd(), configuredPath);
  const source = new Sqlite(sqlitePath, { readonly: true, fileMustExist: true });

  try {
    const sourceTables = new Set(
      (source
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>).map((row) => row.name)
    );
    const missingTables = IMPORT_ORDER.filter((table) => !sourceTables.has(table));
    if (missingTables.length > 0) {
      throw new Error(`SQLite source is missing expected tables: ${missingTables.join(', ')}`);
    }

    await runMigrations();
    const db = getDb();

    await withTransaction(async (txDb) => {
      const tablesSql = IMPORT_ORDER.map(quoteIdentifier).join(', ');
      await txDb.query(`LOCK TABLE ${tablesSql} IN SHARE ROW EXCLUSIVE MODE`);

      for (const table of IMPORT_ORDER) {
        const target = await txDb.query<{ has_rows: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM ${quoteIdentifier(table)} LIMIT 1) AS has_rows`
        );
        if (target.rows[0]?.has_rows) {
          throw new Error(
            `Import target table "${table}" is not empty. No SQLite data was changed; use a fresh PostgreSQL schema.`
          );
        }
      }

      for (const table of IMPORT_ORDER) {
        const columns = source
          .prepare(`PRAGMA table_info(${quoteIdentifier(table)})`)
          .all() as Array<{ name: string }>;
        if (columns.length === 0) {
          throw new Error(`SQLite source table "${table}" has no columns`);
        }

        const quotedColumns = columns.map((column) => quoteIdentifier(column.name));
        const columnList = quotedColumns.join(', ');
        const countRow = source.prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`).get() as {
          count: number;
        };
        let offset = 0;

        while (offset < countRow.count) {
          const rows = source
            .prepare(`SELECT ${columnList} FROM ${quoteIdentifier(table)} LIMIT ? OFFSET ?`)
            .all(BATCH_SIZE, offset) as Array<Record<string, unknown>>;
          if (rows.length === 0) break;

          const values: unknown[] = [];
          const valueRows = rows.map((row, rowIndex) => {
            const placeholders = columns.map((_column, columnIndex) => {
              values.push(row[columns[columnIndex].name]);
              return `$${rowIndex * columns.length + columnIndex + 1}`;
            });
            return `(${placeholders.join(', ')})`;
          });

          await txDb.query(
            `INSERT INTO ${quoteIdentifier(table)} (${columnList}) VALUES ${valueRows.join(', ')}`,
            values
          );
          offset += rows.length;
        }

        const importedCount = await txDb.query<{ count: number }>(
          `SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`
        );
        if (Number(importedCount.rows[0]?.count) !== countRow.count) {
          throw new Error(
            `Row-count validation failed for "${table}": SQLite=${countRow.count}, PostgreSQL=${importedCount.rows[0]?.count}`
          );
        }
        console.log(`Imported ${countRow.count} rows from ${table}`);
      }
    });

    console.log(`SQLite import completed from ${sqlitePath}. The source was opened read-only.`);
  } finally {
    source.close();
    await closeDatabase();
  }
}

importSqliteData().catch((error) => {
  console.error('SQLite import failed:', error);
  process.exitCode = 1;
});
