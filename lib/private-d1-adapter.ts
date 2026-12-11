import type { Client, InValue, ResultSet } from "@libsql/client/web";

type BoundQuery = { sql: string; args: InValue[] };
type CompatibleStatement = D1PreparedStatement & { __privateQuery?: () => BoundQuery };

function normalize(value: unknown): InValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof ArrayBuffer || value instanceof Uint8Array) return value;
  throw new TypeError("UNSUPPORTED_PRIVATE_DATABASE_BINDING");
}

function rowObject(result: ResultSet, row: Record<string, unknown>) {
  return Object.fromEntries(result.columns.map((column) => [column, row[column]]));
}

function metadata(result: ResultSet) {
  return {
    duration: 0,
    changes: Number(result.rowsAffected ?? 0),
    last_row_id: result.lastInsertRowid == null ? 0 : Number(result.lastInsertRowid),
    changed_db: Number(result.rowsAffected ?? 0) > 0,
    rows_read: 0,
    rows_written: Number(result.rowsAffected ?? 0),
    size_after: 0,
    physical_usage_available: false,
  };
}

export function createPrivateD1Adapter(client: Client): D1Database {
  const prepare = (sql: string): CompatibleStatement => {
    let query: BoundQuery = { sql, args: [] };
    const statement = {
      bind(...values: unknown[]) {
        query = { sql, args: values.map(normalize) };
        return statement;
      },
      async all<T = Record<string, unknown>>() {
        const result = await client.execute(query);
        return { success: true, results: result.rows.map((row) => rowObject(result, row as Record<string, unknown>)) as T[], meta: metadata(result) };
      },
      async first<T = Record<string, unknown>>(columnName?: string) {
        const result = await client.execute(query);
        const row = result.rows[0] as Record<string, unknown> | undefined;
        if (!row) return null;
        const value = columnName ? row[columnName] : rowObject(result, row);
        return value as T;
      },
      async raw<T = unknown[]>(options?: { columnNames?: boolean }) {
        const result = await client.execute(query);
        const rows = result.rows.map((row) => result.columns.map((column) => (row as Record<string, unknown>)[column]));
        return options?.columnNames ? [result.columns, ...rows] as [string[], ...T[]] : rows as T[];
      },
      async run() {
        const result = await client.execute(query);
        return { success: true, meta: metadata(result) };
      },
    } as unknown as CompatibleStatement;
    statement.__privateQuery = () => query;
    return statement;
  };

  return {
    prepare,
    async batch(statements: D1PreparedStatement[]) {
      const queries = statements.map((statement) => (statement as CompatibleStatement).__privateQuery?.());
      if (queries.some((query) => !query)) throw new TypeError("PRIVATE_DATABASE_STATEMENT_REQUIRED");
      const results = await client.batch(queries as BoundQuery[], "write");
      return results.map((result) => ({ success: true, meta: metadata(result) }));
    },
    async exec(query: string) {
      await client.executeMultiple(query);
      return { count: query.split(";").filter((part) => part.trim()).length, duration: 0 };
    },
    withSession() {
      return createPrivateD1Adapter(client);
    },
  } as unknown as D1Database;
}
