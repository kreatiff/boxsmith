/// <reference types="node" />
/**
 * A small Cloudflare D1 stand-in over `node:sqlite` (Node 24, SQLite 3.51) for Worker tests that need real SQL.
 *
 * It implements the parts of the D1 API that Better Auth's Kysely D1 dialect and the Worker use:
 * `prepare().bind().first/all/run/raw`, `batch` (one transaction, like D1) and `exec`. Like D1 it enforces foreign
 * keys, rejects `undefined` and other unsupported bind values, binds booleans as 1/0 and prefixes errors with
 * `D1_ERROR:`. `migrations/*.sql` are applied in file-name order, the way `wrangler d1 migrations apply` does.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

// `.href`: the Workers and Node `URL` types differ, and this file is typechecked with both.
const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url).href);

type Row = Record<string, unknown>;

export type D1ShimMeta = {
  duration: number;
  size_after: number;
  rows_read: number;
  rows_written: number;
  last_row_id: number;
  changed_db: boolean;
  changes: number;
};

export type D1ShimResult = { success: true; results: Row[]; meta: D1ShimMeta };

const WRITE_SQL = /^\s*(insert|update|delete|replace)\b/i;

function toSqlValue(value: unknown): SQLInputValue {
  if (value === null || typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new Error(`D1_TYPE_ERROR: Type '${typeof value}' not supported for value '${String(value)}'`);
}

function d1Error(e: unknown): Error {
  const message = e instanceof Error ? e.message : String(e);
  return message.startsWith('D1_') ? (e as Error) : new Error(`D1_ERROR: ${message}`, { cause: e });
}

export class D1Statement {
  constructor(
    private readonly shim: D1Shim,
    readonly sql: string,
    private readonly params: SQLInputValue[] = [],
  ) {}

  bind(...values: unknown[]): D1Statement {
    return new D1Statement(this.shim, this.sql, values.map(toSqlValue));
  }

  /** Runs synchronously; D1's async methods wrap this. */
  execute(arrays = false): { rows: Row[] | unknown[][]; columns: string[]; meta: D1ShimMeta } {
    const db = this.shim.sqlite;
    this.shim.queries.push(this.sql);
    try {
      const started = performance.now();
      const stmt = db.prepare(this.sql);
      const columns = stmt.columns().map((c) => c.name);
      let rows: Row[] | unknown[][] = [];
      let changes = 0;
      let lastRowId = 0;
      if (columns.length > 0) {
        stmt.setReturnArrays(arrays);
        const raw = stmt.all(...this.params);
        rows = arrays ? (raw as unknown as unknown[][]) : raw.map((r) => ({ ...r }));
        if (WRITE_SQL.test(this.sql)) {
          const info = db.prepare('SELECT changes() AS changes, last_insert_rowid() AS id').get() as {
            changes: number;
            id: number;
          };
          changes = info.changes;
          lastRowId = info.id;
        }
      } else {
        const info = stmt.run(...this.params);
        changes = Number(info.changes);
        lastRowId = Number(info.lastInsertRowid);
      }
      return {
        rows,
        columns,
        meta: {
          duration: performance.now() - started,
          size_after: 0,
          rows_read: rows.length,
          rows_written: changes,
          last_row_id: lastRowId,
          changed_db: changes > 0,
          changes,
        },
      };
    } catch (e) {
      throw d1Error(e);
    }
  }

  async first<T = Row>(column?: string): Promise<T | null> {
    const row = (this.execute().rows as Row[])[0];
    if (!row) return null;
    if (column === undefined) return row as T;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: Column not found (${column})`);
    return row[column] as T;
  }

  async all(): Promise<D1ShimResult> {
    const { rows, meta } = this.execute();
    return { success: true, results: rows as Row[], meta };
  }

  async run(): Promise<D1ShimResult> {
    return this.all();
  }

  async raw(options?: { columnNames?: boolean }): Promise<unknown[][]> {
    const { rows, columns } = this.execute(true);
    return options?.columnNames ? [columns, ...(rows as unknown[][])] : (rows as unknown[][]);
  }
}

export class D1Shim {
  readonly sqlite: DatabaseSync;
  /** Every SQL string run through the D1 API, in order (migrations excluded). */
  readonly queries: string[] = [];

  constructor() {
    this.sqlite = new DatabaseSync(':memory:');
    this.sqlite.exec('PRAGMA foreign_keys = ON;');
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const file of files) this.sqlite.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
  }

  prepare(sql: string): D1Statement {
    return new D1Statement(this, sql);
  }

  async batch(statements: D1Statement[]): Promise<D1ShimResult[]> {
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map((s) => {
        const { rows, meta } = s.execute();
        return { success: true as const, results: rows as Row[], meta };
      });
      this.sqlite.exec('COMMIT');
      return results;
    } catch (e) {
      this.sqlite.exec('ROLLBACK');
      throw d1Error(e);
    }
  }

  async exec(sql: string): Promise<{ count: number; duration: number }> {
    const started = performance.now();
    this.queries.push(sql);
    try {
      this.sqlite.exec(sql);
    } catch (e) {
      throw d1Error(e);
    }
    const count = sql.split(';').filter((s) => s.trim()).length;
    return { count, duration: performance.now() - started };
  }

  /** Cast for `env.DB`. */
  asD1(): D1Database {
    return this as unknown as D1Database;
  }

  close(): void {
    this.sqlite.close();
  }
}

export function createD1(): D1Shim {
  return new D1Shim();
}
