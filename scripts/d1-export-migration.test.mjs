import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createClient } from "@libsql/client";
import { appendD1MigrationReceipt, fingerprintD1Export, fingerprintD1ExportProjections, importD1ExportPage, openD1SqlExport,
  prepareD1ExportMigration, reconcileD1Export, reconcileTursoWritesToD1, rollbackD1ExportImport,
  verifyD1ExportProjectionManifest } from "./d1-export-migration.mjs";
import { markD1TursoCutover, readD1MigrationState, rollbackAfterCutover, rollbackBeforeCutover, runD1TursoMigration } from "./d1-turso-migration-runner.mjs";
import { D1_TABLE_GROUPS } from "./audit-d1-sql-export.mjs";
import { PRIVATE_SOURCE_ARCHIVE_SCHEMA } from "./private-source-archive-schema.mjs";
import { initializePrivateMigrationLedger } from "./run-d1-turso-migration.mjs";

const root = new URL("../", import.meta.url);
const privateMigrations = ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql", "0004_private_runtime_state.sql", "0005_d1_migration_control.sql", "0006_admin_operations.sql"];
const publicMigrations = ["0001_public_catalog.sql", "0002_full_public_catalog.sql", "0002_public_news_sync_status.sql", "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"];

async function target(files, folder) {
  const client = createClient({ url: "file::memory:" });
  for (const file of files) await client.executeMultiple(await readFile(new URL(`turso/${folder}/${file}`, root), "utf8"));
  if (folder === "private-migrations") await client.executeMultiple(PRIVATE_SOURCE_ARCHIVE_SCHEMA);
  return client;
}

async function completeVersionedSchemaDump(targets) {
  // D1 contains the full private archive shape, not the narrower public copy
  // (which also has projection-only columns such as projection_hash).
  const publicOnly = new Set(["publications", "turso_catalog_transfer_state"]);
  const names = [...new Set(Object.values(D1_TABLE_GROUPS).flat())].sort();
  const sql = ["PRAGMA foreign_keys=OFF;"];
  for (const name of names) {
    if (name === "public_snapshot_revision") {
      sql.push("CREATE TABLE public_snapshot_revision(id INTEGER PRIMARY KEY, revision INTEGER NOT NULL);");
      continue;
    }
    const db = publicOnly.has(name) ? targets.public : targets.private;
    const result = await db.execute({ sql: "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", args: [name] });
    assert.equal(result.rows.length, 1, `versioned schema is missing migration target for ${name}`);
    sql.push(`${result.rows[0].sql};`);
  }
  return sql.join("\n");
}

async function addPrivateSourceTables(source, privateDb, names) {
  for (const name of names) {
    const result = await privateDb.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", [name]);
    assert.equal(result.rows.length, 1, `synthetic D1 source schema is missing ${name}`);
    source.exec(`${result.rows[0].sql};`);
  }
}

const dump = `
PRAGMA foreign_keys=ON;
CREATE TABLE "user" (id TEXT PRIMARY KEY NOT NULL,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,emailVerified INTEGER NOT NULL DEFAULT 0,image TEXT,createdAt DATE NOT NULL,updatedAt DATE NOT NULL);
CREATE TABLE "session" (id TEXT PRIMARY KEY NOT NULL,expiresAt DATE NOT NULL,token TEXT NOT NULL UNIQUE,createdAt DATE NOT NULL,updatedAt DATE NOT NULL,ipAddress TEXT,userAgent TEXT,userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE);
CREATE TABLE "account" (id TEXT PRIMARY KEY NOT NULL,accountId TEXT NOT NULL,providerId TEXT NOT NULL,userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,accessToken TEXT,refreshToken TEXT,idToken TEXT,accessTokenExpiresAt DATE,refreshTokenExpiresAt DATE,scope TEXT,password TEXT,createdAt DATE NOT NULL,updatedAt DATE NOT NULL);
CREATE TABLE news_items (id TEXT PRIMARY KEY NOT NULL,origin_publication_id TEXT,status TEXT NOT NULL,editorial_title TEXT NOT NULL DEFAULT '',editorial_summary TEXT NOT NULL DEFAULT '',editorial_body TEXT,topic TEXT,relevance TEXT NOT NULL DEFAULT 'informativa',featured INTEGER NOT NULL DEFAULT 0,valid_from TEXT,valid_until TEXT,approved_at TEXT,published_at TEXT,created_by_user_id TEXT REFERENCES "user"(id),approved_by_user_id TEXT REFERENCES "user"(id),replaced_by_news_id TEXT REFERENCES news_items(id),hero_image_url TEXT,hero_image_alt TEXT,hero_image_credit TEXT,hero_image_source_url TEXT,hero_image_rights_note TEXT,hero_image_rights_url TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE news_sources (id TEXT PRIMARY KEY NOT NULL,news_item_id TEXT NOT NULL REFERENCES news_items(id),publication_id TEXT,source_name TEXT NOT NULL,source_title TEXT NOT NULL,url TEXT NOT NULL,normalized_url TEXT NOT NULL,source_type TEXT NOT NULL,is_primary INTEGER NOT NULL DEFAULT 0,position INTEGER NOT NULL DEFAULT 0,source_published_at TEXT,created_at TEXT NOT NULL);
CREATE TABLE news_events (id TEXT PRIMARY KEY NOT NULL,news_item_id TEXT NOT NULL REFERENCES news_items(id),actor_user_id TEXT REFERENCES "user"(id),actor_kind TEXT NOT NULL,action TEXT NOT NULL,previous_status TEXT,next_status TEXT,details TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL);
CREATE TABLE news_sync_status (id INTEGER PRIMARY KEY,last_attempt_at TEXT NOT NULL,last_successful_at TEXT,status TEXT NOT NULL,sources_json TEXT NOT NULL,pending_candidates INTEGER NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE fdci_import_checkpoint (id INTEGER PRIMARY KEY,revision INTEGER NOT NULL,cycle INTEGER NOT NULL,after_key TEXT NOT NULL,upper_key TEXT NOT NULL,failures INTEGER NOT NULL,last_error_code TEXT,last_cycle_status TEXT,last_completed_at TEXT);
CREATE TABLE juntas_import_checkpoint (root_id TEXT PRIMARY KEY,category TEXT NOT NULL,state_json TEXT NOT NULL,status TEXT NOT NULL,last_attempt_at TEXT,last_success_at TEXT,error_code TEXT,lease_owner TEXT,lease_until TEXT);
INSERT INTO "user" VALUES ('u1','Synthetic','teacher@example.invalid',1,NULL,'2026-01-01','2026-01-02');
INSERT INTO "session" VALUES ('s1','2030-01-01','session-token-synthetic','2026-01-01','2026-01-01',NULL,'test-agent','u1');
INSERT INTO "account" (id,accountId,providerId,userId,createdAt,updatedAt) VALUES ('a1','google-subject','google','u1','2026-01-01','2026-01-01');
INSERT INTO news_items(id,status,editorial_title,editorial_summary,editorial_body,created_by_user_id,approved_by_user_id,created_at,updated_at,published_at) VALUES
 ('draft','candidate','Private draft','secret summary','private notes','u1','u1','2026-01-01','2026-01-02',NULL),
 ('published','published','Public notice','Public summary','Public body','u1','u1','2026-01-01','2026-01-02','2026-01-02');
INSERT INTO news_sources VALUES ('src-draft','draft',NULL,'Official','Draft source','https://example.invalid/draft','https://example.invalid/draft','official',1,0,NULL,'2026-01-01');
INSERT INTO news_sources VALUES ('src-pub','published',NULL,'Official','Public source','https://example.invalid/public','https://example.invalid/public','official',1,0,NULL,'2026-01-01');
INSERT INTO news_events VALUES ('event1','draft','u1','admin','create_candidate',NULL,'candidate','{}','2026-01-01');
INSERT INTO news_sync_status VALUES (1,'2026-01-01',NULL,'partial','[{"source":"SIME","status":"ok","itemCount":2,"error":"teacher@example.invalid"}]',1,'2026-01-01');
INSERT INTO fdci_import_checkpoint VALUES (1,4,2,'private-cursor','private-upper',9,'private-error','PARTIAL','2026-01-01');
INSERT INTO juntas_import_checkpoint VALUES ('r1','Padrones','{"cursor":"private","owner":"secret"}','PARTIAL','2026-01-01',NULL,'private-error','u1','2026-01-02');
`;

test("full synthetic D1 table inventory is generated from versioned Turso schemas and maps to both stores", async () => {
  const privateDb = await target(privateMigrations, "private-migrations");
  const publicDb = await target(publicMigrations, "migrations");
  const targets = { private: privateDb, public: publicDb };
  const source = openD1SqlExport(await completeVersionedSchemaDump(targets));
  const prepared = await prepareD1ExportMigration(source, targets);
  const sourceTables = new Set(Object.values(D1_TABLE_GROUPS).flat());
  assert.equal(prepared.plan.length, sourceTables.size - 1 + 7, "one derived table is omitted and seven ownership projections are duplicated");
  assert.ok(prepared.plan.some(item => item.owner === "private" && item.table === "external_publication_events"));
  assert.ok(prepared.plan.some(item => item.owner === "public" && item.table === "sync_state"));
  assert.ok(prepared.plan.some(item => item.owner === "public" && item.table === "turso_catalog_transfer_state"));
  assert.deepEqual(prepared.derivedTablesOmitted, ["public_snapshot_revision"]);
  assert.deepEqual(prepared.migrationMetadataOmitted, []);
  source.close();
  await privateDb.close();
  await publicDb.close();
});

test("full synthetic inventory imports and reconciles against an initialized empty private target", async () => {
  const privateDb = createClient({ url: "file::memory:" });
  const publicDb = await target(publicMigrations, "migrations");
  const targets = { private: privateDb, public: publicDb };
  try {
    await initializePrivateMigrationLedger(privateDb);
    assert.equal((await initializePrivateMigrationLedger(privateDb)).mode, "already-ready");
    const source = openD1SqlExport(`${await completeVersionedSchemaDump(targets)}\n${dump.slice(dump.indexOf("INSERT INTO"))}`);
    try {
      const result = await runD1TursoMigration({ source, targets, ledger: privateDb,
        operationId: "synthetic-full-inventory", owner: "synthetic", authorized: true,
        maxCumulativeRows: 1000, maxCumulativeBytes: 10_000_000, authorizeBatch: async () => {} });
      assert.equal(result.status, "reconciled");
      assert.equal(result.reconciliation.tables, 65);
      assert.ok(result.rows > 0);
      assert.equal((await privateDb.execute("PRAGMA foreign_key_check")).rows.length, 0);
      assert.equal((await publicDb.execute("PRAGMA foreign_key_check")).rows.length, 0);
      const manifest = fingerprintD1ExportProjections(source);
      assert.equal(manifest.sourceFingerprint, fingerprintD1Export(source));
      assert.equal(JSON.stringify(manifest).includes("teacher@example.invalid"), false);
      const compared = await verifyD1ExportProjectionManifest(targets, manifest);
      assert.equal(compared.ok, true);
      assert.equal(compared.tables, manifest.tables.length);
      assert.ok(compared.rows > 0);
    } finally { source.close(); }
  } finally { privateDb.close(); publicDb.close(); }
});

test("projection manifest comparison detects deleted rows without returning row values", async () => {
  const privateDb = createClient({ url: "file::memory:" });
  const publicDb = await target(publicMigrations, "migrations");
  const targets = { private: privateDb, public: publicDb };
  try {
    await initializePrivateMigrationLedger(privateDb);
    const source = openD1SqlExport(`${await completeVersionedSchemaDump(targets)}\n${dump.slice(dump.indexOf("INSERT INTO"))}`);
    try {
      await runD1TursoMigration({ source, targets, ledger: privateDb,
        operationId: "synthetic-projection-manifest", owner: "synthetic", authorized: true,
        maxCumulativeRows: 1000, maxCumulativeBytes: 10_000_000, authorizeBatch: async () => {} });
      const manifest = fingerprintD1ExportProjections(source);
      await privateDb.execute({ sql: 'DELETE FROM "user" WHERE id=?', args: ["u1"] });
      await assert.rejects(verifyD1ExportProjectionManifest(targets, manifest),
        /D1_EXPORT_RECONCILIATION_MISMATCH_USER/);
    } finally { source.close(); }
  } finally { privateDb.close(); publicDb.close(); }
});

test("reconciliation retries a closed HTTP socket once, but not other errors", async () => {
  const source = openD1SqlExport(`CREATE TABLE "user" (id TEXT PRIMARY KEY NOT NULL,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,
    emailVerified INTEGER NOT NULL DEFAULT 0,image TEXT,createdAt DATE NOT NULL,updatedAt DATE NOT NULL);
    INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES ('synthetic','Synthetic','synthetic@example.invalid','2026-01-01','2026-01-01');`);
  const privateDb = await target(privateMigrations, "private-migrations");
  const publicDb = await target(publicMigrations, "migrations");
  try {
    await privateDb.execute({ sql: `INSERT INTO "user"(id,name,email,createdAt,updatedAt) VALUES(?,?,?,?,?)`,
      args: ["synthetic", "Synthetic", "synthetic@example.invalid", "2026-01-01", "2026-01-01"] });
    const socket = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } });
    const wrap = (failure, count) => new Proxy(privateDb, { get(db, property) {
      if (property === "execute") return async statement => {
        if (typeof statement === "object" && statement.sql.startsWith('SELECT "id"') && count.calls++ < count.failures)
          throw failure();
        return db.execute(statement);
      };
      const value = Reflect.get(db, property, db);
      return typeof value === "function" ? value.bind(db) : value;
    } });
    const once = { calls: 0, failures: 1 };
    assert.equal((await reconcileD1Export(source, { public: publicDb, private: wrap(socket, once) })).ok, true);
    assert.equal(once.calls, 2);
    const persistent = { calls: 0, failures: 3 };
    await assert.rejects(reconcileD1Export(source, { public: publicDb, private: wrap(socket, persistent) }), /fetch failed/);
    assert.equal(persistent.calls, 2);
    const other = { calls: 0, failures: 1 };
    await assert.rejects(reconcileD1Export(source, { public: publicDb, private: wrap(() => new Error("OTHER_FAILURE"), other) }), /OTHER_FAILURE/);
    assert.equal(other.calls, 1);
  } finally { source.close(); privateDb.close(); publicDb.close(); }
});

test("official D1 dump imports resumably with private records and safe public projections", async () => {
  const source = openD1SqlExport(dump);
  const privateDb = await target(privateMigrations, "private-migrations");
  const publicDb = await target(publicMigrations, "migrations");
  // The local Turso migration seeds id=1 placeholders; this synthetic source
  // models a clean bootstrap target with those placeholders absent.
  await privateDb.execute("DELETE FROM fdci_import_checkpoint");
  const targets = { private: privateDb, public: publicDb };
  const receiptDir = await mkdtemp(join(tmpdir(), "d1-export-receipt-"));
  const receiptPath = join(receiptDir, "import.jsonl");
  let cursor = null, rows = 0, pages = 0;
  const first = await importD1ExportPage(source, targets, { cursor, rowLimit: 1, byteLimit: 1024 * 1024,
    maxCumulativeRows: 100, maxCumulativeBytes: 1024 * 1024,
    beforeWrite: entries => appendD1MigrationReceipt(receiptPath, entries) });
  assert.equal(first.importedRows, 1);
  rows += first.importedRows;
  pages++;
  // Simulate a lost cursor checkpoint after the target commit: the same page
  // is replayed, recognizes its identical row, and does not create a new receipt.
  const recovered = await importD1ExportPage(source, targets, { cursor: null, rowLimit: 1, byteLimit: 1024 * 1024,
    maxCumulativeRows: 100, maxCumulativeBytes: 1024 * 1024,
    beforeWrite: entries => appendD1MigrationReceipt(receiptPath, entries) });
  assert.equal(recovered.importedRows, 0);
  cursor = recovered.cursor;
  while (cursor) {
    const page = await importD1ExportPage(source, targets, { cursor, rowLimit: 1, byteLimit: 1024 * 1024, maxCumulativeRows: 100, maxCumulativeBytes: 1024 * 1024,
      beforeWrite: entries => appendD1MigrationReceipt(receiptPath, entries) });
    cursor = page.cursor;
    rows += page.importedRows;
    pages++;
  }
  assert.ok(pages > 1, "row limit causes resumable pages");
  assert.ok(rows > 0);
  const privateNews = (await privateDb.execute("SELECT id,status,created_by_user_id FROM news_items ORDER BY id")).rows;
  assert.deepEqual(privateNews.map(row => [row.id, row.status, row.created_by_user_id]), [["draft", "candidate", "u1"], ["published", "published", "u1"]]);
  const publicNews = (await publicDb.execute("SELECT id,status,editorial_title FROM news_items")).rows;
  assert.deepEqual(publicNews.map(row => [row.id, row.status, row.editorial_title]), [["published", "published", "Public notice"]]);
  assert.equal((await privateDb.execute("SELECT count(*) AS n FROM news_sources")).rows[0].n, 2);
  assert.equal((await publicDb.execute("SELECT count(*) AS n FROM news_sources")).rows[0].n, 1);
  assert.equal((await privateDb.execute("SELECT count(*) AS n FROM news_events")).rows[0].n, 1);
  assert.equal((await publicDb.execute("SELECT count(*) AS n FROM news_sync_status")).rows[0].n, 1);
  assert.equal((await privateDb.execute("SELECT sources_json FROM news_sync_status")).rows[0].sources_json.includes("teacher@example.invalid"), true);
  assert.equal((await publicDb.execute("SELECT sources_json FROM news_sync_status")).rows[0].sources_json.includes("teacher@example.invalid"), false);
  assert.equal((await publicDb.execute("SELECT last_cycle_status FROM fdci_import_checkpoint_public")).rows[0].last_cycle_status, "PARTIAL");
  assert.equal((await privateDb.execute("SELECT last_error_code FROM fdci_import_checkpoint")).rows[0].last_error_code, "private-error");
  const reconciliation = await reconcileD1Export(source, targets);
  assert.equal(reconciliation.ok, true);
  assert.equal((await importD1ExportPage(source, targets, { rowLimit: 2, beforeWrite: async () => {} })).importedRows, 0, "exact replay is idempotent");
  const receipt = (await readFile(receiptPath, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  const rollback = await rollbackD1ExportImport(source, targets, receipt);
  assert.equal(rollback.deletedRows, receipt.length);
  assert.equal((await privateDb.execute("SELECT count(*) AS n FROM \"user\"")).rows[0].n, 0);
  assert.equal((await publicDb.execute("SELECT count(*) AS n FROM news_items")).rows[0].n, 0);
  source.close();
  await privateDb.close();
  await publicDb.close();
  await rm(receiptDir, { recursive: true, force: true });
});

test("reconciliation is independent of ordering when composite keys share their first column", async () => {
  const source = openD1SqlExport(`${dump}
    CREATE TABLE saved_publications (user_id TEXT NOT NULL, publication_id TEXT NOT NULL, in_agenda INTEGER NOT NULL DEFAULT 0, followed INTEGER NOT NULL DEFAULT 0, saved_at TEXT NOT NULL, agenda_at TEXT, agenda_notes TEXT NOT NULL DEFAULT '', agenda_reminder_at TEXT, agenda_reminder_notified INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user_id, publication_id));
    INSERT INTO saved_publications (user_id,publication_id,saved_at) VALUES ('u1','z','2026-01-01'),('u1','a','2026-01-01');
  `);
  const privateDb = await target(privateMigrations, "private-migrations");
  const publicDb = await target(publicMigrations, "migrations");
  await privateDb.execute("DELETE FROM fdci_import_checkpoint");
  const targets = { private: privateDb, public: publicDb };
  let cursor = null;
  do {
    const page = await importD1ExportPage(source, targets, { cursor, rowLimit: 100, beforeWrite: async () => {} });
    cursor = page.cursor;
  } while (cursor);
  assert.equal((await reconcileD1Export(source, targets)).ok, true);
  await privateDb.execute("UPDATE saved_publications SET followed=1 WHERE publication_id='a'");
  await assert.rejects(reconcileD1Export(source, targets), /D1_EXPORT_RECONCILIATION_MISMATCH_SAVED_PUBLICATIONS/);
  source.close();
  await privateDb.close();
  await publicDb.close();
});

test("unsafe junta snapshots and full sync state are retained privately, not leaked publicly", async () => {
  const privateDb = await target(privateMigrations, "private-migrations");
  const publicDb = await target(publicMigrations, "migrations");
  const ddl = async (db, name) => (await db.execute({ sql: "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", args: [name] })).rows[0].sql;
  const source = openD1SqlExport(`${await ddl(publicDb, "publications")};
    ${await ddl(privateDb, "juntas_document_revisions")};
    ${await ddl(privateDb, "sync_state")};
    INSERT INTO publications(id,source,external_id,kind,category,title,official_url,content_hash)
      VALUES('synthetic','Padrones y Comunicados','synthetic','junta','synthetic','Synthetic','https://example.invalid','hash');
    INSERT INTO juntas_document_revisions VALUES(1,'synthetic','hash','2026-01-01','{"email":"synthetic@example.invalid"}');
    INSERT INTO sync_state(source,synced_at,error) VALUES('synthetic','2026-01-01','synthetic private error');`);
  const targets = { private: privateDb, public: publicDb };
  let cursor = null;
  do {
    const page = await importD1ExportPage(source, targets, { cursor, rowLimit: 100, beforeWrite: async () => {} });
    cursor = page.cursor;
  } while (cursor);
  assert.equal((await privateDb.execute("SELECT count(*) AS n FROM juntas_document_revisions")).rows[0].n, 1);
  assert.equal((await publicDb.execute("SELECT count(*) AS n FROM juntas_document_revisions")).rows[0].n, 0);
  assert.equal((await privateDb.execute("SELECT error FROM sync_state")).rows[0].error, "synthetic private error");
  assert.equal((await reconcileD1Export(source, targets)).ok, true);
  await publicDb.execute("UPDATE sync_state SET sync_status='changed'");
  await assert.rejects(reconcileTursoWritesToD1(source, targets, {}, { authorizeBudget: async () => {}, maxRowsScanned: 1000 }),
    /D1_ROLLBACK_PUBLIC_ARCHIVE_RECONCILIATION_REQUIRED_SYNC_STATE/);
  source.close();
  await privateDb.close();
  await publicDb.close();
});

test("refuses cumulative budget overflow and broken source foreign keys", async () => {
  const source = openD1SqlExport(dump);
  const privateDb = await target(privateMigrations, "private-migrations");
  const publicDb = await target(publicMigrations, "migrations");
  await privateDb.execute("DELETE FROM fdci_import_checkpoint");
  await assert.rejects(importD1ExportPage(source, { private: privateDb, public: publicDb }, {
    rowLimit: 1, cumulativeRows: 1, maxCumulativeRows: 1,
  }), /D1_EXPORT_CUMULATIVE_BUDGET_EXCEEDED/);
  source.close();
  await privateDb.close();
  await publicDb.close();
  assert.throws(() => openD1SqlExport(dump.replace("'test-agent','u1')", "'test-agent','missing-user')")), /D1_EXPORT_FOREIGN_KEY_VIOLATIONS/);
});

test("rollback refuses to delete a migrated row edited after import", async () => {
  const source = openD1SqlExport(dump);
  const privateDb = await target(privateMigrations, "private-migrations");
  const publicDb = await target(publicMigrations, "migrations");
  await privateDb.execute("DELETE FROM fdci_import_checkpoint");
  const receipt = [];
  const first = await importD1ExportPage(source, { private: privateDb, public: publicDb }, {
    rowLimit: 2, beforeWrite: async rows => { receipt.push(...rows); },
  });
  assert.equal(first.importedRows, 2);
  await privateDb.execute("UPDATE \"user\" SET name='post-cutover-change' WHERE id='u1'");
  await assert.rejects(rollbackD1ExportImport(source, { private: privateDb, public: publicDb }, receipt), /D1_EXPORT_ROLLBACK_CONFLICT/);
  assert.equal((await privateDb.execute("SELECT count(*) AS n FROM account WHERE id='a1'")).rows[0].n, 1, "preflight conflict performs no partial deletions");
  assert.equal((await privateDb.execute("SELECT count(*) AS n FROM \"user\" WHERE id='u1'")).rows[0].n, 1);
  source.close();
  await privateDb.close();
  await publicDb.close();
});

function d1WriterFor(source) {
  return {
    prepare(sql) { return { bind(...args) { return {
      all: () => ({ results: source.prepare(sql).all(...args) }),
      run: () => source.prepare(sql).run(...args),
    }; } }; },
    async batch(statements) {
      source.exec("BEGIN");
      try {
        for (const statement of statements) source.prepare(statement.sql).run(...statement.args);
        source.exec("COMMIT");
      } catch (error) { source.exec("ROLLBACK"); throw error; }
    },
    metrics: () => ({ requests: 1, rowsRead: 0, rowsWritten: 0 }),
  };
}

test("durable migration resumes after interruption, enforces budgets, reconciles and rolls back without losing Turso writes", async () => {
  const privateDb = await target(privateMigrations, "private-migrations");
  const publicDb = await target(publicMigrations, "migrations");
  await privateDb.execute("DELETE FROM fdci_import_checkpoint");
  const ledger = privateDb, targets = { private: privateDb, public: publicDb }, source = openD1SqlExport(dump);
  await addPrivateSourceTables(source, privateDb, ["profiles", "saved_publications", "manual_events", "manual_event_push_queue",
    "community_posts", "community_comments", "community_saved_posts", "push_subscriptions", "push_preferences"]);
  const budgetCalls = [];
  const options = { source, targets, ledger, operationId: "full-migration-synthetic-v1", owner: "test-runner",
    authorized: true, rowLimit: 1, byteLimit: 1024 * 1024, maxCumulativeRows: 100, maxCumulativeBytes: 1024 * 1024,
    authorizeBatch: async budget => { budgetCalls.push(budget); }, now: () => Date.parse("2026-12-05T12:00:00.000Z") };
  await assert.rejects(runD1TursoMigration({ ...options, authorizeBatch: undefined }), /D1_MIGRATION_PAIRED_BUDGET_GUARD_REQUIRED/);
  await assert.rejects(runD1TursoMigration({ ...options, authorizeBatch: async () => { throw Error("BUDGET_EXHAUSTED"); } }), /BUDGET_EXHAUSTED/);
  assert.equal((await privateDb.execute("SELECT count(*) AS n FROM \"user\"")).rows[0].n, 0, "denied budget did not transfer rows");
  let interrupted = false;
  await assert.rejects(runD1TursoMigration({ ...options, afterPage: async () => { if (!interrupted) { interrupted = true; throw Error("SIMULATED_INTERRUPT"); } } }), /SIMULATED_INTERRUPT/);
  const checkpoint = await readD1MigrationState(ledger, options.operationId);
  assert.equal(checkpoint.run.status, "importing");
  assert.ok(checkpoint.run.cursor);
  assert.ok(checkpoint.receipts.length > 0);
  assert.equal(JSON.stringify(checkpoint).includes("teacher@example.invalid"), false, "receipt ledger does not contain row values");
  await assert.rejects(runD1TursoMigration({ ...options, beforeReconcile: async () => { throw Error("WRITER_FREEZE_LOST_BEFORE_RECONCILIATION"); } }),
    /WRITER_FREEZE_LOST_BEFORE_RECONCILIATION/);
  assert.equal((await readD1MigrationState(ledger, options.operationId)).run.status, "importing",
    "a missing freeze proof cannot finalize the migration");
  const resumed = await runD1TursoMigration(options);
  assert.equal(resumed.status, "reconciled");
  assert.ok(resumed.rows > 0);
  assert.ok(budgetCalls.every(item => item.nextRowsMax <= 1 && item.nextBytesMax <= 1024 * 1024));
  assert.equal((await privateDb.execute("SELECT count(*) AS n FROM turso_public_catalog_outbox")).rows[0].n, 0, "migration doesn't enqueue duplicate News projections");
  await markD1TursoCutover(ledger, { operationId: options.operationId, approved: true });
  await assert.rejects(rollbackBeforeCutover({ source, targets, ledger, operationId: options.operationId, approved: true }), /D1_POST_CUTOVER_RECONCILIATION_REQUIRED/);

  await privateDb.execute("UPDATE \"user\" SET name='edited-in-turso' WHERE id='u1'");
  source.prepare("UPDATE \"user\" SET name='concurrent-d1-write' WHERE id='u1'").run();
  await assert.rejects(rollbackAfterCutover({ source, targets, d1Writer: d1WriterFor(source), ledger, operationId: options.operationId,
    approved: true, maxRowsScanned: 100_000, authorizeBudget: async () => {} }), /D1_ROLLBACK_BASELINE_UNVERIFIED_USER/);
  assert.equal((await privateDb.execute("SELECT name FROM \"user\" WHERE id='u1'")).rows[0].name, "edited-in-turso", "failed rollback leaves Turso-owned writes intact");
  source.prepare("UPDATE \"user\" SET name='Synthetic' WHERE id='u1'").run();
  await privateDb.execute("INSERT INTO \"user\"(id,name,email,emailVerified,createdAt,updatedAt) VALUES('u2','New user','new@example.invalid',0,'2026-01-01','2026-01-01')");
  await privateDb.execute("INSERT INTO account(id,accountId,providerId,userId,createdAt,updatedAt) VALUES('a2','google-u2','google','u2','2026-01-02','2026-01-02')");
  await privateDb.execute("INSERT INTO session(id,expiresAt,token,createdAt,updatedAt,userId) VALUES('s2','2030-01-01','new-session-token','2026-01-02','2026-01-02','u2')");
  await privateDb.execute("INSERT INTO profiles(user_id,name,level,subjects,updated_at) VALUES('u2','New profile','Primary','Mathematics','2026-01-02')");
  await privateDb.execute("INSERT INTO saved_publications(user_id,publication_id,in_agenda,followed,agenda_notes) VALUES('u2','public-ref-42',1,1,'private agenda note')");
  await privateDb.execute("INSERT INTO manual_events(id,user_id,title,starts_at,notes) VALUES('event-u2','u2','Private meeting','2030-04-05T10:00:00Z','private event note')");
  await privateDb.execute("INSERT INTO manual_event_push_queue(user_id,event_id,title,occurrence_at) VALUES('u2','event-u2','Private reminder','2030-04-05T09:45:00Z')");
  await privateDb.execute("INSERT INTO community_posts(id,author_user_id,body) VALUES('post-u2','u2','Synthetic private community post')");
  await privateDb.execute("INSERT INTO community_comments(id,post_id,author_user_id,body) VALUES('comment-u2','post-u2','u2','Synthetic private comment')");
  await privateDb.execute("INSERT INTO community_saved_posts(user_id,post_id) VALUES('u2','post-u2')");
  await privateDb.execute("INSERT INTO push_preferences(user_id,enabled,quiet_start,quiet_end) VALUES('u2',1,'22:00','07:00')");
  await privateDb.execute("INSERT INTO push_subscriptions(endpoint,user_id,device_id,p256dh,auth) VALUES('https://push.example.invalid/u2','u2','device-u2','synthetic-p256dh','synthetic-auth')");

  const rollbackOptions = { source, targets, ledger, operationId: options.operationId, approved: true,
    maxRowsScanned: 100_000, authorizeBudget: async () => {}, maxStatements: 2 };
  const normalWriter = d1WriterFor(source);
  let committedBatches = 0;
  const interruptedWriter = {
    prepare: (...args) => normalWriter.prepare(...args),
    metrics: () => normalWriter.metrics(),
    async batch(statements) {
      await normalWriter.batch(statements);
      if (++committedBatches === 1) throw Error("SIMULATED_REVERSE_ACK_LOSS");
    },
  };
  await assert.rejects(rollbackAfterCutover({ ...rollbackOptions, d1Writer: interruptedWriter, owner: "reverse-first-attempt",
    leaseMs: 1_200, leaseHeartbeatMs: 20, beforeReconcile: async () => {
      const beforeHeartbeat = (await privateDb.execute("SELECT lease_until FROM d1_migration_runs WHERE operation_id=?", [options.operationId])).rows[0].lease_until;
      await new Promise(resolve => setTimeout(resolve, 75));
      const afterHeartbeat = (await privateDb.execute("SELECT lease_until FROM d1_migration_runs WHERE operation_id=?", [options.operationId])).rows[0].lease_until;
      assert.ok(Date.parse(afterHeartbeat) > Date.parse(beforeHeartbeat), "long rollback renews its lease before expiry");
      await assert.rejects(rollbackAfterCutover({ ...rollbackOptions, d1Writer: normalWriter,
        owner: "reverse-concurrent-attempt" }), /D1_MIGRATION_LEASE_BUSY/);
    } }), /SIMULATED_REVERSE_ACK_LOSS/);
  const interruptedState = await readD1MigrationState(ledger, options.operationId);
  assert.equal(interruptedState.run.status, "cutover", "an interrupted reverse keeps the source authority marker for a safe retry");
  assert.equal(interruptedState.run.lease_owner, null, "the short reverse lease is released after an acknowledged interruption");
  assert.equal((await privateDb.execute("SELECT token FROM session WHERE id='s2'")).rows[0].token, "new-session-token");
  assert.equal((await privateDb.execute("SELECT body FROM community_posts WHERE id='post-u2'")).rows[0].body, "Synthetic private community post");
  await privateDb.execute("UPDATE d1_migration_runs SET lease_owner='crashed-runner',lease_until='2026-12-05T11:59:00.000Z' WHERE operation_id=?", [options.operationId]);

  const rollback = await rollbackAfterCutover({ ...rollbackOptions, d1Writer: normalWriter, owner: "reverse-retry",
    now: () => Date.parse("2026-12-05T12:00:00.000Z") });
  assert.equal(rollback.status, "ready-to-switch-reader-to-d1");
  assert.equal(source.prepare("SELECT name FROM \"user\" WHERE id='u1'").get().name, "edited-in-turso");
  assert.equal(source.prepare("SELECT email FROM \"user\" WHERE id='u2'").get().email, "new@example.invalid");
  assert.equal(source.prepare("SELECT userId FROM session WHERE id='s2'").get().userId, "u2");
  assert.equal(source.prepare("SELECT accountId FROM account WHERE id='a2'").get().accountId, "google-u2");
  assert.equal(source.prepare("SELECT subjects FROM profiles WHERE user_id='u2'").get().subjects, "Mathematics");
  assert.equal(source.prepare("SELECT agenda_notes FROM saved_publications WHERE user_id='u2' AND publication_id='public-ref-42'").get().agenda_notes, "private agenda note");
  assert.equal(source.prepare("SELECT event_id FROM manual_event_push_queue WHERE user_id='u2'").get().event_id, "event-u2");
  assert.equal(source.prepare("SELECT post_id FROM community_comments WHERE id='comment-u2'").get().post_id, "post-u2");
  assert.equal(source.prepare("SELECT post_id FROM community_saved_posts WHERE user_id='u2'").get().post_id, "post-u2");
  assert.equal(source.prepare("SELECT enabled FROM push_preferences WHERE user_id='u2'").get().enabled, 1);
  assert.equal(source.prepare("SELECT device_id FROM push_subscriptions WHERE user_id='u2'").get().device_id, "device-u2");
  assert.equal(source.prepare("SELECT count(*) AS n FROM pragma_foreign_key_check").get().n, 0, "reverse writes preserve private relationships");
  await assert.rejects(publicDb.execute("SELECT * FROM profiles"), /no such table/i, "private rows never enter the public store");
  assert.equal((await readD1MigrationState(ledger, options.operationId)).run.status, "rolled_back");
  source.close(); await privateDb.close(); await publicDb.close();
});

test("a crash after the last page resumes reconciliation without rescanning or double-counting", async () => {
  const privateDb = await target(privateMigrations, "private-migrations");
  const publicDb = await target(publicMigrations, "migrations");
  await privateDb.execute("DELETE FROM fdci_import_checkpoint");
  const source = openD1SqlExport(dump), targets = { private: privateDb, public: publicDb };
  const options = { source, targets, ledger: privateDb, operationId: "final-page-recovery-v1", owner: "test-runner",
    authorized: true, rowLimit: 100, byteLimit: 1024 * 1024, maxCumulativeRows: 100, maxCumulativeBytes: 1024 * 1024,
    authorizeBatch: async () => {}, now: () => Date.parse("2026-12-05T12:00:00.000Z") };
  await assert.rejects(runD1TursoMigration({ ...options, afterPage: async page => {
    assert.equal(page.complete, true);
    throw Error("INTERRUPTED_AFTER_FINAL_PAGE");
  } }), /INTERRUPTED_AFTER_FINAL_PAGE/);
  const checkpoint = await readD1MigrationState(privateDb, options.operationId);
  assert.equal(checkpoint.run.status, "importing");
  assert.ok(checkpoint.run.cursor, "completed scan has a durable reconciliation cursor");
  const recovered = await runD1TursoMigration(options);
  assert.equal(recovered.status, "reconciled");
  assert.equal(recovered.pages, 0, "resume reconciles without replaying imported rows");
  assert.equal(recovered.rows, checkpoint.run.cumulative_rows);
  source.close(); await privateDb.close(); await publicDb.close();
});

test("approved pre-cutover rollback is resumable and refuses a changed D1 source", async () => {
  const privateDb = await target(privateMigrations, "private-migrations");
  const publicDb = await target(publicMigrations, "migrations");
  await privateDb.execute("DELETE FROM fdci_import_checkpoint");
  const source = openD1SqlExport(dump), targets = { private: privateDb, public: publicDb };
  const options = { source, targets, ledger: privateDb, operationId: "precutover-rollback-v1", owner: "test-runner",
    authorized: true, rowLimit: 1, byteLimit: 1024 * 1024, maxCumulativeRows: 100, maxCumulativeBytes: 1024 * 1024,
    authorizeBatch: async () => {}, now: () => Date.parse("2026-12-05T12:00:00.000Z") };
  await assert.rejects(runD1TursoMigration({ ...options, afterPage: async () => { throw Error("INTERRUPTED"); } }), /INTERRUPTED/);
  source.prepare("UPDATE \"user\" SET name='changed-source' WHERE id='u1'").run();
  await assert.rejects(rollbackBeforeCutover({ source, targets, ledger: privateDb, operationId: options.operationId, approved: true }), /D1_MIGRATION_SOURCE_CHANGED/);
  source.prepare("UPDATE \"user\" SET name='Synthetic' WHERE id='u1'").run();
  const result = await rollbackBeforeCutover({ source, targets, ledger: privateDb, operationId: options.operationId, approved: true });
  assert.equal(result.ok, true);
  assert.equal((await privateDb.execute("SELECT count(*) AS n FROM \"user\"")).rows[0].n, 0);
  assert.equal((await readD1MigrationState(privateDb, options.operationId)).run.status, "rolled_back");
  source.close(); await privateDb.close(); await publicDb.close();
});

test("migration ledger enforces a single active operation at the database level", async () => {
  const privateDb = await target(privateMigrations, "private-migrations");
  const index = await privateDb.execute("SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_d1_migration_single_active'");
  assert.match(String(index.rows[0]?.sql), /UNIQUE INDEX[\s\S]*WHERE status = 'importing'/i);
  await privateDb.execute(`INSERT INTO d1_migration_runs(operation_id,source_sha256,status,created_at,updated_at)
    VALUES('active-run-0001',?, 'importing','now','now')`, ["a".repeat(64)]);
  await assert.rejects(privateDb.execute(`INSERT INTO d1_migration_runs(operation_id,source_sha256,status,created_at,updated_at)
    VALUES('active-run-0002',?, 'importing','now','now')`, ["b".repeat(64)]), /UNIQUE constraint failed/);
  await privateDb.close();
});

test("logical D1 fingerprint ignores dump formatting but rejects changed source rows on resume", async () => {
  const a = openD1SqlExport(dump), b = openD1SqlExport(`\n${dump}\n`);
  assert.equal(fingerprintD1Export(a), fingerprintD1Export(b));
  b.prepare("UPDATE \"user\" SET name='changed' WHERE id='u1'").run();
  assert.notEqual(fingerprintD1Export(a), fingerprintD1Export(b));
  a.close(); b.close();
});

test("existing public News rows are reused only when identical and conflicting edits are never overwritten", async () => {
  for (const conflict of [false, true]) {
    const source = openD1SqlExport(dump), privateDb = await target(privateMigrations, "private-migrations"), publicDb = await target(publicMigrations, "migrations");
    await privateDb.execute("DELETE FROM fdci_import_checkpoint");
    await publicDb.execute(`INSERT INTO news_items(id,status,editorial_title,editorial_summary,editorial_body,relevance,featured,published_at,created_at,updated_at)
      VALUES('published','published',?,'Public summary','Public body','informativa',0,'2026-01-02','2026-01-01','2026-01-02')`, [conflict ? "Operator edit" : "Public notice"]);
    const targets = { private: privateDb, public: publicDb };
    if (conflict) await assert.rejects(importD1ExportPage(source, targets, { rowLimit: 10_000, beforeWrite: async () => {} }), /D1_EXPORT_IDENTITY_CONFLICT_NEWS_ITEMS/);
    else {
      const page = await importD1ExportPage(source, targets, { rowLimit: 10_000, maxCumulativeRows: 10_000, maxCumulativeBytes: 10_000_000, beforeWrite: async () => {} });
      assert.equal(page.complete, true);
      assert.equal((await publicDb.execute("SELECT count(*) AS n FROM news_items WHERE id='published'")).rows[0].n, 1);
    }
    assert.equal((await publicDb.execute("SELECT editorial_title FROM news_items WHERE id='published'")).rows[0].editorial_title, conflict ? "Operator edit" : "Public notice");
    source.close(); await privateDb.close(); await publicDb.close();
  }
});

test("official D1 migration metadata is audited then safely omitted from application data import", async () => {
  const privateDb = await target(privateMigrations, "private-migrations"), publicDb = await target(publicMigrations, "migrations");
  const source = openD1SqlExport(`${dump}\nCREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT NOT NULL); INSERT INTO d1_migrations VALUES(1,'0001');`);
  const prepared = await prepareD1ExportMigration(source, { private: privateDb, public: publicDb });
  assert.deepEqual(prepared.migrationMetadataOmitted, ["d1_migrations"]);
  assert.equal(prepared.plan.some(item => item.table === "d1_migrations"), false);
  source.close(); await privateDb.close(); await publicDb.close();
});
