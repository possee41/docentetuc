import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createClient } from "@libsql/client";

const migration40 = readFileSync(new URL("../migrations/0040_admin_operations.sql", import.meta.url), "utf8");
const migration41 = readFileSync(new URL("../migrations/0041_admin_automation_lock.sql", import.meta.url), "utf8");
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
