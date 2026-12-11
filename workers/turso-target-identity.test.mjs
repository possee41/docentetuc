import assert from "node:assert/strict";
import test from "node:test";
import { TURSO_PRODUCTION_TARGETS as targets, verifyTursoProductionTargets } from "./turso-target-identity.mjs";

const token = id => `x.${Buffer.from(JSON.stringify({ id })).toString("base64url")}.x`;
const settings = () => ({
  platformToken: "synthetic",
  private: { url: `libsql://${targets.private.host}`, token: token(targets.private.id) },
  public: { url: `libsql://${targets.public.host}`, token: token(targets.public.id) },
});
function fixture(change = () => {}) {
  let opened = 0;
  return {
    get opened() { return opened; },
    fetcher: async url => {
      const t = url.endsWith(targets.private.name) ? targets.private : targets.public;
      const db = { Name: t.name, DbId: t.id, Hostname: t.host, archived: false, block_reads: false, block_writes: false };
      change(db);
      return { ok: true, json: async () => ({ database: db }) };
    },
    createClient: () => { opened++; return { execute: async () => ({ rows: [{ probe: 1 }] }), close() {} }; },
  };
}

test("verifica UUID y host en plano de control y autentica SQL en ambas bases", async () => {
  const f = fixture();
  assert.equal((await verifyTursoProductionTargets(settings(), f)).verified, true);
  assert.equal(f.opened, 2);
});
test("rechaza identidad D1, bases intercambiadas y metadatos incompletos", async () => {
  const s = settings(); s.private.token = s.public.token;
  await assert.rejects(verifyTursoProductionTargets(s, fixture()), /CONFIG_MISMATCH/);
  for (const change of [
    db => { db.DbId = "baaf5886-0123-4948-96da-aa7106424549"; },
    db => { db.Hostname = "wrong.invalid"; },
    db => { delete db.block_reads; },
    db => { db.block_writes = true; },
  ]) {
    const f = fixture(change);
    await assert.rejects(verifyTursoProductionTargets(settings(), f), /METADATA_MISMATCH/);
    assert.equal(f.opened, 0);
  }
});
test("rechaza error de autenticación SQL y cierra el cliente", async () => {
  const f = fixture();
  let closed = false;
  f.createClient = () => ({
    execute: async () => { throw new Error("unauthorized"); },
    close: () => { closed = true; },
  });
  await assert.rejects(verifyTursoProductionTargets(settings(), f), /SQL_UNAVAILABLE/);
  assert.equal(closed, true);
});
