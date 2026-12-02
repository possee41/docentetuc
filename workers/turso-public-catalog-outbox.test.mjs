import assert from "node:assert/strict";
import test from "node:test";
import { syncPublicCatalogOutbox } from "./turso-public-catalog-outbox.mjs";

const row = { id: "sime:1", source: "SIME", external_id: "1", kind: "vacante", category: "SIME", title: "Vacante sintética",
  summary: "", level: "", area: "", junta: "", location: "", shift: "", character: "", starts_at: null, ends_at: null,
  status: "OPEN", official_url: "https://sime.educaciontuc.gov.ar/1", content_hash: "a".repeat(64), source_updated_at: null,
  first_seen_at: "2026-12-02", updated_at: "2026-12-02", metadata: "{}", circuit: "UNKNOWN", source_circuit_raw: "",
  circuit_inference_source: "unknown", last_seen_at: "2026-12-02", last_changed_at: "2026-12-02", source_published_at: null,
  registration_open_at: null, registration_close_at: null, expires_at: null, source_status: "OPEN", normalized_status: "ACTIVE",
  removed_at: null, circuit_confidence: 0 };

function setup(events, { failAck = false } = {}) {
  const calls = { client: [], deletedThrough: null, closed: false };
  const client = {
    async execute(statement) { calls.client.push(statement); return { rows: statement.sql.startsWith("UPDATE") && statement.sql.includes("RETURNING") ? [{ owner: "owner" }] : [] }; },
    async batch(statements) { calls.client.push(...statements); },
    close() { calls.closed = true; },
  };
  const DB = { prepare(sql) {
    return { async all() { return { results: events, meta: { rows_read: events.length } }; },
      bind(id) { return { async run() { if (failAck) throw new Error("synthetic D1 ack failure"); calls.deletedThrough = id; return { meta: { rows_written: events.length } }; } }; } };
  } };
  return { calls, client, DB };
}

const budget = async () => ({ ok: true, plan: "free", overages: false });
const env = DB => ({ TURSO_OUTBOX_SYNC_ENABLED: "true", TURSO_DATABASE_URL: "libsql://synthetic.invalid", TURSO_SYNC_AUTH_TOKEN: "test",
  TURSO_PLATFORM_READ_TOKEN: "test", DB });

test("outbox aplica upsert idempotente antes de confirmar los IDs estables en D1", async () => {
  const fixture = setup([{ id: 1, entity_type: "publication", entity_id: row.id, operation: "upsert", payload_json: JSON.stringify(row) }]);
  const result = await syncPublicCatalogOutbox(env(fixture.DB), { checkResourceBudget: budget, createClient: () => fixture.client,
    now: () => 1_000, randomUUID: () => "owner" });
  assert.equal(result.status, "ok");
  assert.equal(result.events, 1);
  assert.ok(fixture.calls.client.some(item => item.sql?.startsWith("INSERT INTO publications")));
  assert.equal(fixture.calls.deletedThrough, 1);
  assert.equal(fixture.calls.closed, true);
});

test("si falla el acuse D1, el evento permanece reintentable y el cliente se cierra", async () => {
  const fixture = setup([{ id: 9, entity_type: "publication", entity_id: row.id, operation: "delete", payload_json: null }], { failAck: true });
  await assert.rejects(syncPublicCatalogOutbox(env(fixture.DB), { checkResourceBudget: budget, createClient: () => fixture.client,
    now: () => 1_000, randomUUID: () => "owner" }), /synthetic D1 ack failure/);
  assert.ok(fixture.calls.client.some(item => item.sql === "DELETE FROM publications WHERE id=?"));
  assert.equal(fixture.calls.deletedThrough, null);
  assert.equal(fixture.calls.closed, true);
});

test("la guarda de recursos impide leer el outbox o abrir el cliente Turso", async () => {
  const fixture = setup([]);
  const result = await syncPublicCatalogOutbox(env(fixture.DB), { checkResourceBudget: async () => ({ ok: false, reason: "USAGE_HEADROOM_LOW" }),
    createClient: () => { throw new Error("must not create client"); } });
  assert.deepEqual(result, { status: "resource_budget", reason: "USAGE_HEADROOM_LOW" });
  assert.equal(fixture.calls.client.length, 0);
});

test("datos privados en el evento detienen la réplica antes de escribir Turso", async () => {
  const unsafe = { ...row, metadata: JSON.stringify({ email: "teacher@example.invalid" }) };
  const fixture = setup([{ id: 2, entity_type: "publication", entity_id: row.id, operation: "upsert", payload_json: JSON.stringify(unsafe) }]);
  await assert.rejects(syncPublicCatalogOutbox(env(fixture.DB), { checkResourceBudget: budget, createClient: () => fixture.client,
    now: () => 1_000, randomUUID: () => "owner" }), /TURSO_OUTBOX_SENSITIVE_FIELD/);
  assert.equal(fixture.calls.client.some(item => item.sql?.startsWith("INSERT INTO publications")), false);
  assert.equal(fixture.calls.deletedThrough, null);
});
