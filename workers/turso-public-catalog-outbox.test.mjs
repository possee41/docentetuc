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
  const calls = { client: [], deletedThrough: null, deletedIds: null, outboxQuery: "", closed: false };
  const client = {
    async execute(statement) { calls.client.push(statement); return { rows: statement.sql.startsWith("UPDATE") && statement.sql.includes("RETURNING") ? [{ owner: "owner" }] : [] }; },
    async batch(statements) { calls.client.push(...statements); },
    close() { calls.closed = true; },
  };
  const DB = { prepare(sql) {
    return { async all() { calls.outboxQuery = sql; return { results: events, meta: { rows_read: events.length } }; },
      bind(...ids) { return { async run() { if (failAck) throw new Error("synthetic D1 ack failure"); calls.deletedIds = ids; calls.deletedThrough = ids[0]; return { meta: { rows_written: events.length } }; } }; } };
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
  assert.equal(result.byType.publication.upserts, 1);
  assert.ok(fixture.calls.client.some(item => item.sql?.startsWith("INSERT INTO publications")));
  assert.equal(fixture.calls.deletedThrough, 1);
  assert.equal(fixture.calls.closed, true);
});

test("el freeze operativo pausa el outbox sin abrir conexiones ni leer D1", async () => {
  let touched = false;
  const result = await syncPublicCatalogOutbox({ DOCENTETUC_MAINTENANCE_MODE: "true", TURSO_OUTBOX_SYNC_ENABLED: "true" }, {
    checkResourceBudget: async () => { touched = true; return budget(); }, createClient: () => { touched = true; return {}; },
  });
  assert.deepEqual(result, { status: "maintenance" });
  assert.equal(touched, false);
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

test("el consumidor aplica Noticias y estado de fuentes mediante su esquema público", async () => {
  const news = { id: "news:1", origin_publication_id: null, status: "published", editorial_title: "Historia pública",
    editorial_summary: "Resumen", editorial_body: null, topic: "educación", relevance: "informativa", featured: 0,
    valid_from: null, valid_until: null, published_at: "2026-12-02", replaced_by_news_id: null, hero_image_url: null,
    hero_image_alt: null, hero_image_credit: null, hero_image_source_url: null, hero_image_rights_note: null,
    hero_image_rights_url: null, created_at: "2026-12-02", updated_at: "2026-12-02" };
  const health = { source: "SIME", synced_at: "2026-12-02", last_attempt_at: "2026-12-02",
    last_successful_sync_at: "2026-12-02", sync_status: "OK" };
  const fixture = setup([
    { id: 10, entity_type: "news_item", entity_id: news.id, operation: "upsert", payload_json: JSON.stringify(news) },
    { id: 11, entity_type: "sync_state", entity_id: health.source, operation: "upsert", payload_json: JSON.stringify(health) },
  ]);
  const result = await syncPublicCatalogOutbox(env(fixture.DB), { checkResourceBudget: budget, createClient: () => fixture.client,
    now: () => 1_000, randomUUID: () => "owner" });
  assert.equal(result.status, "ok");
  assert.equal(result.byType.news_item.upserts, 1);
  assert.equal(result.byType.sync_state.upserts, 1);
  assert.ok(fixture.calls.client.some(item => item.sql?.startsWith("INSERT INTO news_items")));
  assert.ok(fixture.calls.client.some(item => item.sql?.startsWith("INSERT INTO sync_state")));
  assert.equal(fixture.calls.deletedThrough, 11);
});

test("el consumidor publica el checkpoint reducido de FDCI sin cursor ni errores internos", async () => {
  const checkpoint = { id: 1, revision: 5, cycle: 2, last_cycle_status: "OK", last_completed_at: "2026-12-02T12:00:00Z" };
  const fixture = setup([{ id: 12, entity_type: "fdci_checkpoint", entity_id: "1", operation: "upsert", payload_json: JSON.stringify(checkpoint) }]);
  const result = await syncPublicCatalogOutbox(env(fixture.DB), { checkResourceBudget: budget, createClient: () => fixture.client,
    now: () => 1_000, randomUUID: () => "owner" });
  assert.equal(result.status, "ok");
  assert.ok(fixture.calls.client.some(item => item.sql?.startsWith("INSERT INTO fdci_import_checkpoint_public")));
  assert.doesNotMatch(JSON.stringify(fixture.calls.client), /after_key|upper_key|last_error_code|failures/i);
});

test("el outbox de Noticias publica estado reducido y rechaza fuentes malformadas", async () => {
  const status = { id: 1, last_attempt_at: "2026-12-04T10:00:00Z", last_successful_at: "2026-12-04T10:00:00Z",
    status: "success", sources_json: JSON.stringify([{ key: "ministry", status: "OK", articles: 2,
      latestPublishedAt: "2026-12-04T09:00:00Z", errorType: null }]), pending_candidates: 3, updated_at: "2026-12-04T10:00:00Z" };
  const fixture = setup([{ id: 15, entity_type: "news_sync_status", entity_id: "1", operation: "upsert", payload_json: JSON.stringify(status) }]);
  const result = await syncPublicCatalogOutbox({ ...env(fixture.DB), TURSO_OUTBOX_SCOPE: "news" }, {
    checkResourceBudget: budget, createClient: () => fixture.client, now: () => 1_000, randomUUID: () => "owner" });
  assert.equal(result.status, "ok");
  assert.ok(fixture.calls.outboxQuery.includes("'news_sync_status'"));
  assert.ok(fixture.calls.client.some(statement => statement.sql?.startsWith("INSERT INTO news_sync_status")));
  const bad = { ...status, sources_json: JSON.stringify([{ ...JSON.parse(status.sources_json)[0], errorType: "private message" }]) };
  const unsafe = setup([{ id: 16, entity_type: "news_sync_status", entity_id: "1", operation: "upsert", payload_json: JSON.stringify(bad) }]);
  await assert.rejects(syncPublicCatalogOutbox({ ...env(unsafe.DB), TURSO_OUTBOX_SCOPE: "news" }, {
    checkResourceBudget: budget, createClient: () => unsafe.client, now: () => 1_000, randomUUID: () => "owner" }),
  /TURSO_OUTBOX_NEWS_STATUS_INVALID/);
  assert.equal(unsafe.calls.client.some(statement => statement.sql?.startsWith("INSERT INTO news_sync_status")), false);
});

test("el modo Noticias conserva eventos de otros catálogos y confirma solo sus propios IDs", async () => {
  const news = { id: "news:2", origin_publication_id: null, status: "published", editorial_title: "Pública",
    editorial_summary: "", editorial_body: null, topic: null, relevance: "informativa", featured: 0,
    valid_from: null, valid_until: null, published_at: "2026-12-04", replaced_by_news_id: null,
    hero_image_url: null, hero_image_alt: null, hero_image_credit: null, hero_image_source_url: null,
    hero_image_rights_note: null, hero_image_rights_url: null, created_at: "2026-12-04", updated_at: "2026-12-04" };
  const fixture = setup([{ id: 7, entity_type: "news_item", entity_id: news.id, operation: "upsert", payload_json: JSON.stringify(news) }]);
  const result = await syncPublicCatalogOutbox({ ...env(fixture.DB), TURSO_OUTBOX_SCOPE: "news" }, {
    checkResourceBudget: budget, createClient: () => fixture.client, now: () => 1_000, randomUUID: () => "owner" });
  assert.equal(result.status, "ok");
  assert.match(fixture.calls.outboxQuery, /WHERE entity_type IN \('news_item','news_source','news_sync_status'\)/);
  assert.ok(fixture.calls.client.some(statement => statement.sql?.startsWith("INSERT INTO news_items")));
  assert.deepEqual(fixture.calls.deletedIds, [7]);
});

test("el modo privado lee el outbox Turso sin D1 y mantiene el límite aunque Turso no exponga filas físicas", async () => {
  const news = { id: "news:private", origin_publication_id: null, status: "published", editorial_title: "Pública",
    editorial_summary: "", editorial_body: null, topic: null, relevance: "informativa", featured: 0,
    valid_from: null, valid_until: null, published_at: "2026-12-04", replaced_by_news_id: null,
    hero_image_url: null, hero_image_alt: null, hero_image_credit: null, hero_image_source_url: null,
    hero_image_rights_note: null, hero_image_rights_url: null, created_at: "2026-12-04", updated_at: "2026-12-04" };
  const calls = { target: [], source: [], closed: 0 };
  const target = { async execute(statement) { calls.target.push(statement); return { rows: statement.sql.includes("RETURNING") ? [{ owner: "owner" }] : [] }; },
    async batch(statements) { calls.target.push(...statements); }, close() { calls.closed++; } };
  const source = { async execute(statement) { calls.source.push(statement);
    if (statement.sql.startsWith("SELECT")) return { rows: [{ id: 8, entity_type: "news_item", entity_id: news.id,
      operation: "upsert", payload_json: JSON.stringify(news) }] }; return { rowsAffected: 1 }; }, close() { calls.closed++; } };
  const result = await syncPublicCatalogOutbox({ TURSO_OUTBOX_SYNC_ENABLED: "true", TURSO_OUTBOX_SCOPE: "news",
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "private", TURSO_DATABASE_URL: "libsql://public.synthetic.invalid",
    TURSO_SYNC_AUTH_TOKEN: "write", TURSO_PLATFORM_READ_TOKEN: "read" }, {
    checkResourceBudget: budget, createClient: ({ url }) => url.includes("private") ? source : target,
    now: () => 1_000, randomUUID: () => "owner" });
  assert.equal(result.status, "ok");
  assert.equal(result.source, "turso_private");
  assert.equal(result.sourceRowsRead, null);
  assert.equal(result.sourcePhysicalReadAvailable, false);
  assert.ok(calls.target.some(statement => statement.sql?.startsWith("INSERT INTO news_items")));
  assert.ok(calls.source[0].sql.includes("LIMIT 100"));
  assert.equal(calls.source[1].sql.startsWith("DELETE FROM turso_public_catalog_outbox"), true);
  assert.equal(calls.closed, 2);
});
