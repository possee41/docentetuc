import { createHash } from "node:crypto";
import { open as openFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { auditD1SqlExport, D1_TABLE_GROUPS } from "./audit-d1-sql-export.mjs";

// A D1 export is parsed locally, then imported only through caller-supplied DBs.
// No network client or credential is created by this module.
const DERIVED_TABLES = new Set(["public_snapshot_revision"]);
const MIGRATION_METADATA_TABLES = new Set(["d1_migrations", "__drizzle_migrations"]);
const PRIVATE_ORDER = [
  "user", "account", "session", "verification", "profiles", "public_profiles", "account_installations",
  "installation_credentials", "saved_publications", "notifications", "training_reminders", "designation_tracking",
  "manual_events", "manual_event_push_queue", "community_moderators", "community_rules_acceptances",
  "community_posts", "community_comments", "community_reports", "community_blocks", "community_moderation_events",
  "community_rate_limits", "community_saved_posts", "community_report_reviews", "community_pre_moderation",
  "community_pre_moderation_events", "community_user_restrictions", "community_user_restriction_events",
  "push_subscriptions", "push_preferences", "push_deliveries", "push_rate_limits", "ai_rate_limits",
  "admin_notices", "admin_notice_events", "admin_operations", "news_items", "news_sources", "news_events", "news_automation_control",
  "news_sync_status", "fdci_import_checkpoint", "fdci_automation_control",
];
const PUBLIC_COLUMNS = {
  publications: `id source external_id kind category title summary level area junta location shift character starts_at ends_at status official_url content_hash source_updated_at first_seen_at updated_at metadata circuit source_circuit_raw circuit_inference_source last_seen_at last_changed_at source_published_at registration_open_at registration_close_at expires_at source_status normalized_status removed_at circuit_confidence`.split(" "),
  sync_state: `source synced_at last_attempt_at last_successful_sync_at sync_status`.split(" "),
  news_items: `id origin_publication_id status editorial_title editorial_summary editorial_body topic relevance featured valid_from valid_until published_at replaced_by_news_id hero_image_url hero_image_alt hero_image_credit hero_image_source_url hero_image_rights_note hero_image_rights_url created_at updated_at`.split(" "),
  news_sources: `id news_item_id publication_id source_name source_title url normalized_url source_type is_primary position source_published_at created_at`.split(" "),
  juntas_document_revisions: `revision_id publication_id content_hash recorded_at snapshot_json`.split(" "),
  juntas_import_checkpoint: `root_id category status last_attempt_at last_success_at`.split(" "),
  news_sync_status: `id last_attempt_at last_successful_at status sources_json pending_candidates updated_at`.split(" "),
  fdci_import_checkpoint_public: `id revision cycle last_cycle_status last_completed_at`.split(" "),
  turso_catalog_transfer_state: `operation_id direction entity_type source cursor rows_copied bytes_copied rolling_hash status updated_at`.split(" "),
};
// Keep complete editorial records in the private store too. The public copy is
// an explicit projection below, never a replacement for the editorial record.
const PRIVATE_TABLES = [...new Set([
  ...Object.entries(D1_TABLE_GROUPS)
    .filter(([group]) => !["public_and_mixed_catalogs"].includes(group))
    .flatMap(([, tables]) => tables),
  "news_items", "news_sources", "juntas_document_revisions",
])].filter(name => !DERIVED_TABLES.has(name) && name !== "turso_catalog_transfer_state");
export const D1_EXPORT_PRIVATE_TABLES = Object.freeze([...PRIVATE_TABLES]);
export const D1_EXPORT_PUBLIC_TABLES = Object.freeze(Object.keys(PUBLIC_COLUMNS));
const PUBLIC_NEWS_FIELDS = new Set(["id", "news_item_id", "publication_id", "origin_publication_id", "status", "editorial_title", "editorial_summary", "editorial_body", "topic", "relevance", "featured", "valid_from", "valid_until", "published_at", "replaced_by_news_id", "hero_image_url", "hero_image_alt", "hero_image_credit", "hero_image_source_url", "hero_image_rights_note", "hero_image_rights_url", "created_at", "updated_at", "source_name", "source_title", "url", "normalized_url", "source_type", "is_primary", "position", "source_published_at"]);
const SENSITIVE_KEY = /(user|account|profile|email|phone|dni|password|token|cookie|session|saved|agenda|notification|reminder|designation|private|teacher|person|actor|approved_by|created_by)/i;
const SENSITIVE_TEXT = /\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b|\b(?:dni|cuil|cuit|tel(?:éfono)?|celular)\s*(?:n[º°o]?\s*)?[:#-]?\s*\d{7,}\b/i;
const TARGET_TABLES_CACHE = new WeakMap();
const TARGET_SCHEMA_CACHE = new WeakMap();

function fail(code) { throw new Error(code); }
const quote = value => `"${String(value).replaceAll('"', '""')}"`;
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const stableJson = value => JSON.stringify(canonical(value));
const hashRows = rows => createHash("sha256").update(rows.map(stableJson).join("\n")).digest("hex");
const rowsOf = result => result?.results || result?.rows || [];

// Append write-ahead receipt records with fsync. Call before committing the
// accompanying target batch, and serialize writers with the caller's lease.
export async function appendD1MigrationReceipt(path, receiptRows) {
  if (!Array.isArray(receiptRows) || receiptRows.some(row => !row || !row.table || !row.owner || !Array.isArray(row.key) || !/^[a-f0-9]{64}$/.test(row.sha256))) fail("D1_EXPORT_RECEIPT_INVALID");
  receiptRows = receiptRows.filter(row => row.inserted !== false);
  const handle = await openFile(path, "a", 0o600);
  try {
    if (receiptRows.length) await handle.writeFile(receiptRows.map(row => JSON.stringify(row)).join("\n") + "\n", "utf8");
    await handle.sync();
  } finally { await handle.close(); }
}

export function openD1SqlExport(sql) {
  const report = auditD1SqlExport(sql);
  if (report.foreignKeyViolations) fail("D1_EXPORT_FOREIGN_KEY_VIOLATIONS");
  if (!report.readyForReview) fail("D1_EXPORT_REJECTED");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec(sql.replace(/PRAGMA\s+foreign_keys\s*=\s*(?:ON|1)\s*;/gi, "PRAGMA foreign_keys=OFF;"));
    const violations = Number(db.prepare("SELECT COUNT(*) AS n FROM pragma_foreign_key_check").get().n);
    if (violations) fail("D1_EXPORT_FOREIGN_KEY_VIOLATIONS");
    return db;
  } catch (error) { db.close(); throw error; }
}

// A logical snapshot fingerprint allows a resumed run to re-export D1 while
// writes remain frozen, without persisting the sensitive SQL dump remotely.
export function fingerprintD1Export(db) {
  const hash = createHash("sha256");
  const tables = [...tableNamesSqlite(db)].sort();
  for (const table of tables) {
    const columns = sourceColumns(db, table);
    hash.update(`${table}\0${columns.join("\0")}\n`);
    const order = primaryKey(db, table);
    const rows = db.prepare(`SELECT * FROM ${quote(table)} ORDER BY ${order.length ? order.map(quote).join(",") : "rowid"}`).iterate();
    for (const row of rows) hash.update(`${stableJson(row)}\n`);
  }
  return hash.digest("hex");
}

function tableNamesSqlite(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(row => row.name));
}

async function queryRows(db, sql, args = []) {
  if (typeof db.execute === "function") {
    // A stale HTTP keep-alive can be closed by Turso between read queries.
    // Retry only a fully specified read, only this transport error, and only
    // once. Never replay a batch, receipt, ledger mutation, or other write.
    try { return rowsOf(await db.execute({ sql, args })); }
    catch (error) {
      if (!/^\s*SELECT\b/i.test(sql) && !/^\s*PRAGMA\s+table_info\s*\(/i.test(sql)) throw error;
      if (error?.cause?.code !== "UND_ERR_SOCKET") throw error;
      return rowsOf(await db.execute({ sql, args }));
    }
  }
  return rowsOf(await db.prepare(sql).bind(...args).all());
}

async function targetTableInfo(db, table) {
  return queryRows(db, `PRAGMA table_info(${quote(table)})`);
}

async function targetTables(db) {
  if (TARGET_TABLES_CACHE.has(db)) return TARGET_TABLES_CACHE.get(db);
  const tables = new Set((await queryRows(db, "SELECT name FROM sqlite_master WHERE type='table'")).map(row => String(row.name)));
  TARGET_TABLES_CACHE.set(db, tables);
  return tables;
}

async function targetBatch(db, statements) {
  if (typeof db.execute === "function") return db.batch(statements, "write");
  return db.batch(statements.map(({ sql, args }) => db.prepare(sql).bind(...args)));
}

function sourceColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${quote(table)})`).all().map(row => String(row.name));
}

function privateRows(source, table) {
  return source.prepare(`SELECT * FROM ${quote(table)}`).all();
}

function publicRows(source, table) {
  const cols = PUBLIC_COLUMNS[table];
  if (!cols) return [];
  const exists = tableNamesSqlite(source);
  if (table === "fdci_import_checkpoint_public") {
    if (!exists.has("fdci_import_checkpoint")) return [];
    return source.prepare(`SELECT id,revision,cycle,last_cycle_status,last_completed_at FROM fdci_import_checkpoint WHERE id=1 AND last_cycle_status IN ('OK','PARTIAL')`).all();
  }
  if (!exists.has(table)) return [];
  if (table === "news_items") return source.prepare(`SELECT ${cols.map(quote).join(",")} FROM news_items WHERE status='published' AND published_at IS NOT NULL`).all();
  if (table === "news_sources") return source.prepare(`SELECT ${cols.map(column => `s.${quote(column)}`).join(",")}
    FROM news_sources s JOIN news_items n ON n.id=s.news_item_id
    WHERE n.status='published' AND n.published_at IS NOT NULL`).all();
  if (table === "juntas_document_revisions") {
    const rows = source.prepare(`SELECT r.${quote("revision_id")},r.${quote("publication_id")},r.${quote("content_hash")},r.${quote("recorded_at")},r.${quote("snapshot_json")}
      FROM juntas_document_revisions r JOIN publications p ON p.id=r.publication_id
      WHERE p.source='Padrones y Comunicados' AND p.kind='junta' AND p.removed_at IS NULL`).all();
    return rows.filter(row => isSafePublicSnapshot(row.snapshot_json));
  }
  if (table === "juntas_import_checkpoint") return source.prepare(`SELECT root_id,category,status,last_attempt_at,last_success_at
    FROM juntas_import_checkpoint WHERE category IN ('Padrones','Comunicados','Llamados abiertos')`).all();
  if (table === "news_sync_status") {
    return source.prepare(`SELECT id,last_attempt_at,last_successful_at,status,sources_json,pending_candidates,updated_at
      FROM news_sync_status`).all().map(row => ({ ...row, sources_json: safeNewsSources(row.sources_json) }));
  }
  return source.prepare(`SELECT ${cols.map(quote).join(",")} FROM ${quote(table)}`).all();
}

// sources_json is an operational summary, not an error log. Keep only the
// public status fields and fail closed for malformed/non-array payloads.
function safeNewsSources(value) {
  try {
    const parsed = JSON.parse(String(value));
    if (!Array.isArray(parsed)) return "[]";
    return JSON.stringify(parsed.map(item => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      const result = {};
      for (const key of ["source", "name", "status", "lastAttemptAt", "lastSuccessAt", "itemCount"]) {
        if (item[key] !== undefined && ["string", "number"].includes(typeof item[key])) result[key] = item[key];
      }
      return Object.keys(result).length ? result : null;
    }).filter(Boolean));
  } catch { return "[]"; }
}

export function isSafePublicSnapshot(serialized) {
  try {
    const snapshot = typeof serialized === "string" ? JSON.parse(serialized) : serialized;
    if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return false;
    const inspect = value => {
      if (!value || typeof value !== "object") return true;
      for (const [key, child] of Object.entries(value)) {
        if (SENSITIVE_KEY.test(key) || typeof child === "string" && SENSITIVE_TEXT.test(child) || !inspect(child)) return false;
      }
      return true;
    };
    return inspect(snapshot) && snapshot.removed_at == null && !["candidate", "draft", "private"].includes(String(snapshot.status || "").toLowerCase());
  } catch { return false; }
}

function projectionRows(source, target, table, owner, privateSourceRows = null) {
  if (owner === "private") return { rows: privateSourceRows || privateRows(source, table), columns: sourceColumns(source, table), table };
  const rows = publicRows(source, table);
  const sourceTable = table === "fdci_import_checkpoint_public" ? "fdci_import_checkpoint" : table;
  const sourceNames = tableNamesSqlite(source).has(sourceTable) ? new Set(sourceColumns(source, sourceTable)) : new Set();
  const required = PUBLIC_COLUMNS[table] || [];
  if (table === "fdci_import_checkpoint_public") {
    const sourceNames2 = new Set(sourceColumns(source, "fdci_import_checkpoint"));
    for (const column of required) if (!sourceNames2.has(column)) fail("D1_EXPORT_FDCI_SCHEMA_INVALID");
  } else if (rows.length) for (const column of required) if (!sourceNames.has(column)) fail(`D1_EXPORT_PUBLIC_SCHEMA_MISSING_${table.toUpperCase()}`);
  const names = new Set(rows.length ? Object.keys(rows[0]) : required);
  const allowed = required.filter(name => names.has(name));
  if (table === "news_items" || table === "news_sources") {
    for (const key of Object.keys(rows[0] || {})) if (!PUBLIC_NEWS_FIELDS.has(key)) fail("D1_EXPORT_PUBLIC_NEWS_FIELD_NOT_ALLOWED");
  }
  return { rows, columns: allowed, table };
}

function compareRows(sourceRows, targetRows, columns) {
  // Ordering by just the first column is not deterministic when it repeats
  // (for example, a user's multiple saved publications). Compare complete
  // canonical rows, retaining duplicate rows and their value types.
  return fingerprintD1ProjectionRows(sourceRows, columns).sha256 === fingerprintD1ProjectionRows(targetRows, columns).sha256;
}

export function fingerprintD1ProjectionRows(rows, columns) {
  if (!Array.isArray(rows) || !Array.isArray(columns) || columns.some(column => typeof column !== "string"))
    fail("D1_EXPORT_PROJECTION_INVALID");
  const normalized = rows.map(row => Object.fromEntries(columns.map(column => [column, row[column] ?? null])))
    .sort((a, b) => {
      const left = stableJson(a), right = stableJson(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  return { rowCount: normalized.length, sha256: hashRows(normalized) };
}

function createD1ExportPlan(source) {
  const tables = tableNamesSqlite(source);
  const classified = new Set(Object.values(D1_TABLE_GROUPS).flat());
  for (const table of tables) if (!classified.has(table) && !DERIVED_TABLES.has(table) && !MIGRATION_METADATA_TABLES.has(table)) fail(`D1_EXPORT_TABLE_UNCLASSIFIED_${table.toUpperCase()}`);
  const plan = [];
  for (const table of PRIVATE_ORDER) if (tables.has(table)) plan.push({ owner: "private", table });
  for (const table of [...tables].sort()) if (PRIVATE_TABLES.includes(table) && !plan.some(item => item.table === table)) plan.push({ owner: "private", table });
  for (const table of Object.keys(PUBLIC_COLUMNS)) {
    if (table === "fdci_import_checkpoint_public") {
      if (tables.has("fdci_import_checkpoint")) plan.push({ owner: "public", table });
    } else if (tables.has(table)) plan.push({ owner: "public", table });
  }
  return { tables, plan, derivedTablesOmitted: [...tables].filter(table => DERIVED_TABLES.has(table)).sort(),
    migrationMetadataOmitted: [...tables].filter(table => MIGRATION_METADATA_TABLES.has(table)).sort() };
}

export function fingerprintD1ExportProjections(source) {
  const prepared = createD1ExportPlan(source);
  const tables = prepared.plan.map(item => {
    const projection = projectionRows(source, null, item.table, item.owner);
    const sourceTable = item.table === "fdci_import_checkpoint_public" ? "fdci_import_checkpoint" : item.table;
    return {
      owner: item.owner,
      table: item.table,
      columns: projection.columns,
      primaryKey: primaryKey(source, sourceTable),
      ...fingerprintD1ProjectionRows(projection.rows, projection.columns),
    };
  });
  return {
    schemaVersion: 1,
    sourceFingerprint: fingerprintD1Export(source),
    tables,
    derivedTablesOmitted: prepared.derivedTablesOmitted,
    migrationMetadataOmitted: prepared.migrationMetadataOmitted,
  };
}

export async function verifyD1ExportProjectionManifest(targets, manifest) {
  if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.tables))
    fail("D1_EXPORT_PROJECTION_MANIFEST_INVALID");
  const results = [];
  for (const expected of manifest.tables) {
    if (!expected || !["public", "private"].includes(expected.owner) ||
        typeof expected.table !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(expected.table) ||
        !Array.isArray(expected.columns) || !expected.columns.length ||
        expected.columns.some(column => typeof column !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) ||
        !Array.isArray(expected.primaryKey) || !expected.primaryKey.length ||
        expected.primaryKey.some(column => typeof column !== "string" || !expected.columns.includes(column)) ||
        !Number.isSafeInteger(expected.rowCount) || expected.rowCount < 0 ||
        !/^[a-f0-9]{64}$/.test(expected.sha256 || "")) fail("D1_EXPORT_PROJECTION_MANIFEST_INVALID");
    const target = targets[expected.owner];
    if (!target) fail("D1_EXPORT_TARGET_UNAVAILABLE");
    await assertTargetColumns(target, expected.table, expected.columns, expected.primaryKey);
    const targetRows = await queryRows(target,
      `SELECT ${expected.columns.map(quote).join(",")} FROM ${quote(expected.table)}`);
    const actual = fingerprintD1ProjectionRows(targetRows, expected.columns);
    if (actual.rowCount !== expected.rowCount || actual.sha256 !== expected.sha256)
      fail(`D1_EXPORT_RECONCILIATION_MISMATCH_${expected.table.toUpperCase()}`);
    results.push({ owner: expected.owner, table: expected.table, rowCount: actual.rowCount, sha256: actual.sha256 });
  }
  return { ok: true, tables: results.length, rows: results.reduce((sum, item) => sum + item.rowCount, 0), results };
}

export async function prepareD1ExportMigration(source, targets) {
  const prepared = createD1ExportPlan(source);
  const publicTargetTables = await targetTables(targets.public);
  const privateTargetTables = await targetTables(targets.private);
  const missing = [];
  for (const table of prepared.tables) {
    if (DERIVED_TABLES.has(table) || MIGRATION_METADATA_TABLES.has(table)) continue;
    if (PRIVATE_TABLES.includes(table) && !privateTargetTables.has(table)) missing.push(`private:${table}`);
    if (PUBLIC_COLUMNS[table] && !publicTargetTables.has(table)) missing.push(`public:${table}`);
    if (table === "fdci_import_checkpoint" && !publicTargetTables.has("fdci_import_checkpoint_public")) missing.push("public:fdci_import_checkpoint_public");
  }
  if (missing.length) fail(`D1_EXPORT_TARGET_SCHEMA_MISSING:${missing.sort().join(",")}`);
  return { plan: prepared.plan, derivedTablesOmitted: prepared.derivedTablesOmitted,
    migrationMetadataOmitted: prepared.migrationMetadataOmitted };
}

export async function measureD1ExportPlan(source, targets, preparedPlan) {
  const prepared = preparedPlan || await prepareD1ExportMigration(source, targets);
  let rows = 0, bytes = 0;
  for (const item of prepared.plan) {
    const projection = projectionRows(source, targets[item.owner], item.table, item.owner);
    for (const row of projection.rows) { rows++; bytes += Buffer.byteLength(JSON.stringify(row)); }
  }
  if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(bytes)) fail("D1_EXPORT_MEASURE_INVALID");
  return { rows, bytes, tables: prepared.plan.length };
}

function cursorDecode(cursor) {
  if (!cursor) return { index: 0, lastKey: null };
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!Number.isSafeInteger(value.index) || value.index < 0 || value.lastKey !== null && !Array.isArray(value.lastKey)) fail("D1_EXPORT_CURSOR_INVALID");
    return value;
  } catch { fail("D1_EXPORT_CURSOR_INVALID"); }
}
const cursorEncode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

function primaryKey(source, table) {
  return source.prepare(`PRAGMA table_info(${quote(table)})`).all().filter(row => Number(row.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk)).map(row => String(row.name));
}

async function assertTargetColumns(target, table, columns, expectedPk) {
  let cache = TARGET_SCHEMA_CACHE.get(target);
  if (!cache) { cache = new Map(); TARGET_SCHEMA_CACHE.set(target, cache); }
  if (!cache.has(table)) cache.set(table, targetTableInfo(target, table));
  const info = await cache.get(table);
  const names = new Set(info.map(row => String(row.name)));
  for (const column of columns) if (!names.has(column)) fail(`D1_EXPORT_TARGET_COLUMN_MISSING_${table.toUpperCase()}_${column.toUpperCase()}`);
  const targetPk = info.filter(row => Number(row.pk) > 0).sort((a, b) => Number(a.pk) - Number(b.pk)).map(row => String(row.name));
  if (!targetPk.length) fail(`D1_EXPORT_TARGET_PRIMARY_KEY_MISSING_${table.toUpperCase()}`);
  if (expectedPk && JSON.stringify(targetPk) !== JSON.stringify(expectedPk)) fail(`D1_EXPORT_TARGET_PRIMARY_KEY_MISMATCH_${table.toUpperCase()}`);
  return targetPk;
}

function normalizePublicRow(table, row) {
  if (table === "news_items" && (row.status !== "published" || !row.published_at)) fail("D1_EXPORT_NEWS_PRIVATE_ROW");
  if (table === "news_sources" && (!row.news_item_id || !row.normalized_url?.startsWith("https://"))) fail("D1_EXPORT_NEWS_SOURCE_INVALID");
  return row;
}

export async function importD1ExportPage(source, targets, options = {}) {
  const rowLimit = options.rowLimit ?? 100;
  const byteLimit = options.byteLimit ?? 10 * 1024 * 1024;
  if (!Number.isSafeInteger(rowLimit) || rowLimit < 1 || rowLimit > 10_000 || !Number.isSafeInteger(byteLimit) || byteLimit < 1 || byteLimit > 100 * 1024 * 1024) fail("D1_EXPORT_LIMIT_INVALID");
  const { plan, derivedTablesOmitted } = options.preparedPlan || await prepareD1ExportMigration(source, targets);
  let { index, lastKey } = cursorDecode(options.cursor || "");
  if (index > plan.length) fail("D1_EXPORT_CURSOR_INVALID");
  const cumulativeRows = options.cumulativeRows ?? 0;
  const cumulativeBytes = options.cumulativeBytes ?? 0;
  const maxCumulativeRows = options.maxCumulativeRows ?? Number.MAX_SAFE_INTEGER;
  const maxCumulativeBytes = options.maxCumulativeBytes ?? Number.MAX_SAFE_INTEGER;
  if (![cumulativeRows, cumulativeBytes, maxCumulativeRows, maxCumulativeBytes].every(Number.isSafeInteger) ||
      cumulativeRows < 0 || cumulativeBytes < 0 || maxCumulativeRows < cumulativeRows || maxCumulativeBytes < cumulativeBytes) fail("D1_EXPORT_CUMULATIVE_LIMIT_INVALID");
  let imported = 0, scanned = 0, bytes = 0, conflicts = 0;
  const receipt = [];
  while (index < plan.length && scanned < rowLimit) {
    const item = plan[index], target = targets[item.owner];
    const projection = projectionRows(source, target, item.table, item.owner);
    const sourceTable = item.table === "fdci_import_checkpoint_public" ? "fdci_import_checkpoint" : item.table;
    const pks = primaryKey(source, sourceTable);
    const targetTable = item.table;
    const targetPks = await assertTargetColumns(target, targetTable, projection.columns, pks);
    if (item.owner === "private" && projection.columns.length !== sourceColumns(source, sourceTable).length) fail(`D1_EXPORT_PRIVATE_COLUMN_LOSS_${targetTable.toUpperCase()}`);
    const rows = projection.rows.map(row => item.owner === "public" ? normalizePublicRow(targetTable, row) : row);
    const sortKey = row => pks.map(key => row[key]);
    const ordered = rows.sort((a, b) => JSON.stringify(sortKey(a)).localeCompare(JSON.stringify(sortKey(b))));
    let offset = lastKey ? ordered.findIndex(row => JSON.stringify(sortKey(row)) === JSON.stringify(lastKey)) + 1 : 0;
    if (lastKey && offset === 0) fail("D1_EXPORT_CURSOR_KEY_MISSING");
    const inserts = [], manifest = [];
    for (; offset < ordered.length && scanned < rowLimit; offset++) {
      const row = ordered[offset], rowBytes = Buffer.byteLength(JSON.stringify(row));
      if (rowBytes > byteLimit) fail("D1_EXPORT_ROW_BYTES_LIMIT");
      if (bytes + rowBytes > byteLimit) break;
      if (cumulativeRows + scanned + 1 > maxCumulativeRows || cumulativeBytes + bytes + rowBytes > maxCumulativeBytes) fail("D1_EXPORT_CUMULATIVE_BUDGET_EXCEEDED");
      const existing = await queryRows(target, `SELECT ${projection.columns.map(quote).join(",")} FROM ${quote(targetTable)} WHERE ${targetPks.map(key => `${quote(key)}=?`).join(" AND ")}`, targetPks.map(key => row[key]));
      if (existing.length) {
        if (!compareRows([row], existing, projection.columns)) { conflicts++; fail(`D1_EXPORT_IDENTITY_CONFLICT_${targetTable.toUpperCase()}`); }
        manifest.push({ owner: item.owner, table: targetTable, key: sortKey(row), inserted: false,
          sha256: hashRows([Object.fromEntries(projection.columns.map(column => [column, row[column] ?? null]))]) });
      } else {
        inserts.push({ row, rowBytes, key: sortKey(row) });
        manifest.push({ owner: item.owner, table: targetTable, key: sortKey(row), inserted: true,
          sha256: hashRows([Object.fromEntries(projection.columns.map(column => [column, row[column] ?? null]))]) });
      }
      bytes += rowBytes;
      scanned++;
      lastKey = sortKey(row);
    }
    if (manifest.length) {
      if (typeof options.beforeWrite !== "function") fail("D1_EXPORT_RECEIPT_WRITER_REQUIRED");
      await options.beforeWrite(manifest);
    }
    if (inserts.length) {
      const statements = inserts.map(({ row }) => ({
        sql: `INSERT OR IGNORE INTO ${quote(targetTable)} (${projection.columns.map(quote).join(",")}) VALUES (${projection.columns.map(() => "?").join(",")})`,
        args: projection.columns.map(column => row[column] ?? null),
      }));
      await targetBatch(target, statements);
      // A concurrent identical importer is safe; a competing value is a hard stop.
      for (const { row } of inserts) {
        const found = await queryRows(target, `SELECT ${projection.columns.map(quote).join(",")} FROM ${quote(targetTable)} WHERE ${targetPks.map(key => `${quote(key)}=?`).join(" AND ")}`, targetPks.map(key => row[key]));
        if (!compareRows([row], found, projection.columns)) fail(`D1_EXPORT_CONCURRENT_CONFLICT_${targetTable.toUpperCase()}`);
      }
      imported += inserts.length;
      receipt.push(...manifest.filter(row => row.inserted));
    }
    if (offset >= ordered.length) { index++; lastKey = null; }
    else break;
    if (bytes >= byteLimit || scanned >= rowLimit) break;
  }
  const complete = index >= plan.length;
  return { importedRows: imported, scannedRows: scanned, bytes, cumulativeRows: cumulativeRows + scanned,
    cumulativeBytes: cumulativeBytes + bytes, complete, cursor: complete ? null : cursorEncode({ index, lastKey }), derivedTablesOmitted, conflicts, receipt };
}

// Reverses only rows identified by the durable write-ahead receipt. A row that
// was edited after import, or whose source value changed, aborts before deletion.
export async function rollbackD1ExportImport(source, targets, receiptRows) {
  if (!Array.isArray(receiptRows)) fail("D1_EXPORT_RECEIPT_INVALID");
  const { plan } = await prepareD1ExportMigration(source, targets);
  const planKeys = new Set(plan.map(item => `${item.owner}:${item.table}`));
  const unique = new Map();
  for (const row of receiptRows) {
    if (!row || !planKeys.has(`${row.owner}:${row.table}`) || !Array.isArray(row.key) || !/^[a-f0-9]{64}$/.test(row.sha256)) fail("D1_EXPORT_RECEIPT_INVALID");
    unique.set(`${row.owner}:${row.table}:${JSON.stringify(row.key)}`, row);
  }
  const order = new Map(plan.map((item, index) => [`${item.owner}:${item.table}`, index]));
  const pending = [...unique.values()].sort((a, b) => order.get(`${b.owner}:${b.table}`) - order.get(`${a.owner}:${a.table}`));
  let alreadyAbsent = 0;
  const deletes = [];
  for (const receipt of pending) {
    const table = receipt.table, target = targets[receipt.owner];
    const projection = projectionRows(source, target, table, receipt.owner);
    const pk = await assertTargetColumns(target, table, projection.columns, primaryKey(source, table === "fdci_import_checkpoint_public" ? "fdci_import_checkpoint" : table));
    if (receipt.key.length !== pk.length) fail("D1_EXPORT_RECEIPT_INVALID");
    const where = pk.map(key => `${quote(key)}=?`).join(" AND ");
    const found = await queryRows(target, `SELECT ${projection.columns.map(quote).join(",")} FROM ${quote(table)} WHERE ${where}`, receipt.key);
    if (!found.length) { alreadyAbsent++; continue; }
    const sourceRow = projection.rows.find(row => JSON.stringify(pk.map(key => row[key])) === JSON.stringify(receipt.key));
    if (!sourceRow) fail("D1_EXPORT_ROLLBACK_SOURCE_CHANGED");
    const expectedHash = hashRows([Object.fromEntries(projection.columns.map(column => [column, sourceRow[column] ?? null]))]);
    const actualHash = hashRows([Object.fromEntries(projection.columns.map(column => [column, found[0][column] ?? null]))]);
    if (expectedHash !== receipt.sha256 || actualHash !== receipt.sha256) fail("D1_EXPORT_ROLLBACK_CONFLICT");
    deletes.push({ owner: receipt.owner, target, sql: `DELETE FROM ${quote(table)} WHERE ${where}`, args: receipt.key });
  }
  // Validate every candidate before the first write. Per-store batches are
  // transactional and preserve reverse dependency order within each store.
  for (const owner of ["public", "private"]) {
    const statements = deletes.filter(item => item.owner === owner).map(({ sql, args }) => ({ sql, args }));
    if (statements.length) await targetBatch(targets[owner], statements);
  }
  const deletedRows = deletes.length;
  return { ok: true, deletedRows, alreadyAbsent };
}

export async function reconcileD1Export(source, targets) {
  const { plan, derivedTablesOmitted, migrationMetadataOmitted } = await prepareD1ExportMigration(source, targets);
  const results = [];
  for (const item of plan) {
    const projection = projectionRows(source, targets[item.owner], item.table, item.owner);
    const targetRows = await queryRows(targets[item.owner], `SELECT ${projection.columns.map(quote).join(",")} FROM ${quote(item.table)}`);
    if (!compareRows(projection.rows, targetRows, projection.columns)) fail(`D1_EXPORT_RECONCILIATION_MISMATCH_${item.table.toUpperCase()}`);
    results.push({ owner: item.owner, table: item.table, rows: projection.rows.length, sha256: hashRows(projection.rows) });
  }
  return { ok: true, tables: results.length, rows: results.reduce((sum, item) => sum + item.rows, 0), results, derivedTablesOmitted, migrationMetadataOmitted };
}

// Before moving readers back to D1 after cutover, merge Turso-owned changes
// into D1. It accepts only D1 rows that still match the original snapshot (or
// the already-applied target value), so concurrent D1 writes stop the rollback.
export async function reconcileTursoWritesToD1(source, targets, d1, { authorizeBudget, beforeWrite, maxStatements = 100, maxRowsScanned, baselineReceipts = [] } = {}) {
  if (typeof authorizeBudget !== "function") fail("D1_ROLLBACK_BUDGET_GUARD_REQUIRED");
  if (!Number.isSafeInteger(maxStatements) || maxStatements < 1 || maxStatements > 1000) fail("D1_ROLLBACK_LIMIT_INVALID");
  const { plan } = await prepareD1ExportMigration(source, targets);
  const manifest = new Map(baselineReceipts.map(row => [`${row.owner}:${row.table}:${JSON.stringify(row.key)}`, row.sha256]));
  const canonical = new Map();
  for (const item of plan) {
    const owner = PRIVATE_TABLES.includes(item.table) ? "private" : item.owner;
    const table = item.table === "fdci_import_checkpoint_public" ? "fdci_import_checkpoint" : item.table;
    const prior = canonical.get(table);
    if (!prior || owner === "private") canonical.set(table, { owner, item });
  }
  const changes = [];
  if (!Number.isSafeInteger(maxRowsScanned) || maxRowsScanned < 1) fail("D1_ROLLBACK_READ_CAP_REQUIRED");
  await authorizeBudget({ phase: "turso-to-d1-scan", rowsReadMax: maxRowsScanned });
  let rowsScanned = 0;
  for (const [table, { owner, item }] of canonical) {
    // The private archive preserves the complete source, but it is not a
    // reverse-sync of subsequent public writes. Never silently prefer the
    // archived copy over changed public state during post-cutover rollback.
    if (owner === "private" && ["juntas_document_revisions", "sync_state"].includes(table)) {
      const publicProjection = projectionRows(source, targets.public, table, "public");
      const currentPublic = await queryRows(targets.public, `SELECT ${publicProjection.columns.map(quote).join(",")} FROM ${quote(table)}`);
      rowsScanned += publicProjection.rows.length + currentPublic.length;
      if (rowsScanned > maxRowsScanned) fail("D1_ROLLBACK_READ_CAP_EXCEEDED");
      if (!compareRows(publicProjection.rows, currentPublic, publicProjection.columns))
        fail(`D1_ROLLBACK_PUBLIC_ARCHIVE_RECONCILIATION_REQUIRED_${table.toUpperCase()}`);
    }
    const baselineFull = source.prepare(`SELECT * FROM ${quote(table)}`).all();
    const projection = projectionRows(source, targets[owner], item.table, owner, baselineFull);
    const columns = projection.columns;
    const pk = primaryKey(source, table);
    const baselineByKey = new Map(baselineFull.map(row => [JSON.stringify(pk.map(key => row[key])), row]));
    const baselineProjected = projection.rows;
    const targetRows = await queryRows(targets[owner], `SELECT ${columns.map(quote).join(",")} FROM ${quote(item.table)}`);
    // Count rows returned from both stores and the source projection. Using a
    // maximum undercounted the actual reconciliation work when stores differed.
    rowsScanned += baselineFull.length + (owner === "private" ? 0 : baselineProjected.length) + targetRows.length;
    if (rowsScanned > maxRowsScanned) fail("D1_ROLLBACK_READ_CAP_EXCEEDED");
    const projectedByKey = new Map(baselineProjected.map(row => [JSON.stringify(pk.map(key => row[key])), row]));
    const currentByKey = new Map(targetRows.map(row => [JSON.stringify(pk.map(key => row[key])), row]));
    const allKeys = new Set([...projectedByKey.keys(), ...currentByKey.keys()]);
    const fullColumns = sourceColumns(source, table);
    for (const key of allKeys) {
      const before = projectedByKey.get(key), after = currentByKey.get(key), base = baselineByKey.get(key);
      if (before && after && compareRows([before], [after], columns) || !before && !after) continue;
      const receiptKey = `${owner}:${item.table}:${key}`;
      const baselineSha256 = manifest.get(receiptKey);
      if (before && (!baselineSha256 || baselineSha256 !== hashRows([Object.fromEntries(columns.map(column => [column, before[column] ?? null]))])))
        fail(`D1_ROLLBACK_BASELINE_UNVERIFIED_${table.toUpperCase()}`);
      if (!after) { changes.push({ table, pk, key: JSON.parse(key), before: base, baselineSha256, after: null, columns: fullColumns, projectionColumns: columns, kind: "delete" }); continue; }
      if (!base && columns.length !== fullColumns.length) fail(`D1_ROLLBACK_NEW_ROW_INCOMPLETE_${table.toUpperCase()}`);
      const desired = base ? { ...base, ...after } : after;
      changes.push({ table, pk, key: JSON.parse(key), before: base, baselineSha256, after: desired, columns: fullColumns, projectionColumns: columns, kind: "upsert" });
    }
  }
  if (rowsScanned > maxRowsScanned) fail("D1_ROLLBACK_READ_CAP_EXCEEDED");
  await authorizeBudget({ phase: "turso-to-d1-reconciliation", rowsScanned, d1ReadsMax: changes.length, d1WritesMax: changes.length });

  // Apply inserts/updates in dependency order and deletes in reverse order.
  const tableOrder = new Map([...canonical.keys()].map((table, index) => [table, index]));
  changes.sort((a, b) => a.kind === b.kind
    ? (a.kind === "delete" ? tableOrder.get(b.table) - tableOrder.get(a.table) : tableOrder.get(a.table) - tableOrder.get(b.table))
    : a.kind === "delete" ? 1 : -1);
  let applied = 0, alreadyCurrent = 0;
  for (let offset = 0; offset < changes.length; offset += maxStatements) {
    const page = changes.slice(offset, offset + maxStatements);
    const statements = [];
    for (const change of page) {
      const where = change.pk.map(key => `${quote(key)}=?`).join(" AND ");
      const live = await queryRows(d1, `SELECT * FROM ${quote(change.table)} WHERE ${where}`, change.key);
      if (change.kind === "delete") {
        if (!live.length) { alreadyCurrent++; continue; }
        if (!compareRows([change.before], live, change.columns)) fail(`D1_ROLLBACK_CONCURRENT_WRITE_${change.table.toUpperCase()}`);
        if (hashRows([Object.fromEntries(change.projectionColumns.map(column => [column, live[0][column] ?? null]))]) !== change.baselineSha256)
          fail(`D1_ROLLBACK_CONCURRENT_WRITE_${change.table.toUpperCase()}`);
        statements.push({ sql: `DELETE FROM ${quote(change.table)} WHERE ${where}`, args: change.key });
      } else {
        if (live.length && compareRows([change.after], live, change.columns)) { alreadyCurrent++; continue; }
        if (change.before ? !compareRows([change.before], live, change.columns) : live.length !== 0)
          fail(`D1_ROLLBACK_CONCURRENT_WRITE_${change.table.toUpperCase()}`);
        if (change.before && hashRows([Object.fromEntries(change.projectionColumns.map(column => [column, live[0][column] ?? null]))]) !== change.baselineSha256)
          fail(`D1_ROLLBACK_CONCURRENT_WRITE_${change.table.toUpperCase()}`);
        const updates = change.columns.filter(column => !change.pk.includes(column));
        const sql = `INSERT INTO ${quote(change.table)} (${change.columns.map(quote).join(",")}) VALUES (${change.columns.map(() => "?").join(",")})` +
          (updates.length ? ` ON CONFLICT(${change.pk.map(quote).join(",")}) DO UPDATE SET ${updates.map(column => `${quote(column)}=excluded.${quote(column)}`).join(",")}` : " ON CONFLICT DO NOTHING");
        statements.push({ sql, args: change.columns.map(column => change.after[column] ?? null) });
      }
    }
    if (statements.length) {
      await beforeWrite?.();
      await d1.batch(statements);
    }
    applied += statements.length;
  }
  return { ok: true, rowsScanned, changes: changes.length, applied, alreadyCurrent, d1Metrics: d1.metrics?.() || null };
}

