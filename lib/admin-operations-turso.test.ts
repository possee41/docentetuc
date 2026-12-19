import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// Local libSQL native bindings in @libsql/client 0.18 keep Windows file handles
// open until process exit, making temp backup cleanup fail with EPERM. These
// tests exercise the SQL migrations; node:sqlite uses the same SQLite engine
// and releases handles synchronously, while remote libSQL compatibility stays
// covered by the Turso schema/outbox suites.
function createClient(config: { url: string }) {
  const file = config.url.replace(/^file:/, "");
  const db = new DatabaseSync(file);
  let closed = false;
  const params = (args: unknown[] | undefined) => (args || []).map(value => value === undefined ? null : value) as never[];
  return {
    async execute(input: string | { sql: string; args?: unknown[] }, args?: unknown[]) {
      const sql = typeof input === "string" ? input : input.sql;
      const values = params(typeof input === "string" ? args : input.args);
      const statement = db.prepare(sql);
      if (/^\s*(?:SELECT|WITH|EXPLAIN)\b/i.test(sql) || /^\s*PRAGMA\b/i.test(sql) && !sql.includes("=")) {
        return { rows: statement.all(...values) as Record<string, unknown>[] };
      }
      statement.run(...values);
      return { rows: [] as Record<string, unknown>[] };
    },
    async executeMultiple(sql: string) { db.exec(sql); return { rows: [] }; },
    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}

const migration40 = readFileSync(new URL("../migrations/0040_admin_operations.sql", import.meta.url), "utf8");
const migration41 = readFileSync(new URL("../migrations/0041_admin_automation_lock.sql", import.meta.url), "utf8");
const privateBaseMigrations = ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql",
  "0004_private_runtime_state.sql", "0005_d1_migration_control.sql"]
  .map((name) => readFileSync(new URL(`../turso/private-migrations/${name}`, import.meta.url), "utf8"));
const privateAdminMigration = readFileSync(new URL("../turso/private-migrations/0006_admin_operations.sql", import.meta.url), "utf8");
const ADMIN = "550e8400-e29b-41d4-a716-446655440000";

async function apply(client: ReturnType<typeof createClient>, extraMigration = "") {
  await client.executeMultiple(`CREATE TABLE IF NOT EXISTS "user"(id TEXT PRIMARY KEY NOT NULL, name TEXT);`);
  await client.executeMultiple(migration40);
  await client.executeMultiple(migration41);
  if (extraMigration) await client.executeMultiple(extraMigration);
}

test("admin_operations es compatible con libSQL/Turso: columnas, checks, idempotencia y bloqueo parcial", async () => {
  const directory = mkdtempSync(join(tmpdir(), "dt-admin-turso-"));
  const client = createClient({ url: `file:${join(directory, "private.db")}` });
  try {
    await client.execute("PRAGMA foreign_keys=ON");
    await apply(client);
    // Reaplicar es seguro e idempotente.
    await apply(client);
    const columns = (await client.execute("PRAGMA table_info(admin_operations)")).rows.map((row) => String(row.name));
    assert.deepEqual(columns, ["id", "kind", "target", "summary", "status", "resolved", "idempotency_key", "result_json", "actor_user_id", "created_at", "completed_at"]);
    const tableSql = String((await client.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='admin_operations'")).rows[0]?.sql || "");
    for (const fragment of ["CHECK(status IN", "CHECK(resolved IN", "CHECK(length(result_json) <= 16000)", 'REFERENCES "user"(id) ON DELETE SET NULL']) assert.ok(tableSql.includes(fragment), fragment);
    const indexes = (await client.execute("PRAGMA index_list(admin_operations)")).rows.map((row) => String(row.name));
    assert.ok(indexes.includes("idx_admin_operations_idempotency"));
    assert.ok(indexes.includes("idx_admin_operations_active_automation"));
    await client.execute({ sql: 'INSERT INTO "user" VALUES(?, ?)', args: [ADMIN, "Admin"] });
    // Operación completada + nueva operación activa de la misma automatización.
    await client.execute({ sql: `INSERT INTO admin_operations(id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at,completed_at)
      VALUES('done-1','trigger_automation_sync','automation:news','ok','success',0,'key-done-1','{}',?,?,?)`, args: [ADMIN, "2026-12-15T10:00:00Z", "2026-12-15T10:01:00Z"] });
    await client.execute({ sql: `INSERT INTO admin_operations(id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at)
      VALUES('run-1','trigger_automation_sync','automation:news','en curso','running',0,NULL,'{}',?,?)`, args: [ADMIN, "2026-12-15T10:02:00Z"] });
    await assert.rejects(client.execute({ sql: `INSERT INTO admin_operations(id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at)
      VALUES('run-2','retry_automation','automation:news','en curso','running',0,NULL,'{}',?,?)`, args: [ADMIN, "2026-12-15T10:03:00Z"] }), /UNIQUE/);
    // Un diagnóstico activo sobre el mismo target no queda cubierto por el índice parcial.
    await client.execute({ sql: `INSERT INTO admin_operations(id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at)
      VALUES('diag-run','run_diagnostics','automation:news','en curso','running',0,NULL,'{}',?,?)`, args: [ADMIN, "2026-12-15T10:03:00Z"] });
    // Idempotencia: misma clave no nula se rechaza; varias claves nulas se permiten.
    await assert.rejects(client.execute({ sql: `INSERT INTO admin_operations(id,kind,target,summary,status,resolved,idempotency_key,result_json,created_at)
      VALUES('dup-key','run_diagnostics','sistema','x','success',0,'key-done-1','{}','2026-12-15T10:04:00Z')` }), /UNIQUE/);
    await client.execute(`INSERT INTO admin_operations(id,kind,target,summary,status,resolved,idempotency_key,result_json,created_at) VALUES('null-key-1','run_diagnostics','sistema','x','success',0,NULL,'{}','2026-12-15T10:04:00Z')`);
    await client.execute(`INSERT INTO admin_operations(id,kind,target,summary,status,resolved,idempotency_key,result_json,created_at) VALUES('null-key-2','run_diagnostics','sistema','x','success',0,NULL,'{}','2026-12-15T10:04:00Z')`);
    // Checks de integridad.
    await assert.rejects(client.execute({ sql: `INSERT INTO admin_operations(id,kind,target,summary,status,resolved,result_json,created_at) VALUES('bad-status','run_diagnostics','s','x','invented',0,'{}','2026-12-15T10:04:00Z')` }), /CHECK/);
    await assert.rejects(client.execute({ sql: `INSERT INTO admin_operations(id,kind,target,summary,status,resolved,result_json,created_at) VALUES('too-big','run_diagnostics','s','x','success',0,?,'2026-12-15T10:04:00Z')`, args: [JSON.stringify({ payload: "x".repeat(17000) })] }), /CHECK|constraint/i);
    // Al eliminar la cuenta, la auditoría permanece y solo se anula el actor.
    await client.execute("DELETE FROM \"user\" WHERE id=?", [ADMIN]);
    const actor = (await client.execute("SELECT actor_user_id FROM admin_operations WHERE id='done-1'")).rows[0]?.actor_user_id;
    assert.equal(actor, null);
    assert.equal(Number((await client.execute("SELECT COUNT(*) AS n FROM admin_operations")).rows[0]?.n), 5);
  } finally { client.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("migración aditiva preserva datos y permite procedimiento de recuperación sin tocar otras tablas", async () => {
  const directory = mkdtempSync(join(tmpdir(), "dt-admin-turso-recovery-"));
  const file = join(directory, "private.db");
  const client = createClient({ url: `file:${file}` });
  try {
    await client.executeMultiple(`PRAGMA foreign_keys=ON;
      CREATE TABLE notifications(id INTEGER PRIMARY KEY, title TEXT);
      INSERT INTO notifications VALUES(1,'aviso existente');`);
    const backup = join(directory, "private.backup.db");
    copyFileSync(file, backup);
    await apply(client);
    assert.equal(Number((await client.execute("SELECT COUNT(*) AS n FROM notifications")).rows[0]?.n), 1);
    await client.execute({ sql: `INSERT INTO admin_operations(id,kind,target,summary,status,result_json,created_at) VALUES('op-1','run_diagnostics','sistema','ok','success','{}','2026-12-15T10:00:00Z')` });
    // Procedimiento de recuperación documentado: las migraciones son aditivas; revertir solo
    // requiere retirar el índice y la tabla nueva, preservando el resto de las tablas.
    await client.executeMultiple(`DROP INDEX IF EXISTS idx_admin_operations_active_automation;
      DROP INDEX IF EXISTS idx_admin_operations_idempotency;
      DROP INDEX IF EXISTS idx_admin_operations_created;
      DROP TABLE IF EXISTS admin_operations;`);
    assert.equal(Number((await client.execute("SELECT COUNT(*) AS n FROM notifications")).rows[0]?.n), 1);
    assert.equal(String((await client.execute("SELECT title FROM notifications WHERE id=1")).rows[0]?.title), "aviso existente");
    const restored = createClient({ url: `file:${backup}` });
    try {
      assert.equal(Number((await restored.execute("SELECT COUNT(*) AS n FROM notifications")).rows[0]?.n), 1);
    } finally { restored.close(); }
  } finally { client.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("0006 se aplica de forma aditiva sobre un privado Turso ya inicializado (0001..0005), preserva datos y permite rollback y respaldo", async () => {
  const directory = mkdtempSync(join(tmpdir(), "dt-private-admin-0006-"));
  const file = join(directory, "private.db");
  const backup = join(directory, "private.backup.db");
  let client = createClient({ url: `file:${file}` });
  let restored: ReturnType<typeof createClient> | null = null;
  try {
    await client.execute("PRAGMA foreign_keys=ON");
    for (const sql of privateBaseMigrations) await client.executeMultiple(sql);
    // Simula el estado real previo a la candidata: tablas 0001..0005 sin admin_operations.
    const hasAdminBefore = (await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='admin_operations'")).rows.length;
    assert.equal(hasAdminBefore, 0);
    await client.execute({ sql: 'INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
      args: [ADMIN, "Admin", "admin@example.invalid", 1, "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z"] });
    await client.execute({ sql: "INSERT INTO notifications(user_id,publication_id,type) VALUES(?,?,?)", args: [ADMIN, "pub-1", "test"] });
    await client.execute("UPDATE news_automation_control SET auto_publish_enabled=1, updated_at='2026-12-15T11:03:19.436Z' WHERE id=1");
    const beforeUserSql = String((await client.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='user'")).rows[0]?.sql || "");
    const beforeTables = (await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).rows.map((row) => String(row.name));
    await client.close();
    copyFileSync(file, backup);

    client = createClient({ url: `file:${file}` });
    await client.execute("PRAGMA foreign_keys=ON");
    await client.executeMultiple(privateAdminMigration);
    await client.executeMultiple(privateAdminMigration); // idempotente
    assert.equal(String((await client.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='user'")).rows[0]?.sql || ""), beforeUserSql);
    const afterTables = (await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")).rows.map((row) => String(row.name));
    assert.deepEqual(afterTables, [...beforeTables, "admin_operations"].sort());
    assert.equal(Number((await client.execute("SELECT COUNT(*) AS n FROM notifications")).rows[0]?.n), 1);
    assert.equal(Number((await client.execute("SELECT auto_publish_enabled FROM news_automation_control WHERE id=1")).rows[0]?.auto_publish_enabled), 1, "no altera la publicación automática real");
    const indexes = (await client.execute("PRAGMA index_list(admin_operations)")).rows.map((row) => String(row.name));
    assert.ok(indexes.includes("idx_admin_operations_idempotency"));
    assert.ok(indexes.includes("idx_admin_operations_created"));
    assert.ok(indexes.includes("idx_admin_operations_active_automation"));
    await client.execute({ sql: `INSERT INTO admin_operations(id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at)
      VALUES('priv-run-1','trigger_automation_sync','automation:news','en curso','running',0,'private-key-1','{}',?, '2026-12-15T10:00:00Z')`, args: [ADMIN] });
    await assert.rejects(client.execute({ sql: `INSERT INTO admin_operations(id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at)
      VALUES('priv-run-2','retry_automation','automation:news','en curso','running',0,'private-key-2','{}',?, '2026-12-15T10:01:00Z')`, args: [ADMIN] }), /UNIQUE/);
    await client.execute("DELETE FROM \"user\" WHERE id=?", [ADMIN]);
    assert.equal((await client.execute("SELECT actor_user_id FROM admin_operations WHERE id='priv-run-1'")).rows[0]?.actor_user_id, null);

    // Rollback selectivo: retirar solo la tabla/índices de 0006, conservando todo lo demás.
    await client.executeMultiple(`DROP INDEX IF EXISTS idx_admin_operations_active_automation;
      DROP INDEX IF EXISTS idx_admin_operations_idempotency;
      DROP INDEX IF EXISTS idx_admin_operations_created;
      DROP TABLE IF EXISTS admin_operations;`);
    assert.equal(Number((await client.execute("SELECT COUNT(*) AS n FROM notifications")).rows[0]?.n), 1);
    assert.equal(Number((await client.execute("SELECT auto_publish_enabled FROM news_automation_control WHERE id=1")).rows[0]?.auto_publish_enabled), 1);
    assert.equal((await client.execute("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_admin_operations_%'")).rows.length, 0);
    await client.close();

    restored = createClient({ url: `file:${backup}` });
    assert.equal(Number((await restored.execute("SELECT COUNT(*) AS n FROM notifications")).rows[0]?.n), 1);
    assert.equal(Number((await restored.execute("SELECT auto_publish_enabled FROM news_automation_control WHERE id=1")).rows[0]?.auto_publish_enabled), 1);
    assert.equal((await restored.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='admin_operations'")).rows.length, 0);
    await restored.close(); restored = null;
  } finally {
    try { client.close(); } catch { /* ya cerrado */ }
    try { restored?.close(); } catch { /* ya cerrado */ }
    rmSync(directory, { recursive: true, force: true });
  }
});
