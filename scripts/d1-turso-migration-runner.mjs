import { randomUUID } from "node:crypto";
import { fingerprintD1Export, importD1ExportPage, measureD1ExportPlan, prepareD1ExportMigration, reconcileD1Export, reconcileTursoWritesToD1, rollbackD1ExportImport } from "./d1-export-migration.mjs";
import { migrationStage } from "./migration-safe-error.mjs";

const fail = code => { throw new Error(code); };
const RECONCILE_CURSOR = "__D1_MIGRATION_RECONCILE__";
const rowsOf = result => result?.rows || result?.results || [];
async function execute(db, sql, args = []) {
  if (typeof db.execute === "function") return db.execute({ sql, args });
  return db.prepare(sql).bind(...args).run();
}
async function batch(db, statements) {
  if (typeof db.batch === "function") return db.batch(statements, "write");
  for (const statement of statements) await execute(db, statement.sql, statement.args);
}
async function query(db, sql, args = []) {
  if (typeof db.execute === "function") return rowsOf(await db.execute({ sql, args }));
  return rowsOf(await db.prepare(sql).bind(...args).all());
}

export async function readD1MigrationState(db, operationId, { maxReceipts = 1_000_000 } = {}) {
  const run = (await query(db, "SELECT * FROM d1_migration_runs WHERE operation_id=?", [operationId]))[0] || null;
  if (!Number.isSafeInteger(maxReceipts) || maxReceipts < 1) fail("D1_MIGRATION_RECEIPT_LIMIT_INVALID");
  const receipts = await query(db, `SELECT owner,table_name,row_key,row_sha256,inserted FROM d1_migration_receipts
    WHERE operation_id=? ORDER BY owner,table_name,row_key LIMIT ?`, [operationId, maxReceipts + 1]);
  if (receipts.length > maxReceipts) fail("D1_MIGRATION_RECEIPT_LIMIT_EXCEEDED");
  return { run, receipts: receipts.map(row => ({ owner: row.owner, table: row.table_name, key: JSON.parse(row.row_key), sha256: row.row_sha256, inserted: Number(row.inserted) === 1 })) };
}

async function claim(db, { operationId, sourceSha256, owner, leaseMs, now }) {
  const timestamp = new Date(now).toISOString();
  const leaseUntil = new Date(now + leaseMs).toISOString();
  const otherRuns = await query(db, "SELECT operation_id FROM d1_migration_runs WHERE status='importing' AND operation_id<>? LIMIT 1", [operationId]);
  if (otherRuns.length) fail("D1_MIGRATION_OTHER_OPERATION_ACTIVE");
  let state = (await query(db, "SELECT * FROM d1_migration_runs WHERE operation_id=?", [operationId]))[0];
  if (!state) {
    try {
      await execute(db, `INSERT INTO d1_migration_runs(operation_id,source_sha256,status,cursor,cumulative_rows,cumulative_bytes,lease_owner,lease_until,created_at,updated_at)
        VALUES(?,?,'importing',NULL,0,0,NULL,NULL,?,?)`, [operationId, sourceSha256, timestamp, timestamp]);
    } catch (error) {
      state = (await query(db, "SELECT * FROM d1_migration_runs WHERE operation_id=?", [operationId]))[0];
      if (!state) throw new Error("D1_MIGRATION_STATE_CREATE_FAILED", { cause: error });
    }
  }
  state ||= (await query(db, "SELECT * FROM d1_migration_runs WHERE operation_id=?", [operationId]))[0];
  if (!state || state.source_sha256 !== sourceSha256) fail("D1_MIGRATION_SOURCE_CHANGED");
  if (state.status !== "importing") fail("D1_MIGRATION_NOT_RESUMABLE");
  await execute(db, `UPDATE d1_migration_runs SET lease_owner=?,lease_until=?,updated_at=?
    WHERE operation_id=? AND status='importing' AND (lease_until IS NULL OR lease_until<=? OR lease_owner=?)`,
  [owner, leaseUntil, timestamp, operationId, timestamp, owner]);
  state = (await query(db, "SELECT * FROM d1_migration_runs WHERE operation_id=?", [operationId]))[0];
  if (state?.lease_owner !== owner) fail("D1_MIGRATION_LEASE_BUSY");
  return state;
}

async function saveReceipts(db, operationId, receiptRows, now) {
  const timestamp = new Date(now).toISOString();
  const unique = new Map(receiptRows.map(row => [`${row.owner}:${row.table}:${JSON.stringify(row.key)}`, row]));
  const rows = [...unique.values()];
  if (!rows.length) return;
  await batch(db, rows.map(row => ({ sql: `INSERT OR IGNORE INTO d1_migration_receipts(operation_id,owner,table_name,row_key,row_sha256,inserted,created_at)
    VALUES(?,?,?,?,?,?,?)`, args: [operationId, row.owner, row.table, JSON.stringify(row.key), row.sha256, row.inserted === false ? 0 : 1, timestamp] })));
  for (let offset = 0; offset < rows.length; offset += 100) {
    const group = rows.slice(offset, offset + 100);
    const groups = new Map();
    for (const row of group) {
      const key = `${row.owner}:${row.table}`;
      const list = groups.get(key) || { owner: row.owner, table: row.table, rows: [] };
      list.rows.push(row); groups.set(key, list);
    }
    for (const groupRows of groups.values()) {
      const keys = groupRows.rows.map(row => JSON.stringify(row.key));
      const found = await query(db, `SELECT row_key,row_sha256,inserted FROM d1_migration_receipts
        WHERE operation_id=? AND owner=? AND table_name=? AND row_key IN (${keys.map(() => "?").join(",")})`,
      [operationId, groupRows.owner, groupRows.table, ...keys]);
      const hashes = new Map(found.map(row => [row.row_key, { sha256: row.row_sha256, inserted: Number(row.inserted) === 1 }]));
      if (groupRows.rows.some(row => {
        const prior = hashes.get(JSON.stringify(row.key));
        return !prior || prior.sha256 !== row.sha256 || prior.inserted === false && row.inserted === true;
      })) fail("D1_MIGRATION_RECEIPT_CONFLICT");
    }
  }
}

async function checkpoint(db, { operationId, owner, cursor, cumulativeRows, cumulativeBytes, now, leaseMs }) {
  const timestamp = new Date(now).toISOString();
  await execute(db, `UPDATE d1_migration_runs SET cursor=?,cumulative_rows=?,cumulative_bytes=?,lease_until=?,updated_at=?
    WHERE operation_id=? AND status='importing' AND lease_owner=?`,
  [cursor, cumulativeRows, cumulativeBytes, new Date(now + leaseMs).toISOString(), timestamp, operationId, owner]);
  const state = (await query(db, "SELECT lease_owner FROM d1_migration_runs WHERE operation_id=?", [operationId]))[0];
  if (state?.lease_owner !== owner) fail("D1_MIGRATION_LEASE_LOST");
}

async function release(db, operationId, owner) {
  await execute(db, "UPDATE d1_migration_runs SET lease_owner=NULL,lease_until=NULL WHERE operation_id=? AND lease_owner=?", [operationId, owner]);
}

export async function runD1TursoMigration({ source, targets, ledger, operationId, owner,
  authorized = false, authorizeBatch, rowLimit = 100, byteLimit = 10 * 1024 * 1024,
  maxCumulativeRows, maxCumulativeBytes, leaseMs = 60_000, now = () => Date.now(), afterPage, beforeReconcile }) {
  if (authorized !== true) fail("D1_MIGRATION_APPROVAL_REQUIRED");
  if (typeof authorizeBatch !== "function") fail("D1_MIGRATION_PAIRED_BUDGET_GUARD_REQUIRED");
  if (!/^[A-Za-z0-9:_-]{6,100}$/.test(operationId || "") || !/^[A-Za-z0-9._:-]{1,100}$/.test(owner || "")) fail("D1_MIGRATION_IDENTITY_INVALID");
  if (!Number.isSafeInteger(rowLimit) || rowLimit < 1 || rowLimit > 100 || !Number.isSafeInteger(byteLimit) || byteLimit < 1 || byteLimit > 10 * 1024 * 1024 ||
    !Number.isSafeInteger(maxCumulativeRows) || maxCumulativeRows < 1 || !Number.isSafeInteger(maxCumulativeBytes) || maxCumulativeBytes < 1) fail("D1_MIGRATION_LIMITS_INVALID");

  const sourceSha256 = await migrationStage("source_fingerprint", () => fingerprintD1Export(source));
  const preparedPlan = await migrationStage("target_plan", () => prepareD1ExportMigration(source, targets));
  const measuredPlan = await migrationStage("target_measure", () => measureD1ExportPlan(source, targets, preparedPlan));
  if (measuredPlan.rows > maxCumulativeRows || measuredPlan.bytes > maxCumulativeBytes) fail("D1_MIGRATION_CUMULATIVE_BUDGET_EXHAUSTED");
  const state = await migrationStage("ledger_claim", () => claim(ledger, { operationId, sourceSha256, owner, leaseMs, now: now() }));
  let cursor = state.cursor || null;
  let cumulativeRows = Number(state.cumulative_rows), cumulativeBytes = Number(state.cumulative_bytes);
  if (![cumulativeRows, cumulativeBytes].every(Number.isSafeInteger) || cumulativeRows > maxCumulativeRows || cumulativeBytes > maxCumulativeBytes) fail("D1_MIGRATION_STATE_INVALID");
  try {
    let pages = 0;
    while (cursor !== RECONCILE_CURSOR) {
      const stamp = now();
      await authorizeBatch({ operationId, sourceSha256, nextRowsMax: Math.min(rowLimit, maxCumulativeRows - cumulativeRows),
        nextBytesMax: Math.min(byteLimit, maxCumulativeBytes - cumulativeBytes), cumulativeRows, cumulativeBytes });
      const page = await migrationStage("import_page", () => importD1ExportPage(source, targets, { cursor, rowLimit, byteLimit, cumulativeRows, cumulativeBytes,
        maxCumulativeRows, maxCumulativeBytes, preparedPlan, beforeWrite: rows => saveReceipts(ledger, operationId, rows, stamp) }));
      cursor = page.complete ? RECONCILE_CURSOR : page.cursor;
      cumulativeRows = page.cumulativeRows;
      cumulativeBytes = page.cumulativeBytes;
      await migrationStage("ledger_checkpoint", () => checkpoint(ledger, { operationId, owner, cursor, cumulativeRows, cumulativeBytes, now: now(), leaseMs }));
      pages++;
      await afterPage?.({ page: pages, importedRows: page.importedRows, cumulativeRows, cumulativeBytes, complete: page.complete });
      if (page.complete) break;
      if (cumulativeRows >= maxCumulativeRows || cumulativeBytes >= maxCumulativeBytes) fail("D1_MIGRATION_CUMULATIVE_BUDGET_EXHAUSTED");
    }
    await beforeReconcile?.({ operationId, sourceSha256, cumulativeRows, cumulativeBytes });
    const reconciliation = await migrationStage("reconciliation", () => reconcileD1Export(source, targets));
    if (!reconciliation.ok) fail("D1_MIGRATION_RECONCILIATION_FAILED");
    for (const target of [targets.public, targets.private]) {
      if ((await query(target, "PRAGMA foreign_key_check")).length) fail("D1_MIGRATION_TARGET_FOREIGN_KEYS_INVALID");
    }
    const timestamp = new Date(now()).toISOString();
    await execute(ledger, `UPDATE d1_migration_runs SET status='reconciled',cursor=NULL,lease_owner=NULL,lease_until=NULL,updated_at=?
      WHERE operation_id=? AND status='importing' AND lease_owner=?`, [timestamp, operationId, owner]);
    const final = (await query(ledger, "SELECT status,source_sha256,cumulative_rows,cumulative_bytes FROM d1_migration_runs WHERE operation_id=?", [operationId]))[0];
    if (final?.status !== "reconciled") fail("D1_MIGRATION_FINALIZE_FAILED");
    return { status: "reconciled", sourceSha256, pages, rows: Number(final.cumulative_rows), bytes: Number(final.cumulative_bytes),
      plannedRows: measuredPlan.rows, plannedBytes: measuredPlan.bytes, reconciliation };
  } finally {
    await release(ledger, operationId, owner);
  }
}

export async function markD1TursoCutover(db, { operationId, approved = false, now = Date.now() }) {
  if (approved !== true) fail("D1_CUTOVER_APPROVAL_REQUIRED");
  const result = await execute(db, `UPDATE d1_migration_runs SET status='cutover',updated_at=?
    WHERE operation_id=? AND status='reconciled' AND lease_owner IS NULL`, [new Date(now).toISOString(), operationId]);
  if (Number(result?.rowsAffected ?? result?.rows_affected ?? 0) !== 1) fail("D1_CUTOVER_RECONCILIATION_REQUIRED");
  return { status: "cutover" };
}

export async function rollbackBeforeCutover({ source, targets, ledger, operationId, approved = false }) {
  if (approved !== true) fail("D1_MIGRATION_ROLLBACK_APPROVAL_REQUIRED");
  const state = await readD1MigrationState(ledger, operationId);
  if (!state.run || state.run.status === "cutover") fail("D1_POST_CUTOVER_RECONCILIATION_REQUIRED");
  if (state.run.lease_owner) fail("D1_MIGRATION_LEASE_BUSY");
  if (state.run.source_sha256 !== fingerprintD1Export(source)) fail("D1_MIGRATION_SOURCE_CHANGED");
  const result = await rollbackD1ExportImport(source, targets, state.receipts.filter(row => row.inserted));
  await execute(ledger, "UPDATE d1_migration_runs SET status='rolled_back',cursor=NULL,updated_at=? WHERE operation_id=?", [new Date().toISOString(), operationId]);
  return result;
}

export async function rollbackAfterCutover({ source, targets, d1Writer, ledger, operationId,
  approved = false, authorizeBudget, maxRowsScanned, maxStatements = 100, beforeReconcile,
  owner = `rollback-${randomUUID()}`, leaseMs = 60_000, leaseHeartbeatMs = Math.max(100, Math.floor(leaseMs / 3)),
  now = () => Date.now() }) {
  if (approved !== true) fail("D1_POST_CUTOVER_ROLLBACK_APPROVAL_REQUIRED");
  if (!/^[A-Za-z0-9._:-]{1,100}$/.test(owner) || !Number.isSafeInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 60 * 60_000 ||
      !Number.isSafeInteger(leaseHeartbeatMs) || leaseHeartbeatMs < 1 || leaseHeartbeatMs >= leaseMs / 2)
    fail("D1_MIGRATION_IDENTITY_INVALID");
  const beforeLease = (await query(ledger, "SELECT status FROM d1_migration_runs WHERE operation_id=?", [operationId]))[0];
  if (beforeLease?.status !== "cutover") fail("D1_POST_CUTOVER_STATE_REQUIRED");
  const claimTime = now();
  const timestamp = new Date(claimTime).toISOString();
  await execute(ledger, `UPDATE d1_migration_runs SET lease_owner=?,lease_until=?,updated_at=?
    WHERE operation_id=? AND status='cutover' AND ((lease_owner IS NULL AND lease_until IS NULL) OR lease_until<=?)`,
  [owner, new Date(claimTime + leaseMs).toISOString(), timestamp, operationId, timestamp]);
  const claimed = (await query(ledger, "SELECT status,lease_owner FROM d1_migration_runs WHERE operation_id=?", [operationId]))[0];
  if (claimed?.status !== "cutover") fail("D1_POST_CUTOVER_STATE_REQUIRED");
  if (claimed.lease_owner !== owner) fail("D1_MIGRATION_LEASE_BUSY");
  let lastRenewed = claimTime, leaseError = null, renewalInFlight = null;
  const renewLease = async (force = false) => {
    if (leaseError) throw leaseError;
    const time = now();
    if (!force && time - lastRenewed < leaseHeartbeatMs) return;
    if (renewalInFlight) return renewalInFlight;
    renewalInFlight = (async () => {
      const at = new Date(time).toISOString();
      const renewed = await execute(ledger, `UPDATE d1_migration_runs SET lease_until=?,updated_at=?
        WHERE operation_id=? AND status='cutover' AND lease_owner=? AND lease_until>?`,
      [new Date(time + leaseMs).toISOString(), at, operationId, owner, at]);
      if (Number(renewed?.rowsAffected ?? renewed?.rows_affected ?? 0) !== 1) fail("D1_MIGRATION_LEASE_LOST");
      lastRenewed = time;
    })().catch(error => { leaseError = error; throw error; }).finally(() => { renewalInFlight = null; });
    return renewalInFlight;
  };
  const heartbeat = setInterval(() => { void renewLease().catch(() => {}); }, leaseHeartbeatMs);
  heartbeat.unref?.();
  try {
    if (typeof authorizeBudget !== "function" || !Number.isSafeInteger(maxRowsScanned) || maxRowsScanned < 1) fail("D1_ROLLBACK_BUDGET_GUARD_REQUIRED");
    await renewLease(true);
    await authorizeBudget({ phase: "private-manifest-read", rowsReadMax: maxRowsScanned });
    const manifest = await readD1MigrationState(ledger, operationId, { maxReceipts: maxRowsScanned });
    await renewLease();
    await beforeReconcile?.({ operationId, direction: "turso-to-d1" });
    await renewLease();
    const result = await reconcileTursoWritesToD1(source, targets, d1Writer, { authorizeBudget, maxRowsScanned, maxStatements,
      baselineReceipts: manifest.receipts, beforeWrite: () => renewLease() });
    await renewLease(true);
    const finalized = await execute(ledger, `UPDATE d1_migration_runs SET status='rolled_back',updated_at=?,lease_owner=NULL,lease_until=NULL
      WHERE operation_id=? AND status='cutover' AND lease_owner=?`, [new Date(now()).toISOString(), operationId, owner]);
    if (Number(finalized?.rowsAffected ?? finalized?.rows_affected ?? 0) !== 1) fail("D1_POST_CUTOVER_ROLLBACK_FINALIZE_FAILED");
    const state = (await query(ledger, "SELECT status FROM d1_migration_runs WHERE operation_id=?", [operationId]))[0];
    if (state?.status !== "rolled_back") fail("D1_POST_CUTOVER_ROLLBACK_FINALIZE_FAILED");
    return { ...result, status: "ready-to-switch-reader-to-d1" };
  } finally {
    clearInterval(heartbeat);
    if (renewalInFlight) await renewalInFlight.catch(() => {});
    await execute(ledger, `UPDATE d1_migration_runs SET lease_owner=NULL,lease_until=NULL
      WHERE operation_id=? AND status='cutover' AND lease_owner=?`, [operationId, owner]);
  }
}
