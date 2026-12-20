import assert from "node:assert/strict";
import test from "node:test";
import { createTursoPublicDatabase, isTursoPublicOwner, publicCatalogPayloadIsSafe, withTursoPublicOwner } from "./turso-public-owner.mjs";

test("el owner D1 es la opción por defecto y no abre clientes remotos", async () => {
  const DB = { sentinel: true };
  const result = await withTursoPublicOwner({ DB }, "SIME", db => db);
  assert.equal(result, DB);
  assert.equal(isTursoPublicOwner({ DB }, "SIME"), false);
});

test("el modo independiente nunca cae silenciosamente al escritor D1", async () => {
  let d1Used = false;
  const DB = { prepare() { d1Used = true; throw new Error("D1 must not be touched"); } };
  await assert.rejects(withTursoPublicOwner({ AUTH_DATABASE_BACKEND: "turso", DB }, "SIME", () => {}),
    /TURSO_PUBLIC_OWNER_REQUIRED/);
  assert.equal(d1Used, false);
});

test("la selección de propietario valida fuente y falla cerrado si falta su presupuesto", async () => {
  const env = { TURSO_PUBLIC_OWNER_ENABLED: "true", TURSO_PUBLIC_OWNER_SOURCES: "SIME", TURSO_DATABASE_URL: "libsql://db.invalid",
    TURSO_SYNC_AUTH_TOKEN: "secret", TURSO_PLATFORM_READ_TOKEN: "platform" };
  let clients = 0;
  await assert.rejects(withTursoPublicOwner(env, "SIME", () => {}, {
    checkResourceBudget: async () => ({ ok: false, reason: "USAGE_HEADROOM_LOW" }),
    createClient: () => { clients++; throw new Error("must not connect"); },
  }), /TURSO_PUBLIC_OWNER_BUDGET_BLOCKED:USAGE_HEADROOM_LOW/);
  assert.equal(clients, 0);
  assert.throws(() => isTursoPublicOwner(env, "not-a-source"), /SOURCE_INVALID/);
});

test("el propietario Turso serializa importadores con el lease compartido y lo libera", async () => {
  const statements=[]; let closed=false;
  const client={async execute(statement){statements.push(statement);return{rows:statement.sql.includes("RETURNING owner")?[{owner:"owner"}]:[],rowsAffected:1,rowsWritten:1};},
    async batch(batch){statements.push(...batch);return batch.map(()=>({rows:[],rowsAffected:1,rowsWritten:1}));},close(){closed=true;}};
  const env={TURSO_PUBLIC_OWNER_ENABLED:"true",TURSO_PUBLIC_OWNER_SOURCES:"SIME",TURSO_DATABASE_URL:"libsql://db.invalid",TURSO_SYNC_AUTH_TOKEN:"write",TURSO_PLATFORM_READ_TOKEN:"read"};
  const result=await withTursoPublicOwner(env,"SIME",async db=>{
    await db.prepare("UPDATE sync_state SET sync_status='OK' WHERE source=?").bind("SIME").run();return "written";
  },{checkResourceBudget:async()=>({ok:true}),createClient:()=>client,now:()=>1000,randomUUID:()=>"owner"});
  assert.equal(result,"written");assert.equal(closed,true);assert.equal(statements.length,3);
  assert.match(statements[0].sql,/turso_catalog_sync_lock/);assert.match(statements[2].sql,/SET owner='',lease_until=0/);
});

test("el adaptador Turso admite SQL público y rechaza tablas privadas", async () => {
  const calls = [];
  const client = { async execute(statement) { calls.push(statement); return { rows: [{ id: "sime:1" }], rowsAffected: 1, rowsRead: 1 }; },
    async batch(statements) { calls.push(...statements); return statements.map(() => ({ rows: [], rowsAffected: 1, rowsRead: 0 })); }, close() {} };
  const db = createTursoPublicDatabase(client);
  const selected = await db.prepare("SELECT id FROM publications WHERE id=?").bind("sime:1").all();
  assert.equal(selected.results[0].id, "sime:1");
  assert.equal(selected.meta.rows_read, 1);
  assert.throws(() => db.prepare("SELECT user_id FROM saved_publications"), /TABLE_FORBIDDEN/);
  assert.throws(() => db.prepare("SELECT 1"), /TABLE_FORBIDDEN/);
  await assert.rejects(db.batch([{ sql: "DELETE FROM accounts", args: [] }]), /TABLE_FORBIDDEN/);
  assert.equal(publicCatalogPayloadIsSafe({ id: "sime:1", metadata: "{}", title: "Vacante" }), true);
  assert.equal(publicCatalogPayloadIsSafe({ id: "sime:1", metadata: JSON.stringify({ official: { facts: { designation: { value: "2026-12-02" } } } }) }), true);
  assert.equal(publicCatalogPayloadIsSafe({ id: "sime:2", metadata: JSON.stringify({ profile: { email: "x@example.test" } }) }), false);
});
