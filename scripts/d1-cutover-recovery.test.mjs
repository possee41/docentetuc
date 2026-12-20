import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { importD1ExportPage, openD1SqlExport, reconcileD1Export } from "./d1-export-migration.mjs";
import { evaluateD1TursoCutover } from "./d1-cutover-go-no-go.mjs";
import { D1_TRANSITION_WORKERS } from "./d1-transition-manifest.mjs";

const workerNames = D1_TRANSITION_WORKERS;
const freezeStart = Date.now();
const freeze = (stage, checkedAt) => ({ stage, freezeVerified: true, githubFreeze: true, enabledAutomationFlags: 0, otherActiveRuns: 0,
  runId: "47270000000", candidateSha: "a".repeat(40), operationId: "test-operation", checkedAt: new Date(checkedAt).toISOString(),
  workers: workerNames.map(name => ({ name, maintenanceMode: true })) });
const publicationColumns = `id source external_id kind category title summary level area junta location shift character starts_at ends_at status official_url content_hash source_updated_at first_seen_at updated_at metadata circuit source_circuit_raw circuit_inference_source last_seen_at last_changed_at source_published_at registration_open_at registration_close_at expires_at source_status normalized_status removed_at circuit_confidence`.split(" ");
const userSchema = `CREATE TABLE "user"(id TEXT PRIMARY KEY NOT NULL,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE);`;
const accountSchema = `CREATE TABLE account(id TEXT PRIMARY KEY NOT NULL,accountId TEXT NOT NULL,providerId TEXT NOT NULL,userId TEXT NOT NULL REFERENCES "user"(id),password TEXT);`;
const sessionSchema = `CREATE TABLE session(id TEXT PRIMARY KEY NOT NULL,token TEXT NOT NULL UNIQUE,userId TEXT NOT NULL REFERENCES "user"(id),expiresAt TEXT NOT NULL);`;
const publicationSchema = `CREATE TABLE publications(${publicationColumns.map(column => `${column} ${column === "id" ? "TEXT PRIMARY KEY" : "TEXT"}`).join(",")});`;
const pubRow = Object.fromEntries(publicationColumns.map(column => [column,
  column === "id" ? "pub:1" : column === "source" ? "SIME" : column === "kind" ? "vacante" : column === "title" ? "Synthetic listing" : column === "content_hash" ? "a".repeat(64) : null]));

function sourceExport({ userName = "Synthetic teacher", email = "teacher@example.invalid", title = pubRow.title } = {}) {
  const sqlLiteral = value => value === null ? "NULL" : `'${String(value).replaceAll("'", "''")}'`;
  const values = row => Object.values(row).map(sqlLiteral).join(",");
  const insert = (table, row) => `INSERT INTO ${table}(${Object.keys(row).map(key => `"${key}"`).join(",")}) VALUES(${values(row)});`;
  const user = { id: "user-1", name: userName, email };
  const account = { id: "account-1", accountId: "google-subject-1", providerId: "google", userId: user.id, password: null };
  const session = { id: "session-1", token: "private-session-token", userId: user.id, expiresAt: "2099-01-01T00:00:00.000Z" };
  const publication = { ...pubRow, title };
  return openD1SqlExport([
    "PRAGMA foreign_keys=ON;", userSchema, accountSchema, sessionSchema, publicationSchema,
    insert('"user"', user), insert("account", account), insert("session", session), insert("publications", publication),
  ].join("\n"));
}

function database({ beforeBatch, afterBatch } = {}) {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys=ON;");
  const prepare = sql => {
    let values = [];
    const statement = {
      bind(...args) { values = args; return statement; },
      async all() { return { results: raw.prepare(sql).all(...values) }; },
      async first() { return raw.prepare(sql).get(...values) || null; },
      async run() { const result = raw.prepare(sql).run(...values); return { meta: { changes: Number(result.changes), rows_written: Number(result.changes) } }; },
    };
    return statement;
  };
  return {
    raw,
    prepare,
    async batch(statements) {
      await beforeBatch?.();
      raw.exec("BEGIN IMMEDIATE;");
      let results;
      try {
        results = statements.map(statement => statement.run());
        raw.exec("COMMIT;");
      } catch (error) { raw.exec("ROLLBACK;"); throw error; }
      await afterBatch?.();
      return results;
    },
  };
}

function fixture(options = {}) {
  const source = sourceExport(options.sourceOptions);
  const privateDb = database(options.privateOptions);
  const publicDb = database();
  privateDb.raw.exec(`${userSchema}${accountSchema}${sessionSchema}`);
  publicDb.raw.exec(publicationSchema);
  return { source, targets: { private: privateDb, public: publicDb }, privateDb, publicDb,
    close() { source.close(); privateDb.raw.close(); publicDb.raw.close(); } };
}

async function importAll(source, targets, options = {}) {
  const { cursor: initialCursor, ...settings } = options;
  let cursor = initialCursor || null, imported = 0, pages = 0;
  do {
    const page = await importD1ExportPage(source, targets, { ...settings, cursor, rowLimit: 1, byteLimit: 1024 * 1024,
      maxCumulativeRows: 20, maxCumulativeBytes: 2 * 1024 * 1024, beforeWrite: settings.beforeWrite || (async () => {}) });
    imported += page.importedRows;
    cursor = page.cursor;
    pages++;
    assert.ok(pages <= 20, "cursor must advance or complete");
  } while (cursor);
  return { imported, pages };
}

test("interrupción después del commit y ACK perdido: reanuda con cuenta/sesión intactas y sin duplicar", async t => {
  let loseAck = true;
  const f = fixture({ privateOptions: { afterBatch: async () => {
    if (loseAck) { loseAck = false; throw new Error("SYNTHETIC_ACK_LOST_AFTER_COMMIT"); }
  } } });
  t.after(() => f.close());
  const receipt = [];
  const beforeWrite = async rows => { receipt.push(...rows); };
  await assert.rejects(importD1ExportPage(f.source, f.targets, { rowLimit: 1, beforeWrite }), /SYNTHETIC_ACK_LOST_AFTER_COMMIT/);
  assert.equal(f.privateDb.raw.prepare('SELECT COUNT(*) n FROM "user"').get().n, 1, "target committed before the lost ACK");
  assert.equal(receipt.length, 1, "write-ahead receipt was saved before the target batch");
  const replay = await importD1ExportPage(f.source, f.targets, { cursor: null, rowLimit: 1, beforeWrite });
  assert.equal(replay.importedRows, 0, "identical replay is a no-op");
  assert.ok(replay.cursor);
  await importAll(f.source, f.targets, { cursor: replay.cursor, beforeWrite });
  assert.deepEqual({ ...f.privateDb.raw.prepare('SELECT id,name,email FROM "user"').get() },
    { id: "user-1", name: "Synthetic teacher", email: "teacher@example.invalid" });
  assert.deepEqual({ ...f.privateDb.raw.prepare("SELECT id,token,userId FROM session").get() },
    { id: "session-1", token: "private-session-token", userId: "user-1" });
  assert.equal(f.privateDb.raw.prepare("SELECT COUNT(*) n FROM account").get().n, 1);
  assert.equal(f.publicDb.raw.prepare("SELECT COUNT(*) n FROM publications").get().n, 1);
  assert.equal(f.publicDb.raw.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name IN ('user','session','account')").get().n, 0,
    "public store must not contain private identity/session tables");
  assert.equal((await reconcileD1Export(f.source, f.targets)).ok, true);
  const replayAll = await importAll(f.source, f.targets, { beforeWrite });
  assert.equal(replayAll.imported, 0);
});

test("agotamiento de presupuesto antes del primer batch deja ambos destinos intactos", async t => {
  const f = fixture();
  t.after(() => f.close());
  await assert.rejects(importD1ExportPage(f.source, f.targets, { rowLimit: 10, maxCumulativeRows: 0,
    maxCumulativeBytes: 1024 * 1024, beforeWrite: async () => {} }), /D1_EXPORT_CUMULATIVE_BUDGET_EXCEEDED/);
  assert.equal(f.privateDb.raw.prepare('SELECT COUNT(*) n FROM "user"').get().n, 0);
  assert.equal(f.publicDb.raw.prepare("SELECT COUNT(*) n FROM publications").get().n, 0);
});

test("replay concurrente idéntico no duplica; conflicto en la misma identidad aborta una copia", async () => {
  const makeBarrier = () => {
    let arrivals = 0, open;
    const barrier = new Promise(resolve => { open = resolve; });
    return async () => { if (++arrivals === 2) open(); await barrier; };
  };
  for (const conflicting of [false, true]) {
    const gate = makeBarrier();
    const f = fixture({ privateOptions: { beforeBatch: gate } });
    const contender = conflicting ? sourceExport({ userName: "Different value" }) : sourceExport();
    try {
      const options = { rowLimit: 1, beforeWrite: async () => {} };
      const results = await Promise.allSettled([
        importD1ExportPage(f.source, f.targets, options),
        importD1ExportPage(contender, f.targets, options),
      ]);
      assert.equal(f.privateDb.raw.prepare('SELECT COUNT(*) n FROM "user"').get().n, 1);
      if (conflicting) {
        assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
        assert.equal(results.filter(result => result.status === "rejected").length, 1);
        assert.match(results.find(result => result.status === "rejected").reason.message,
          /D1_EXPORT_CONCURRENT_CONFLICT_USER/);
      } else {
        assert.deepEqual(results.map(result => result.status), ["fulfilled", "fulfilled"]);
        assert.equal(f.privateDb.raw.prepare('SELECT name FROM "user"').get().name, "Synthetic teacher");
      }
    } finally { contender.close(); f.close(); }
  }
});

test("el gate de retorno bloquea escrituras posteriores sin reverse-sync y las conserva al sincronizar", async t => {
  const f = fixture();
  t.after(() => f.close());
  const receipt = [];
  await importAll(f.source, f.targets, { beforeWrite: async rows => { receipt.push(...rows); } });
  assert.equal((await reconcileD1Export(f.source, f.targets)).ok, true);
  const evidence = {
    schemaVersion: 1, direction: "turso-to-d1", authorityBefore: "turso", authorityAfter: "d1",
    preflight: { pairVerified: true, fresh: true, freePlanConfirmed: true, overagesDisabled: true, withinReservedBudget: true },
    approval: { humanApproved: true, authorityChangeApproved: true }, writers: { freezeAttestations: [freeze("before-export", freezeStart),
      freeze("before-reconciliation", freezeStart + 1_000)] },
    integrity: { countsMatch: true, hashesMatch: true, foreignKeysValid: true },
    sessions: { usersAccountsAndSessionsMatch: true, activeSessionProbePassed: true },
    migration: { complete: true, sourceFingerprintSha256: "b".repeat(64), snapshotFingerprintSha256: "b".repeat(64) },
    privacy: { publicStoreIsolated: true }, postCutoverWrites: { known: true, count: 0 },
  };

  // Simulate the Turso-authoritative interval. These changes do not exist in D1 yet.
  f.privateDb.raw.prepare('UPDATE "user" SET name=? WHERE id=?').run("Updated on Turso", "user-1");
  f.privateDb.raw.prepare("INSERT INTO session(id,token,userId,expiresAt) VALUES(?,?,?,?)")
    .run("session-2", "new-private-session", "user-1", "2099-02-01T00:00:00.000Z");
  f.publicDb.raw.prepare("UPDATE publications SET title=? WHERE id=?").run("Changed on Turso", "pub:1");
  evidence.postCutoverWrites.count = 3;
  assert.equal(evaluateD1TursoCutover(evidence).decision, "NO-GO");
  await assert.rejects(reconcileD1Export(f.source, f.targets), /D1_EXPORT_RECONCILIATION_MISMATCH/);
  assert.equal(f.privateDb.raw.prepare("SELECT COUNT(*) n FROM session").get().n, 2,
    "the newer session remains in the authoritative Turso store while return is blocked");

  // Local reverse-sync, then exact reconciliation. The target writes survive switching authority.
  f.source.prepare('UPDATE "user" SET name=? WHERE id=?').run("Updated on Turso", "user-1");
  f.source.prepare("INSERT INTO session(id,token,userId,expiresAt) VALUES(?,?,?,?)")
    .run("session-2", "new-private-session", "user-1", "2099-02-01T00:00:00.000Z");
  f.source.prepare("UPDATE publications SET title=? WHERE id=?").run("Changed on Turso", "pub:1");
  assert.equal((await reconcileD1Export(f.source, f.targets)).ok, true);
  evidence.integrity.hashesMatch = true;
  evidence.reverseSync = { complete: true, conflictFree: true, hashesMatch: true, sessionsMatch: true };
  evidence.writers.freezeAttestations[1].stage = "before-reverse-reconciliation";
  assert.equal(evaluateD1TursoCutover(evidence).decision, "GO");
  assert.equal(f.source.prepare("SELECT COUNT(*) n FROM session").get().n, 2);
  assert.equal(f.source.prepare("SELECT name FROM \"user\" WHERE id='user-1'").get().name, "Updated on Turso");
  assert.equal(f.source.prepare("SELECT title FROM publications WHERE id='pub:1'").get().title, "Changed on Turso");
  assert.ok(receipt.length > 0);
});
