import { createHash } from "node:crypto";
import { chmod, mkdir, realpath, stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { D1_TABLE_GROUPS } from "./audit-d1-sql-export.mjs";

const API = "https://api.cloudflare.com/client/v4";
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWED_TABLES = new Set([...Object.values(D1_TABLE_GROUPS).flat(), "d1_migrations", "__drizzle_migrations"]);
const INTERNAL_TABLES = new Set(["d1_migrations", "__drizzle_migrations"]);
const EMPTY_HASH = "0".repeat(64);
const SPOOL_APPLICATION_ID = 0x44544258;
const fail = code => { throw new Error(code); };
const quote = value => `"${String(value).replaceAll('"', '""')}"`;
const stable = value => JSON.stringify(Object.fromEntries(Object.keys(value).sort().map(key => [key, typeof value[key] === "boolean" ? Number(value[key]) : value[key]])));
const hash = value => createHash("sha256").update(value).digest("hex");
const inside = (root, path) => {
  const rel = relative(root, path);
  return rel === "" || rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};
const cleanMetric = value => Number.isSafeInteger(value) && value >= 0;

export function buildD1BatchPageQuery({ table, columns, primaryKey, cursor, limit }) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table || "") || !ALLOWED_TABLES.has(table) ||
      !Array.isArray(columns) || !columns.length || !Array.isArray(primaryKey) || !primaryKey.length ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      cursor !== null && (!Array.isArray(cursor) || cursor.length !== primaryKey.length)) fail("D1_BATCH_QUERY_CONFIG_INVALID");
  const quotedTable = quote(table), ordered = primaryKey.map(quote).join(",");
  if (cursor === null) return { sql: `SELECT * FROM ${quotedTable} ORDER BY ${ordered} LIMIT ?`, params: [limit] };
  const clauses = primaryKey.map((column, index) => {
    const equal = primaryKey.slice(0, index).map(previous => `${quote(previous)}=?`);
    return `(${[...equal, `${quote(column)}>?`].join(" AND ")})`;
  });
  const params = [];
  for (let index = 0; index < primaryKey.length; index++) {
    for (let previous = 0; previous < index; previous++) params.push(cursor[previous]);
    params.push(cursor[index]);
  }
  params.push(limit);
  return { sql: `SELECT * FROM ${quotedTable} WHERE ${clauses.join(" OR ")} ORDER BY ${ordered} LIMIT ?`, params };
}

export function createD1BatchQuerySource({ accountId, databaseId, token, fetcher = fetch, timeoutMs = 20_000 }) {
  if (!/^[a-f0-9]{32}$/i.test(accountId || "") ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId || "") ||
      typeof token !== "string" || token.length < 20 || typeof fetcher !== "function" ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) fail("D1_BATCH_SOURCE_CONFIG_INVALID");
  const url = `${API}/accounts/${accountId}/d1/database/${databaseId}/query`;

  return {
    async query(sql, params = []) {
      if (typeof sql !== "string" || /;/.test(sql) ||
          !(/^\s*SELECT\b/i.test(sql) || /^\s*PRAGMA\s+table_info\s*\(/i.test(sql) || /^\s*EXPLAIN\s+QUERY\s+PLAN\s+SELECT\b/i.test(sql)) ||
          !Array.isArray(params) || params.some(value => value !== null && typeof value !== "string" &&
            !(typeof value === "number" && Number.isFinite(value))) || (sql.match(/\?/g) || []).length !== params.length) {
        fail("D1_BATCH_READ_QUERY_REQUIRED");
      }
      const body = { sql: sql.replaceAll("?", () => "json_extract(?,'$')"), params: params.map(value => JSON.stringify(value)) };
      const started = Date.now();
      let response;
      try {
        response = await fetcher(url, { method: "POST", headers: {
          Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json",
        }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      } catch { fail("D1_BATCH_TRANSPORT_UNKNOWN"); }
      let text;
      try { text = await response.text(); } catch { fail("D1_BATCH_RESPONSE_UNKNOWN"); }
      const responseBytes = Buffer.byteLength(text, "utf8");
      if (!response.ok) fail(`D1_BATCH_HTTP_${response.status}`);
      let envelope;
      try { envelope = JSON.parse(text); } catch { fail("D1_BATCH_RESPONSE_INVALID"); }
      const result = envelope?.result;
      const item = Array.isArray(result) && result.length === 1 ? result[0] : null;
      const meta = item?.meta;
      if (envelope?.success !== true || item?.success !== true || !Array.isArray(item.results) ||
          !cleanMetric(meta?.rows_read) || !cleanMetric(meta?.rows_written)) fail("D1_BATCH_METERING_UNAVAILABLE");
      return { results: item.results, meta, responseBytes, latencyMs: Date.now() - started };
    },
  };
}

function validateSchemas(schemas) {
  if (!Array.isArray(schemas) || !schemas.length || schemas.length > 128) fail("D1_BATCH_SCHEMA_INVALID");
  const names = new Set();
  const normalized = schemas.map(schema => {
    const name = schema?.name;
    if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !ALLOWED_TABLES.has(name) || names.has(name) || INTERNAL_TABLES.has(name) ||
        !Array.isArray(schema.columns) || !schema.columns.length) fail("D1_BATCH_SCHEMA_INVALID");
    names.add(name);
    const columns = schema.columns.map(column => {
      const type = String(column.type || "TEXT").trim().toUpperCase();
      if (typeof column.name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(column.name) ||
          !/^(?:TEXT|INTEGER|REAL|NUMERIC|BLOB|BOOLEAN|DATE|DATETIME|VARCHAR\(\d+\)|CHAR\(\d+\))$/.test(type) ||
          !Number.isSafeInteger(Number(column.pk || 0)) || Number(column.pk || 0) < 0) fail("D1_BATCH_SCHEMA_INVALID");
      return { name: column.name, type, notnull: Number(column.notnull) === 1, pk: Number(column.pk || 0) };
    });
    if (new Set(columns.map(column => column.name)).size !== columns.length) fail("D1_BATCH_SCHEMA_INVALID");
    const primaryKey = columns.filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk).map(column => column.name);
    const pkOrder = columns.filter(column => column.pk > 0).map(column => column.pk).sort((a, b) => a - b);
    if (!primaryKey.length || pkOrder.some((value, index) => value !== index + 1)) fail("D1_BATCH_PRIMARY_KEY_REQUIRED");
    return { name, columns, primaryKey };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return normalized;
}

export async function createSqliteD1BatchSpool({ dataPath, ledgerPath = `${dataPath}.ledger.sqlite`, repoRoot = REPO_ROOT }) {
  const data = resolve(dataPath || ""), ledger = resolve(ledgerPath || ""), root = resolve(repoRoot);
  if (!dataPath || !ledgerPath || data === ledger || inside(root, data) || inside(root, ledger)) fail("D1_BATCH_OUTPUT_MUST_BE_OUTSIDE_REPOSITORY");
  await mkdir(dirname(data), { recursive: true, mode: 0o700 });
  await mkdir(dirname(ledger), { recursive: true, mode: 0o700 });
  const exists = async path => { try { await stat(path); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } };
  const [dataExists, ledgerExists] = await Promise.all([exists(data), exists(ledger)]);
  if (dataExists !== ledgerExists) fail("D1_BATCH_SPOOL_PAIR_INCOMPLETE");
  const canonicalRoot = await realpath(root);
  for (const [path, present] of [[data, dataExists], [ledger, ledgerExists]]) {
    const parent = await realpath(dirname(path));
    if (inside(canonicalRoot, resolve(parent, basename(path))) || present && inside(canonicalRoot, await realpath(path)))
      fail("D1_BATCH_OUTPUT_MUST_BE_OUTSIDE_REPOSITORY");
  }
  if (process.platform !== "win32") await Promise.all([chmod(dirname(data), 0o700), chmod(dirname(ledger), 0o700)]);
  const db = new DatabaseSync(data);
  try {
    db.exec("PRAGMA main.journal_mode=DELETE; PRAGMA main.synchronous=FULL; PRAGMA foreign_keys=OFF; PRAGMA busy_timeout=5000;");
    db.prepare("ATTACH DATABASE ? AS ledger").run(ledger);
    db.exec("PRAGMA ledger.journal_mode=DELETE; PRAGMA ledger.synchronous=FULL;");
    if (dataExists) {
      const mainId = Number(db.prepare("PRAGMA main.application_id").get().application_id);
      const ledgerId = Number(db.prepare("PRAGMA ledger.application_id").get().application_id);
      if (mainId !== SPOOL_APPLICATION_ID || ledgerId !== SPOOL_APPLICATION_ID) fail("D1_BATCH_SPOOL_FORMAT_INVALID");
    } else {
      db.exec(`PRAGMA main.application_id=${SPOOL_APPLICATION_ID}; PRAGMA ledger.application_id=${SPOOL_APPLICATION_ID};`);
    }
    db.exec(`CREATE TABLE IF NOT EXISTS ledger.d1_batch_operation(
      operation_id TEXT PRIMARY KEY, schema_sha256 TEXT, discovery_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL, in_flight TEXT, sequence INTEGER NOT NULL DEFAULT 0,
      max_rows INTEGER NOT NULL, max_bytes INTEGER NOT NULL, max_rows_read INTEGER NOT NULL,
      source_database_id TEXT, candidate_sha TEXT,
      cumulative_rows INTEGER NOT NULL DEFAULT 0, cumulative_rows_read INTEGER NOT NULL DEFAULT 0,
      cumulative_rows_written INTEGER NOT NULL DEFAULT 0, cumulative_bytes INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ledger.d1_batch_table(
        operation_id TEXT NOT NULL, table_name TEXT NOT NULL, last_key_json TEXT,
        complete INTEGER NOT NULL DEFAULT 0, row_count INTEGER NOT NULL DEFAULT 0,
        rolling_sha256 TEXT NOT NULL DEFAULT '${EMPTY_HASH}', initial_plan_sha256 TEXT, keyset_plan_sha256 TEXT,
        PRIMARY KEY(operation_id,table_name));
      CREATE TABLE IF NOT EXISTS ledger.d1_batch_receipt(
        operation_id TEXT NOT NULL, request_id TEXT NOT NULL, kind TEXT NOT NULL, table_name TEXT,
        cursor_before_json TEXT, cursor_after_json TEXT, rows_read INTEGER NOT NULL, rows_written INTEGER NOT NULL,
        response_bytes INTEGER NOT NULL, result_rows INTEGER NOT NULL, latency_ms INTEGER NOT NULL,
        result_sha256 TEXT NOT NULL, PRIMARY KEY(operation_id,request_id));`);
    const operationColumns = new Set(db.prepare("PRAGMA ledger.table_info(d1_batch_operation)").all().map(row => String(row.name)));
    if (!operationColumns.has("source_database_id")) db.exec("ALTER TABLE ledger.d1_batch_operation ADD COLUMN source_database_id TEXT");
    if (!operationColumns.has("candidate_sha")) db.exec("ALTER TABLE ledger.d1_batch_operation ADD COLUMN candidate_sha TEXT");
    if (process.platform !== "win32") {
      await Promise.all([chmod(data, 0o600), chmod(ledger, 0o600)]);
    }
  } catch (error) { db.close(); throw error; }
  return new SqliteD1BatchSpool(db);
}

export async function openCompletedD1BatchSnapshot({ dataPath, ledgerPath = `${dataPath}.ledger.sqlite`,
  repoRoot = REPO_ROOT, operationId, sourceDatabaseId, candidateSha }) {
  const spool = await createSqliteD1BatchSpool({ dataPath, ledgerPath, repoRoot });
  try {
    const operation = spool.operation(operationId);
    if (!operation || operation.status !== "complete" || operation.in_flight) fail("D1_BATCH_SNAPSHOT_NOT_COMPLETE");
    if (!sourceDatabaseId || operation.source_database_id !== sourceDatabaseId || !candidateSha || operation.candidate_sha !== candidateSha)
      fail("D1_BATCH_SNAPSHOT_IDENTITY_MISMATCH");
    const discovery = spool.discovery(operationId), tableCount = discoverySchemas(discovery)?.length || 0;
    const source = spool.migrationSource(operationId);
    const [dataStats, ledgerStats] = await Promise.all([stat(resolve(dataPath)), stat(resolve(ledgerPath))]);
    const operationUsage = spool.usage(operationId);
    const accounting = spool.verifyReceiptAccounting(operationId);
    return {
      source,
      close: () => spool.close(),
      manifest: { operationId, sourceDatabaseId, candidateSha, schemaSha256: operation.schema_sha256,
        completedAt: operation.updated_at, tableCount,
        sourceRows: operationUsage.rows, sourceRowsRead: operationUsage.rowsRead, sourceResponseBytes: operationUsage.bytes,
        sourceRequests: operationUsage.requests, accounting, snapshotFilesBytes: dataStats.size + ledgerStats.size,
        observedMetricsComplete: operationUsage.inFlight === false && operation.status === "complete" },
    };
  } catch (error) {
    try { spool.close(); } catch {}
    throw error;
  }
}

class SqliteD1BatchSpool {
  constructor(db) {
    this.statements = new Set();
    this.closed = false;
    this.db = new Proxy(db, { get: (target, property) => {
      if (property === "prepare") return (...args) => {
        const statement = target.prepare(...args);
        this.statements.add(statement);
        return statement;
      };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
  }
  close() {
    if (this.closed) return;
    let closeError;
    for (const statement of this.statements) {
      try { statement.close(); } catch (error) { closeError ||= error; }
    }
    this.statements.clear();
    try { this.db.exec("DETACH DATABASE ledger"); } catch (error) { closeError ||= error; }
    try { this.db.close(); } catch (error) { closeError ||= error; }
    this.closed = true;
    if (closeError) throw closeError;
  }
  operation(operationId) {
    return this.db.prepare("SELECT * FROM ledger.d1_batch_operation WHERE operation_id=?").get(operationId) || null;
  }
  usage(operationId) {
    const row = this.operation(operationId);
    if (!row) fail("D1_BATCH_OPERATION_MISSING");
    return { rows: row.cumulative_rows, rowsRead: row.cumulative_rows_read, rowsWritten: row.cumulative_rows_written,
      bytes: row.cumulative_bytes, requests: row.request_count, inFlight: Boolean(row.in_flight), status: row.status };
  }
  totalUsage() {
    const row = this.db.prepare(`SELECT COALESCE(SUM(cumulative_rows),0) AS rows,
      COALESCE(SUM(cumulative_rows_read),0) AS rows_read, COALESCE(SUM(cumulative_rows_written),0) AS rows_written,
      COALESCE(SUM(cumulative_bytes),0) AS bytes, COALESCE(SUM(request_count),0) AS requests
      FROM ledger.d1_batch_operation`).get();
    return { rows: Number(row.rows), rowsRead: Number(row.rows_read), rowsWritten: Number(row.rows_written),
      bytes: Number(row.bytes), requests: Number(row.requests) };
  }
  initialize(operationId, { maxRows, maxBytes, maxRowsRead, sourceDatabaseId = null, candidateSha = null }) {
    if (!/^[A-Za-z0-9:_-]{6,100}$/.test(operationId || "") ||
        ![maxRows, maxBytes, maxRowsRead].every(value => Number.isSafeInteger(value) && value > 0) ||
        sourceDatabaseId !== null && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(sourceDatabaseId) ||
        candidateSha !== null && !/^[a-f0-9]{40}$/.test(candidateSha)) fail("D1_BATCH_LIMITS_INVALID");
    const current = this.operation(operationId);
    const timestamp = new Date().toISOString();
    if (!current) {
      const existingCaps = this.db.prepare(`SELECT DISTINCT max_rows,max_bytes,max_rows_read FROM ledger.d1_batch_operation`).all();
      if (existingCaps.some(row => row.max_rows !== maxRows || row.max_bytes !== maxBytes || row.max_rows_read !== maxRowsRead))
        fail("D1_BATCH_IMMUTABLE_LIMITS_CHANGED");
      this.db.prepare(`INSERT INTO ledger.d1_batch_operation(operation_id,status,max_rows,max_bytes,max_rows_read,
        source_database_id,candidate_sha,updated_at) VALUES(?,'extracting',?,?,?,?,?,?)`)
        .run(operationId, maxRows, maxBytes, maxRowsRead, sourceDatabaseId, candidateSha, timestamp);
    } else {
      if (current.max_rows !== maxRows || current.max_bytes !== maxBytes || current.max_rows_read !== maxRowsRead) fail("D1_BATCH_IMMUTABLE_LIMITS_CHANGED");
      if (sourceDatabaseId !== null && current.source_database_id !== sourceDatabaseId || candidateSha !== null && current.candidate_sha !== candidateSha)
        fail("D1_BATCH_SOURCE_IDENTITY_CHANGED");
      if (current.in_flight) fail("D1_BATCH_OUTCOME_UNKNOWN");
      if (!["extracting", "paused"].includes(current.status)) fail("D1_BATCH_OPERATION_NOT_RESUMABLE");
      this.db.prepare("UPDATE ledger.d1_batch_operation SET status='extracting',updated_at=? WHERE operation_id=?").run(timestamp, operationId);
    }
  }
  quarantineUnknownOutcome(operationId, { authorized = false, decision } = {}) {
    if (authorized !== true || decision !== "abandon-and-charge-remaining-budget") fail("D1_BATCH_UNKNOWN_OUTCOME_APPROVAL_REQUIRED");
    const current = this.operation(operationId), pending = current?.in_flight ? JSON.parse(current.in_flight) : null;
    if (!current || !pending || !["extracting", "paused"].includes(current.status)) fail("D1_BATCH_UNKNOWN_OUTCOME_NOT_FOUND");
    const usage = this.totalUsage();
    const chargedRowsRead = Math.max(0, current.max_rows_read - usage.rowsRead);
    const chargedBytes = Math.max(0, current.max_bytes - usage.bytes);
    const receiptHash = hash(`unknown-outcome\n${stable(pending)}\n${chargedRowsRead}\n${chargedBytes}`);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`INSERT INTO ledger.d1_batch_receipt(operation_id,request_id,kind,table_name,cursor_before_json,cursor_after_json,
        rows_read,rows_written,response_bytes,result_rows,latency_ms,result_sha256) VALUES(?,?,'unknown-outcome-quarantine',?,NULL,NULL,?,0,?,0,0,?)`)
        .run(operationId, pending.requestId, pending.table, chargedRowsRead, chargedBytes, receiptHash);
      this.db.prepare(`UPDATE ledger.d1_batch_operation SET cumulative_rows_read=cumulative_rows_read+?,
        cumulative_bytes=cumulative_bytes+?,request_count=request_count+1,in_flight=NULL,status='unknown_outcome_quarantined',updated_at=?
        WHERE operation_id=?`).run(chargedRowsRead, chargedBytes, new Date().toISOString(), operationId);
      this.db.exec("COMMIT");
    } catch (error) { try { this.db.exec("ROLLBACK"); } catch {} throw error; }
    return { status: "unknown_outcome_quarantined", observedMetrics: false, chargedRowsRead, chargedBytes,
      operationId, requestId: pending.requestId };
  }
  discovery(operationId) {
    const raw = this.operation(operationId)?.discovery_json;
    try { return JSON.parse(raw || "{}"); } catch { fail("D1_BATCH_DISCOVERY_STATE_INVALID"); }
  }
  beginRequest(operationId, { kind, table = null, cursor = null, readReserve, bytesReserve }) {
    const row = this.operation(operationId);
    if (!row || row.status !== "extracting" || row.in_flight) fail("D1_BATCH_OPERATION_STATE_INVALID");
    const requestId = `${operationId}:${row.sequence + 1}`;
    const inFlight = JSON.stringify({ requestId, kind, table, cursor, readReserve, bytesReserve, startedAt: new Date().toISOString() });
    this.db.prepare("UPDATE ledger.d1_batch_operation SET sequence=sequence+1,in_flight=?,updated_at=? WHERE operation_id=?")
      .run(inFlight, new Date().toISOString(), operationId);
    return requestId;
  }
  commitAux(operationId, requestId, { kind, table = null, rows = [], meta, responseBytes, latencyMs }, discoveryUpdate) {
    this.#commit(operationId, requestId, { kind, table, rows, meta, responseBytes, latencyMs, cursorBefore: null, cursorAfter: null }, () => {
      if (discoveryUpdate) {
        const current = this.discovery(operationId);
        this.db.prepare("UPDATE ledger.d1_batch_operation SET discovery_json=? WHERE operation_id=?")
          .run(JSON.stringify({ ...current, ...discoveryUpdate }), operationId);
      }
    });
  }
  commitPage(operationId, requestId, { schema, cursorBefore, rows, limit, meta, responseBytes, latencyMs }) {
    if (!Array.isArray(rows) || rows.length > limit) fail("D1_BATCH_PAGE_OVERFLOW");
    const key = rows.length ? schema.primaryKey.map(column => rows.at(-1)[column]) : cursorBefore;
    if (rows.some(row => !row || schema.columns.some(column => !Object.hasOwn(row, column.name)) ||
        Object.values(row).some(value => value !== null && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean"))) {
      fail("D1_BATCH_ROW_SHAPE_INVALID");
    }
    const keys = rows.map(row => schema.primaryKey.map(column => row[column]));
    if (keys.some(values => values.some(value => value === null || value === undefined)) ||
        new Set(keys.map(values => JSON.stringify(values))).size !== keys.length || cursorBefore !== null && keys[0] && JSON.stringify(keys[0]) === JSON.stringify(cursorBefore))
      fail("D1_BATCH_CURSOR_INVALID");
    const pageHash = hash(rows.map(stable).join("\n"));
    const state = this.db.prepare("SELECT row_count,rolling_sha256 FROM ledger.d1_batch_table WHERE operation_id=? AND table_name=?")
      .get(operationId, schema.name);
    if (!state) fail("D1_BATCH_TABLE_STATE_MISSING");
    let rolling = state.rolling_sha256;
    for (const row of rows) rolling = hash(`${rolling}\n${stable(row)}`);
    this.#commit(operationId, requestId, { kind: "page", table: schema.name, rows, meta, responseBytes, latencyMs,
      cursorBefore, cursorAfter: key, pageHash }, () => {
      if (rows.length) {
        const names = schema.columns.map(column => column.name);
        const insert = this.db.prepare(`INSERT INTO ${quote(schema.name)} (${names.map(quote).join(",")}) VALUES (${names.map(() => "?").join(",")})`);
        for (const row of rows) insert.run(...names.map(name => typeof row[name] === "boolean" ? Number(row[name]) : row[name]));
      }
      this.db.prepare(`UPDATE ledger.d1_batch_table SET last_key_json=?,complete=?,row_count=row_count+?,rolling_sha256=?
        WHERE operation_id=? AND table_name=?`).run(key === null ? null : JSON.stringify(key), rows.length < limit ? 1 : 0,
        rows.length, rolling, operationId, schema.name);
    });
  }
  #commit(operationId, requestId, { kind, table, rows, meta, responseBytes, latencyMs, cursorBefore, cursorAfter, pageHash }, updateData = () => {}) {
    if (!cleanMetric(meta?.rows_read) || !cleanMetric(meta?.rows_written) || !cleanMetric(responseBytes) || !cleanMetric(latencyMs) ||
        !Array.isArray(rows)) fail("D1_BATCH_METERING_UNAVAILABLE");
    const row = this.operation(operationId), pending = row?.in_flight ? JSON.parse(row.in_flight) : null;
    if (!pending || pending.requestId !== requestId) fail("D1_BATCH_REQUEST_STATE_INVALID");
    const rowHash = pageHash || hash(rows.map(stable).join("\n"));
    this.db.exec("BEGIN IMMEDIATE");
    try {
      updateData();
      this.db.prepare(`INSERT INTO ledger.d1_batch_receipt(operation_id,request_id,kind,table_name,cursor_before_json,cursor_after_json,
        rows_read,rows_written,response_bytes,result_rows,latency_ms,result_sha256) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(operationId, requestId, kind, table, cursorBefore === null ? null : JSON.stringify(cursorBefore),
          cursorAfter === null ? null : JSON.stringify(cursorAfter), meta.rows_read, meta.rows_written, responseBytes,
          rows.length, latencyMs, rowHash);
      const status = meta.rows_written === 0 && meta.changed_db !== true ? "extracting" : "metering_violation";
      this.db.prepare(`UPDATE ledger.d1_batch_operation SET cumulative_rows=cumulative_rows+?,cumulative_rows_read=cumulative_rows_read+?,
        cumulative_rows_written=cumulative_rows_written+?,cumulative_bytes=cumulative_bytes+?,request_count=request_count+1,
        in_flight=NULL,status=?,updated_at=? WHERE operation_id=?`)
        .run(kind === "page" ? rows.length : 0, meta.rows_read, meta.rows_written, responseBytes, status, new Date().toISOString(), operationId);
      this.db.exec("COMMIT");
    } catch (error) { try { this.db.exec("ROLLBACK"); } catch {} throw error; }
    if (meta.rows_written !== 0 || meta.changed_db === true) fail("D1_BATCH_SOURCE_WRITE_DETECTED");
  }
  setSchemas(operationId, schemas) {
    const normalized = validateSchemas(schemas), digest = hash(JSON.stringify(normalized));
    const current = this.operation(operationId);
    if (!current || current.in_flight) fail("D1_BATCH_OPERATION_STATE_INVALID");
    if (current.schema_sha256 && current.schema_sha256 !== digest) fail("D1_BATCH_SCHEMA_CHANGED");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const schema of normalized) {
        const columns = schema.columns.map(column => `${quote(column.name)} ${column.type}${column.notnull ? " NOT NULL" : ""}`);
        columns.push(`PRIMARY KEY (${schema.primaryKey.map(quote).join(",")})`);
        this.db.exec(`CREATE TABLE IF NOT EXISTS ${quote(schema.name)} (${columns.join(",")})`);
        this.db.prepare("INSERT OR IGNORE INTO ledger.d1_batch_table(operation_id,table_name) VALUES(?,?)").run(operationId, schema.name);
      }
      this.db.prepare("UPDATE ledger.d1_batch_operation SET schema_sha256=?,updated_at=? WHERE operation_id=?")
        .run(digest, new Date().toISOString(), operationId);
      this.db.exec("COMMIT");
    } catch (error) { try { this.db.exec("ROLLBACK"); } catch {} throw error; }
    return normalized;
  }
  tableStates(operationId) {
    return this.db.prepare("SELECT table_name,last_key_json,complete,row_count,rolling_sha256,initial_plan_sha256,keyset_plan_sha256 FROM ledger.d1_batch_table WHERE operation_id=? ORDER BY table_name")
      .all(operationId).map(row => ({ name: row.table_name, cursor: row.last_key_json ? JSON.parse(row.last_key_json) : null,
        complete: Number(row.complete) === 1, rows: Number(row.row_count), sha256: row.rolling_sha256,
        initialPlanVerified: Boolean(row.initial_plan_sha256), keysetPlanVerified: Boolean(row.keyset_plan_sha256) }));
  }
  recordPlan(operationId, table, kind, details) {
    if (!["initial", "keyset"].includes(kind) || !Array.isArray(details) || !details.length || details.some(value => typeof value !== "string"))
      fail("D1_BATCH_QUERY_PLAN_INVALID");
    if (details.some(detail => /USE TEMP B-TREE/i.test(detail)) || kind === "keyset" && !details.some(detail => /\bSEARCH\b|MULTI-INDEX OR/i.test(detail)))
      fail("D1_BATCH_QUERY_PLAN_UNBOUNDED");
    const column = kind === "initial" ? "initial_plan_sha256" : "keyset_plan_sha256";
    const result = this.db.prepare(`UPDATE ledger.d1_batch_table SET ${column}=? WHERE operation_id=? AND table_name=?`)
      .run(hash(details.join("\n")), operationId, table);
    if (result.changes !== 1) fail("D1_BATCH_TABLE_STATE_MISSING");
  }
  setStatus(operationId, status) {
    if (!["paused", "cumulative_budget_exhausted"].includes(status)) fail("D1_BATCH_STATUS_INVALID");
    this.db.prepare("UPDATE ledger.d1_batch_operation SET status=?,updated_at=? WHERE operation_id=? AND in_flight IS NULL")
      .run(status, new Date().toISOString(), operationId);
  }
  receipts(operationId) {
    return this.db.prepare("SELECT request_id,kind,table_name,rows_read,rows_written,response_bytes,result_rows,latency_ms,result_sha256 FROM ledger.d1_batch_receipt WHERE operation_id=? ORDER BY request_id")
      .all(operationId);
  }
  verifyReceiptAccounting(operationId) {
    const operation = this.operation(operationId);
    if (!operation) fail("D1_BATCH_OPERATION_MISSING");
    const totals = this.db.prepare(`SELECT COUNT(*) AS requests,
      COALESCE(SUM(rows_read),0) AS rows_read, COALESCE(SUM(rows_written),0) AS rows_written,
      COALESCE(SUM(response_bytes),0) AS bytes,
      COALESCE(SUM(CASE WHEN kind='page' THEN result_rows ELSE 0 END),0) AS rows
      FROM ledger.d1_batch_receipt WHERE operation_id=?`).get(operationId);
    const observed = Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, Number(value)]));
    const recorded = { requests: Number(operation.request_count), rowsRead: Number(operation.cumulative_rows_read),
      rowsWritten: Number(operation.cumulative_rows_written), bytes: Number(operation.cumulative_bytes), rows: Number(operation.cumulative_rows) };
    if (Object.values(observed).some(value => !Number.isSafeInteger(value)) ||
        !Number.isSafeInteger(recorded.requests) || !Number.isSafeInteger(recorded.rowsRead) ||
        !Number.isSafeInteger(recorded.rowsWritten) || !Number.isSafeInteger(recorded.bytes) || !Number.isSafeInteger(recorded.rows) ||
        observed.requests !== recorded.requests || observed.rows_read !== recorded.rowsRead ||
        observed.rows_written !== recorded.rowsWritten || observed.bytes !== recorded.bytes || observed.rows !== recorded.rows) {
      fail("D1_BATCH_RECEIPT_ACCOUNTING_MISMATCH");
    }
    return { verified: true, ...recorded };
  }
  reconcile(operationId, schemas) {
    const states = this.tableStates(operationId);
    if (!states.length || states.some(state => !state.complete)) fail("D1_BATCH_RECONCILIATION_INCOMPLETE");
    const verified = [];
    for (const schema of schemas) {
      const state = states.find(item => item.name === schema.name);
      const count = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM ${quote(schema.name)}`).get().count);
      let rolling = EMPTY_HASH;
      const rows = this.db.prepare(`SELECT * FROM ${quote(schema.name)} ORDER BY ${schema.primaryKey.map(quote).join(",")}`).iterate();
      try { for (const row of rows) rolling = hash(`${rolling}\n${stable(row)}`); }
      finally { rows.return(); }
      if (!state || count !== state.rows || rolling !== state.sha256) fail("D1_BATCH_RECONCILIATION_MISMATCH");
      verified.push({ table: schema.name, rows: count, sha256: rolling });
    }
    const integrity = this.db.prepare("PRAGMA integrity_check").all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") fail("D1_BATCH_LOCAL_INTEGRITY_FAILED");
    const accounting = this.verifyReceiptAccounting(operationId);
    this.db.prepare("UPDATE ledger.d1_batch_operation SET status='complete',updated_at=? WHERE operation_id=? AND in_flight IS NULL")
      .run(new Date().toISOString(), operationId);
    return { ok: true, tables: verified, rows: verified.reduce((sum, item) => sum + item.rows, 0), integrity: "ok", accounting };
  }
  migrationSource(operationId) {
    const operation = this.operation(operationId);
    if (!operation || operation.status !== "complete" || operation.in_flight) fail("D1_BATCH_SNAPSHOT_NOT_COMPLETE");
    const discovered = discoverySchemas(this.discovery(operationId));
    if (!discovered?.length) fail("D1_BATCH_SCHEMA_INCOMPLETE");
    const schemas = validateSchemas(discovered);
    const reconciliation = this.reconcile(operationId, schemas);
    if (!reconciliation.ok) fail("D1_BATCH_RECONCILIATION_MISMATCH");
    return {
      prepare: (...args) => this.db.prepare(...args),
      exec: (...args) => this.db.exec(...args),
      close: () => this.close(),
    };
  }
}

function schemaFromRows(name, rows) {
  if (!Array.isArray(rows)) fail("D1_BATCH_SCHEMA_INVALID");
  return { name, columns: rows.map(row => ({ name: row.name, type: row.type || "TEXT", notnull: Number(row.notnull) === 1, pk: Number(row.pk || 0) })) };
}

function discoverySchemas(discovery) {
  if (!Array.isArray(discovery.tables) || !discovery.schemas || typeof discovery.schemas !== "object") return null;
  if (discovery.tables.some(name => !ALLOWED_TABLES.has(name) && !INTERNAL_TABLES.has(name))) fail("D1_BATCH_UNKNOWN_SOURCE_TABLE");
  return discovery.tables.filter(name => !INTERNAL_TABLES.has(name)).map(name => discovery.schemas[name]).filter(Boolean);
}

export async function runD1BatchExtraction({ source, spool, operationId, maxRows, maxBytes, maxRowsRead,
  maxRowsThisRun, maxBytesThisRun, maxRowsReadThisRun, pageRows = 100, maxRequests = 10_000,
  readReservePerQuery, responseReserveBytes, authorizeBatch, assertWritersFrozen, afterPage,
  sourceDatabaseId = null, candidateSha = null }) {
  if (!source || typeof source.query !== "function" || !spool || typeof authorizeBatch !== "function" || typeof assertWritersFrozen !== "function" ||
      ![maxRows, maxBytes, maxRowsRead, maxRowsThisRun, maxBytesThisRun, maxRowsReadThisRun, readReservePerQuery, responseReserveBytes, maxRequests]
        .every(value => Number.isSafeInteger(value) && value > 0) || !Number.isSafeInteger(pageRows) || pageRows < 1 || pageRows > 100) fail("D1_BATCH_CONFIG_INVALID");
  const previous = spool.operation(operationId);
  const resuming = Boolean(previous && previous.request_count > 0);
  spool.initialize(operationId, { maxRows, maxBytes, maxRowsRead, sourceDatabaseId, candidateSha });
  const run = { rows: 0, bytes: 0, rowsRead: 0, rowsWritten: 0, requests: 0, pages: 0 };
  const pause = code => {
    spool.setStatus(operationId, code.includes("CUMULATIVE") || code.includes("OVERFLOW") ? "cumulative_budget_exhausted" : "paused");
    return { status: code.includes("CUMULATIVE") || code.includes("OVERFLOW") ? "cumulative_budget_exhausted" : "paused", reason: code, run, usage: spool.usage(operationId) };
  };
  async function query({ kind, table = null, cursor = null, sql, params = [], limit = 0, schema = null }) {
    const usage = spool.usage(operationId), cumulative = spool.totalUsage();
    if (run.requests >= maxRequests) return { stopped: pause("D1_BATCH_RUN_REQUEST_LIMIT") };
    if (cumulative.rowsRead + readReservePerQuery > maxRowsRead || cumulative.bytes + responseReserveBytes > maxBytes) {
      return { stopped: pause("D1_BATCH_CUMULATIVE_BUDGET_EXHAUSTED") };
    }
    if (run.rowsRead + readReservePerQuery > maxRowsReadThisRun || run.bytes + responseReserveBytes > maxBytesThisRun)
      return { stopped: pause("D1_BATCH_RUN_RESOURCE_LIMIT") };
    try {
      await assertWritersFrozen({ operationId, phase: kind, table });
      await authorizeBatch({ operationId, kind, table, rowsRead: usage.rowsRead, rows: usage.rows, bytes: usage.bytes,
        readReserve: readReservePerQuery, responseBytesReserve: responseReserveBytes, maxRowsRead, maxBytes });
    } catch (error) {
      const code = /^[A-Z0-9_:-]{1,100}$/.test(error?.message || "") ? error.message : "D1_BATCH_PROVIDER_BUDGET_DENIED";
      return { stopped: pause(code) };
    }
    const requestId = spool.beginRequest(operationId, { kind, table, cursor, readReserve: readReservePerQuery, bytesReserve: responseReserveBytes });
    const result = await source.query(sql, params);
    const metrics = result?.meta;
    if (!Array.isArray(result?.results) || !cleanMetric(metrics?.rows_read) || !cleanMetric(metrics?.rows_written) ||
        !cleanMetric(result.responseBytes) || !cleanMetric(result.latencyMs)) fail("D1_BATCH_METERING_UNAVAILABLE");
    if (kind === "page") spool.commitPage(operationId, requestId, { schema, cursorBefore: cursor, rows: result.results, limit,
      meta: metrics, responseBytes: result.responseBytes, latencyMs: result.latencyMs });
    else spool.commitAux(operationId, requestId, { kind, table, rows: result.results, meta: metrics,
      responseBytes: result.responseBytes, latencyMs: result.latencyMs }, result.discoveryUpdate);
    run.requests++;
    run.rowsRead += metrics.rows_read;
    run.rowsWritten += metrics.rows_written;
    run.bytes += result.responseBytes;
    if (kind === "page") { run.rows += result.results.length; run.pages++; }
    if (spool.usage(operationId).status === "metering_violation") fail("D1_BATCH_SOURCE_WRITE_DETECTED");
    const afterUsage = spool.totalUsage();
    if (afterUsage.rowsRead > maxRowsRead || afterUsage.bytes > maxBytes || afterUsage.rows > maxRows) {
      return { stopped: pause("D1_BATCH_CUMULATIVE_BUDGET_OVERFLOW") };
    }
    if (metrics.rows_read > readReservePerQuery || result.responseBytes > responseReserveBytes)
      return { stopped: pause("D1_BATCH_RESERVE_OVERRUN") };
    if (run.rowsRead > maxRowsReadThisRun || run.bytes > maxBytesThisRun || run.rows > maxRowsThisRun) {
      return { stopped: pause("D1_BATCH_RUN_BUDGET_OVERFLOW") };
    }
    return { result };
  }

  let discovery = spool.discovery(operationId);
  if (!Array.isArray(discovery.tables)) {
    const tableQuery = await query({ kind: "schema-list", sql: "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name" });
    if (tableQuery.stopped) return tableQuery.stopped;
    const tables = tableQuery.result.results.map(row => row.name).filter(name => typeof name === "string" && !INTERNAL_TABLES.has(name));
    if (!tables.length || tables.some(name => !ALLOWED_TABLES.has(name))) fail("D1_BATCH_UNKNOWN_SOURCE_TABLE");
    const current = spool.discovery(operationId);
    // Persist discovery in a separate, metered local transaction.
    spool.storeDiscovery(operationId, { ...current, tables: tables.sort(), schemas: current.schemas || {} });
    discovery = spool.discovery(operationId);
  }
  if (resuming) {
    const tableQuery = await query({ kind: "schema-list-verify", sql: "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name" });
    if (tableQuery.stopped) return tableQuery.stopped;
    const liveTables = tableQuery.result.results.map(row => row.name).filter(name => typeof name === "string" && !INTERNAL_TABLES.has(name)).sort();
    if (liveTables.some(name => !ALLOWED_TABLES.has(name)) || JSON.stringify(liveTables) !== JSON.stringify([...discovery.tables].sort()))
      fail("D1_BATCH_SCHEMA_CHANGED");
  }
  discovery.schemas ||= {};
  for (const table of discovery.tables) {
    if (INTERNAL_TABLES.has(table) || discovery.schemas[table]) continue;
    const schemaQuery = await query({ kind: "schema-table", table, sql: `PRAGMA table_info(${quote(table)})` });
    if (schemaQuery.stopped) return schemaQuery.stopped;
    const schema = schemaFromRows(table, schemaQuery.result.results);
    const current = spool.discovery(operationId);
    spool.storeDiscovery(operationId, { ...current, schemas: { ...current.schemas, [table]: schema } });
    discovery = spool.discovery(operationId);
  }
  const schemas = discoverySchemas(discovery);
  if (!schemas || schemas.length !== discovery.tables.filter(name => !INTERNAL_TABLES.has(name)).length) fail("D1_BATCH_SCHEMA_INCOMPLETE");
  if (resuming) {
    for (const expected of schemas) {
      const verify = await query({ kind: "schema-verify", table: expected.name, sql: `PRAGMA table_info(${quote(expected.name)})` });
      if (verify.stopped) return verify.stopped;
      const actual = validateSchemas([schemaFromRows(expected.name, verify.result.results)])[0];
      const priorSchema = validateSchemas([expected])[0];
      if (JSON.stringify(actual) !== JSON.stringify(priorSchema)) fail("D1_BATCH_SCHEMA_CHANGED");
    }
  }
  const normalized = spool.setSchemas(operationId, schemas);
  for (const schema of normalized) {
    let state = spool.tableStates(operationId).find(table => table.name === schema.name);
    while (!state.complete) {
      const usage = spool.totalUsage();
      const remaining = Math.min(maxRows - usage.rows, maxRowsThisRun - run.rows, pageRows);
      if (remaining <= 0) return pause(maxRows - usage.rows <= 0 ? "D1_BATCH_CUMULATIVE_ROW_BUDGET_EXHAUSTED" : "D1_BATCH_RUN_ROW_LIMIT");
      const querySpec = buildD1BatchPageQuery({ table: schema.name, columns: schema.columns.map(column => column.name),
        primaryKey: schema.primaryKey, cursor: state.cursor, limit: remaining });
      const planKind = state.cursor === null ? "initial" : "keyset";
      if (resuming || planKind === "initial" && !state.initialPlanVerified || planKind === "keyset" && !state.keysetPlanVerified) {
        const plan = await query({ kind: "plan", table: schema.name, cursor: state.cursor,
          sql: `EXPLAIN QUERY PLAN ${querySpec.sql}`, params: querySpec.params, schema });
        if (plan.stopped) return plan.stopped;
        const details = plan.result.results.map(row => String(row.detail || "")).filter(Boolean);
        spool.recordPlan(operationId, schema.name, planKind, details);
        state = spool.tableStates(operationId).find(table => table.name === schema.name);
      }
      const result = await query({ kind: "page", table: schema.name, cursor: state.cursor, sql: querySpec.sql,
        params: querySpec.params, limit: remaining, schema });
      if (result.stopped) return result.stopped;
      state = spool.tableStates(operationId).find(table => table.name === schema.name);
      await afterPage?.({ operationId, table: schema.name, rows: result.result.results.length, cursor: state.cursor,
        run: { ...run }, usage: spool.usage(operationId) });
    }
  }
  await assertWritersFrozen({ operationId, phase: "reconcile", table: null });
  const reconciliation = spool.reconcile(operationId, normalized);
  return { status: "complete", operationId, run, usage: spool.usage(operationId), reconciliation, receipts: spool.receipts(operationId) };
}

// Called only after a metered schema-list query committed; this checkpoint contains schema names, not row data.
SqliteD1BatchSpool.prototype.storeDiscovery = function(operationId, discovery) {
  if (!discovery || typeof discovery !== "object" || Array.isArray(discovery)) fail("D1_BATCH_DISCOVERY_STATE_INVALID");
  this.db.prepare("UPDATE ledger.d1_batch_operation SET discovery_json=?,updated_at=? WHERE operation_id=? AND in_flight IS NULL")
    .run(JSON.stringify(discovery), new Date().toISOString(), operationId);
};
