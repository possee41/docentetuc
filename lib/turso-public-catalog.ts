import { createClient } from "@libsql/client/web";
import { APP_PUBLICATIONS_QUERY } from "./app-publications-query.ts";
import { PUBLIC_COLUMNS } from "./public-app-columns.ts";
import type { PublicAppSettings } from "./public-app.ts";
import { TRAINING_PUBLICATION_ELIGIBILITY_SQL } from "./training-publication.ts";

// D1's independently enforced daily budget is the primary ingestion ceiling.
// This guard is only a fail-closed memory bound; it is intentionally much larger
// than the home-screen selection so a 440-row preview can never truncate search.
const ROW_LIMIT = 50_000;

// This is deliberately a projection. It contains public publication rows and
// source health only; user accounts and user-to-publication relationships stay in D1.
export const TURSO_PUBLIC_APP_QUERY = `
  SELECT 'publication' AS row_type,
    json_object(${PUBLIC_COLUMNS.map(column => `'${column}',${column}`).join(",")}) AS row_json
  FROM (${APP_PUBLICATIONS_QUERY})
  UNION ALL
  SELECT 'sync' AS row_type,
    json_object('source',source,'synced_at',synced_at,'last_attempt_at',last_attempt_at,
      'last_successful_sync_at',last_successful_sync_at,'sync_status',sync_status) AS row_json
  FROM (SELECT source,synced_at,last_attempt_at,last_successful_sync_at,sync_status
    FROM sync_state ORDER BY source LIMIT 64) ORDER BY row_type`;

export type TursoPublicCatalog = {
  publications: string[];
  sync: Record<string, unknown>[];
};

type BoundStatement = {
  sql: string;
  args: unknown[];
  bind(...args: unknown[]): BoundStatement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  raw<T = unknown[]>(): Promise<T[]>;
};

export function publicCatalogBackend(settings: PublicAppSettings = {}, catalog?: "news"): "d1" | "turso" {
  const configuredBackend = catalog === "news" && settings.PUBLIC_NEWS_BACKEND !== undefined
    ? settings.PUBLIC_NEWS_BACKEND : settings.PUBLIC_APP_BACKEND;
  if (configuredBackend === undefined) return "d1";
  const backend = typeof configuredBackend === "string" ? configuredBackend.trim().toLowerCase() : "";
  if (backend === "d1" || backend === "turso") return backend;
  throw new Error("PUBLIC_CATALOG_BACKEND_INVALID");
}

/** Read-only D1-shaped adapter so public SQL, filters and cursors stay identical. */
export function getPublicReadDatabase(getD1: () => D1Database, settings: PublicAppSettings = {}, catalog?: "news"): D1Database {
  if (publicCatalogBackend(settings, catalog) === "d1") return getD1();
  const prepare = (sql: string): BoundStatement => {
    const statement: BoundStatement = {
      sql, args: [],
      bind(...args) { statement.args = args; return statement; },
      async all<T>() {
        const { databaseUrl, authToken } = validateTursoSettings(settings);
        const client = createClient({ url: databaseUrl, authToken });
        try { const result = await client.execute({ sql: statement.sql, args: statement.args as never[] }); return { results: result.rows as T[] }; }
        finally { client.close(); }
      },
      async first<T>() {
        const result = await statement.all<T>();
        return result.results[0] ?? null;
      },
      async raw<T>() {
        const { databaseUrl, authToken } = validateTursoSettings(settings);
        const client = createClient({ url: databaseUrl, authToken });
        try {
          const result = await client.execute({ sql: statement.sql, args: statement.args as never[] });
          return result.rows.map(row => result.columns.map(column => row[column])) as T[];
        } finally { client.close(); }
      },
    };
    return statement;
  };
  // Public call sites only use prepare/bind/all/first/raw; write methods are intentionally absent.
  return { prepare } as unknown as D1Database;
}

export function validateTursoSettings(settings: PublicAppSettings) {
  const databaseUrl = settings.TURSO_DATABASE_URL?.trim();
  const authToken = settings.TURSO_READ_AUTH_TOKEN?.trim();
  if (!databaseUrl || !authToken) throw new Error("TURSO_PUBLIC_CATALOG_NOT_CONFIGURED");
  let parsed: URL;
  try { parsed = new URL(databaseUrl.replace(/^libsql:/, "https:")); }
  catch { throw new Error("TURSO_DATABASE_URL_INVALID"); }
  if (!["https:", "http:"].includes(parsed.protocol) || !parsed.hostname
    || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("TURSO_DATABASE_URL_INVALID");
  }
  if (parsed.protocol === "http:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
    throw new Error("TURSO_DATABASE_URL_INSECURE");
  }
  return { databaseUrl, authToken };
}

export async function readTursoPublicCatalog(settings: PublicAppSettings): Promise<TursoPublicCatalog> {
  const { databaseUrl, authToken } = validateTursoSettings(settings);
  const client = createClient({ url: databaseUrl, authToken });
  try {
    const result = await client.execute(TURSO_PUBLIC_APP_QUERY);
    if (result.rows.length > ROW_LIMIT) throw new Error("TURSO_PUBLIC_CATALOG_ROW_LIMIT");
    const publications: string[] = [], sync: Record<string, unknown>[] = [];
    for (const row of result.rows) {
      const rowType = String(row.row_type ?? "");
      const rowJson = String(row.row_json ?? "");
      if (!rowJson) throw new Error("TURSO_PUBLIC_CATALOG_INVALID_ROW");
      if (rowType === "publication") publications.push(rowJson);
      else if (rowType === "sync") sync.push(JSON.parse(rowJson) as Record<string, unknown>);
      else throw new Error("TURSO_PUBLIC_CATALOG_INVALID_ROW_TYPE");
    }
    return { publications, sync };
  } finally {
    client.close();
  }
}

export async function readTursoTrainingCatalog(settings: PublicAppSettings): Promise<string[]> {
  const { databaseUrl, authToken } = validateTursoSettings(settings);
  const client = createClient({ url: databaseUrl, authToken });
  try {
    const result = await client.execute(`SELECT json_object(${PUBLIC_COLUMNS.map(column => `'${column}',${column}`).join(",")}) AS row_json
      FROM (SELECT * FROM publications WHERE kind='capacitacion'
        AND (CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.official.canonicalId') IS NULL ELSE 1 END)
        AND ${TRAINING_PUBLICATION_ELIGIBILITY_SQL}
        ORDER BY id)`);
    return result.rows.map(row => String(row.row_json ?? ""));
  } finally { client.close(); }
}
