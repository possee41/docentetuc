import { checkTursoFreeResourceBudget } from "./turso-resource-budget.mjs";
import { configuredDatabaseBackend } from "../lib/private-auth-settings.ts";

const PUBLIC_TABLES = new Set(["publications", "sync_state", "news_items", "news_sources", "news_sync_status",
  "juntas_document_revisions", "juntas_import_checkpoint", "fdci_import_checkpoint_public", "turso_catalog_transfer_state", "turso_catalog_sync_lock"]);
const SOURCE_NAMES = new Set(["SIME", "Capacitación Docente", "CeNET / INET", "INFoD / AulaS-TIC", "Padrones y Comunicados"]);
const PRIVATE_KEY = /(user|account|profile|email|phone|dni|password|token|cookie|session|saved|agenda|notification|reminder|teacher|person)/i;
const PRIVATE_TEXT = /\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b|\b(?:dni|cuil|cuit|tel(?:éfono)?|celular)\s*(?:n[º°o]?\s*)?[:#-]?\s*\d{7,}\b/i;

function tablesIn(sql) {
  const names = [];
  for (const match of sql.matchAll(/\b(?:FROM|JOIN|INTO|DELETE\s+FROM)\s+([a-z_][a-z0-9_]*)/gi)) names.push(match[1].toLowerCase());
  for (const match of sql.matchAll(/\bUPDATE\s+(?!SET\b)([a-z_][a-z0-9_]*)/gi)) names.push(match[1].toLowerCase());
  return names;
}

function resultMeta(result) {
  return {
    rows_read: Number.isFinite(result.rowsRead) ? result.rowsRead : result.rows?.length || 0,
    rows_written: Number.isFinite(result.rowsWritten) ? result.rowsWritten : Number(result.rowsAffected || 0),
    changes: Number(result.rowsAffected || 0),
  };
}

export function createTursoPublicDatabase(client) {
  const prepare = sql => {
    const tables = tablesIn(sql);
    if (!tables.length || tables.some(name => !PUBLIC_TABLES.has(name))) throw new Error("TURSO_PUBLIC_SQL_TABLE_FORBIDDEN");
    const statement = { sql, args: [], bind(...args) { statement.args = args; return statement; },
      async all() { const result = await client.execute({ sql: statement.sql, args: statement.args }); return { results: result.rows, meta: resultMeta(result) }; },
      async first() { const result = await statement.all(); return result.results[0] || null; },
      async run() { const result = await client.execute({ sql: statement.sql, args: statement.args }); return { meta: resultMeta(result) }; },
    };
    return statement;
  };
  return {
    prepare,
    async batch(statements) {
      for (const statement of statements) if (tablesIn(statement.sql).some(name => !PUBLIC_TABLES.has(name)) || !tablesIn(statement.sql).length)
        throw new Error("TURSO_PUBLIC_SQL_TABLE_FORBIDDEN");
      const result = await client.batch(statements.map(statement => ({ sql: statement.sql, args: statement.args || [] })), "write");
      return result.map(item => ({ meta: resultMeta(item) }));
    },
  };
}

export function publicCatalogPayloadIsSafe(value) {
  const visit = item => {
    if (typeof item === "string") return !PRIVATE_TEXT.test(item);
    if (!item || typeof item !== "object") return true;
    if (Array.isArray(item)) return item.every(visit);
    return Object.entries(item).every(([key, child]) => !PRIVATE_KEY.test(key) && visit(child));
  };
  try {
    const metadata = typeof value?.metadata === "string" ? JSON.parse(value.metadata) : value?.metadata;
    return visit(metadata || {}) && Object.entries(value || {}).filter(([key]) => key !== "metadata").every(([, child]) => visit(child));
  } catch { return false; }
}

export function isTursoPublicOwner(env, source) {
  if (!SOURCE_NAMES.has(source)) throw new Error("TURSO_PUBLIC_OWNER_SOURCE_INVALID");
  return env.TURSO_PUBLIC_OWNER_ENABLED === "true" && new Set((env.TURSO_PUBLIC_OWNER_SOURCES || "")
    .split(",").map(value => value.trim()).filter(Boolean)).has(source);
}

export async function withTursoPublicOwner(env, source, run, dependencies = {}) {
  const backend = configuredDatabaseBackend(env);
  if (!isTursoPublicOwner(env, source)) {
    if (backend === "turso")
      throw new Error("TURSO_PUBLIC_OWNER_REQUIRED");
    if (!env.DB) throw new Error("D1_PUBLIC_CATALOG_NOT_CONFIGURED");
    return run(env.DB, { owner: "d1" });
  }
  if (!env.TURSO_DATABASE_URL || !env.TURSO_SYNC_AUTH_TOKEN || !env.TURSO_PLATFORM_READ_TOKEN)
    throw new Error("TURSO_PUBLIC_OWNER_NOT_CONFIGURED");
  const budget = await (dependencies.checkResourceBudget || checkTursoFreeResourceBudget)(env, dependencies.fetcher || fetch);
  if (!budget.ok) throw new Error(`TURSO_PUBLIC_OWNER_BUDGET_BLOCKED:${budget.reason}`);
  const createClient = dependencies.createClient || (await import("@libsql/client/web")).createClient;
  const client = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_SYNC_AUTH_TOKEN });
  const db = createTursoPublicDatabase(client), now = (dependencies.now || Date.now)();
  const owner = dependencies.randomUUID ? dependencies.randomUUID() : crypto.randomUUID();
  let locked = false;
  try {
    const result = await db.prepare("UPDATE turso_catalog_sync_lock SET owner=?,lease_until=? WHERE id=1 AND lease_until<? RETURNING owner")
      .bind(owner,now+10*60_000,now).all();
    locked = result.results.length === 1;
    if (!locked) throw new Error("TURSO_PUBLIC_OWNER_BUSY");
    return await run(db, { owner: "turso", budget });
  } finally {
    if (locked) {
      try { await db.prepare("UPDATE turso_catalog_sync_lock SET owner='',lease_until=0 WHERE id=1 AND owner=?").bind(owner).run(); }
      catch { /* The lease expires and remains fail-closed. */ }
    }
    client.close();
  }
}
