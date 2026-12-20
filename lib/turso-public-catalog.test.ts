import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { getPublicApp } from "./public-app.ts";
import { getPublicReadDatabase, TURSO_PUBLIC_APP_QUERY, validateTursoSettings } from "./turso-public-catalog.ts";
import { validatePayload } from "../scripts/initialize-turso-public-catalog.mjs";
import { syncPublicCatalog } from "../workers/turso-public-catalog-sync.mjs";
import { checkTursoFreeResourceBudget } from "../workers/turso-resource-budget.mjs";

const publicRow = (overrides: Record<string, unknown> = {}) => ({
  id: "fixture:1", source: "Fixture", external_id: "1", kind: "informacion", category: "Aviso", title: "Dato público",
  summary: "", level: "", area: "", junta: "", location: "", shift: "", character: "", starts_at: null,
  ends_at: null, status: "vigente", official_url: "https://example.test", content_hash: "hash", source_updated_at: null,
  first_seen_at: "2026-12-02T00:00:00Z", updated_at: "2026-12-02T00:00:00Z", metadata: "{}", circuit: "UNKNOWN",
  source_circuit_raw: "", circuit_inference_source: "unknown", last_seen_at: "", last_changed_at: "",
  source_published_at: null, registration_open_at: null, registration_close_at: null, expires_at: null,
  source_status: "UNKNOWN", normalized_status: "UNKNOWN", removed_at: null, circuit_confidence: 0, ...overrides,
});

test("Turso resource guard requires organization headroom, Free plan, and disabled overages", async () => {
  const bodies = [
    { organization: { usage: { rows_read: 100, rows_written: 200, storage_bytes: 300, bytes_synced: 400 } } },
    { subscription: { plan: "starter", overages: false, timeline: "monthly" } },
  ];
  let requests = 0;
  const allowed = await checkTursoFreeResourceBudget({ TURSO_PLATFORM_READ_TOKEN: "test" }, async () =>
    new Response(JSON.stringify(bodies[requests++]), { status: 200 }));
  assert.ok(allowed.ok);
  assert.equal(allowed.plan, "starter");
  assert.equal(allowed.freeTier, true);
  assert.equal(allowed.metrics?.length, 4);
  const denied = await checkTursoFreeResourceBudget({ TURSO_PLATFORM_READ_TOKEN: "test" }, async () =>
    new Response("{}", { status: 403 }));
  assert.deepEqual(denied, { ok: false, reason: "ORG_USAGE_FORBIDDEN" });
  const overageBodies = [bodies[0], { subscription: { plan: "free", overages: true } }];
  let overageRequest = 0;
  const overagesEnabled = await checkTursoFreeResourceBudget({ TURSO_PLATFORM_READ_TOKEN: "test" }, async () =>
    new Response(JSON.stringify(overageBodies[overageRequest++]), { status: 200 }));
  assert.deepEqual(overagesEnabled, { ok: false, reason: "OVERAGES_MUST_BE_DISABLED" });
});

test("Turso catalog query uses the public publication projection and excludes private tables", () => {
  assert.match(TURSO_PUBLIC_APP_QUERY, /FROM \(SELECT \* FROM publications/);
  assert.match(TURSO_PUBLIC_APP_QUERY, /FROM sync_state/);
  assert.doesNotMatch(TURSO_PUBLIC_APP_QUERY, /profiles|saved_publications|notifications|accounts|sessions/i);
});

test("Turso settings require a secure URL and an auth token", () => {
  assert.throws(() => validateTursoSettings({}), /NOT_CONFIGURED/);
  assert.throws(() => validateTursoSettings({ TURSO_DATABASE_URL: "http://db.example", TURSO_READ_AUTH_TOKEN: "token" }), /INSECURE/);
  assert.deepEqual(validateTursoSettings({ TURSO_DATABASE_URL: "libsql://catalog-example.turso.io", TURSO_READ_AUTH_TOKEN: "token" }), {
    databaseUrl: "libsql://catalog-example.turso.io", authToken: "token",
  });
});

test("Turso read selection never falls back to D1 when credentials are absent", async () => {
  let d1Opened = false;
  const db = getPublicReadDatabase(() => { d1Opened = true; throw new Error("D1 opened"); }, { PUBLIC_APP_BACKEND: "turso" });
  await assert.rejects(db.prepare("SELECT 1").bind().all(), /NOT_CONFIGURED/);
  assert.equal(d1Opened, false);
});

test("News backend can be selected independently while other public catalogs retain the global backend", () => {
  let d1Opens = 0;
  const getD1 = () => { d1Opens++; return {} as D1Database; };
  getPublicReadDatabase(getD1, { PUBLIC_APP_BACKEND: "turso", PUBLIC_NEWS_BACKEND: " D1 " }, "news");
  assert.equal(d1Opens, 1);
  getPublicReadDatabase(getD1, { PUBLIC_APP_BACKEND: "d1", PUBLIC_NEWS_BACKEND: " TURSO " }, "news");
  assert.equal(d1Opens, 1);
  getPublicReadDatabase(getD1, { PUBLIC_APP_BACKEND: "d1", PUBLIC_NEWS_BACKEND: "turso" });
  assert.equal(d1Opens, 2, "the news override does not change other public catalog readers");
  getPublicReadDatabase(getD1, { PUBLIC_APP_BACKEND: " TURSO " });
  assert.equal(d1Opens, 2);
  const route = readFileSync(new URL("../app/api/news/route.ts", import.meta.url), "utf8");
  assert.match(route, /getPublicReadDatabase\(getD1, env as PublicAppSettings, "news"\)/);
});

test("unknown or blank public backend settings fail closed before opening D1", () => {
  let d1Opens = 0;
  const getD1 = () => { d1Opens++; return {} as D1Database; };
  for (const [settings, catalog] of [
    [{ PUBLIC_APP_BACKEND: "sqlite" }, undefined],
    [{ PUBLIC_APP_BACKEND: "" }, undefined],
    [{ PUBLIC_NEWS_BACKEND: "postgres", PUBLIC_APP_BACKEND: "turso" }, "news"],
    [{ PUBLIC_NEWS_BACKEND: " ", PUBLIC_APP_BACKEND: "d1" }, "news"],
  ] as const) {
    assert.throws(() => getPublicReadDatabase(getD1, settings, catalog), /PUBLIC_CATALOG_BACKEND_INVALID/);
  }
  assert.equal(d1Opens, 0);
  getPublicReadDatabase(getD1);
  getPublicReadDatabase(getD1, { PUBLIC_APP_BACKEND: " D1 " });
  assert.equal(d1Opens, 2, "unset remains D1 and explicit D1 is case-insensitive");
});

test("public catalog projection schema runs the production query against synthetic data", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../turso/migrations/0001_public_catalog.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../turso/migrations/0002_full_public_catalog.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../turso/migrations/0003_public_catalog_source_health.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../turso/migrations/0004_catalog_transfer_state.sql", import.meta.url), "utf8"));
  db.exec(`INSERT INTO publications (id,source,external_id,kind,category,title,summary,official_url,content_hash,metadata)
    VALUES ('fixture:1','Fixture','1','informacion','Aviso','Dato público','','https://example.test','hash','{}')`);
  db.exec(`INSERT INTO sync_state (source,synced_at,last_attempt_at,last_successful_sync_at,sync_status)
    VALUES ('Fixture','2026-12-02T00:00:00Z','2026-12-02T00:00:00Z','2026-12-02T00:00:00Z','OK')`);
  const rows = db.prepare(TURSO_PUBLIC_APP_QUERY).all() as { row_type: string; row_json: string }[];
  assert.equal(rows.length, 2);
  const publication = JSON.parse(rows.find((row) => row.row_type === "publication")!.row_json);
  assert.equal(publication.id, "fixture:1");
  assert.equal(publication.title, "Dato público");
  assert.equal(publication.official_url, "https://example.test");
  assert.equal(publication.metadata, "{}");
  assert.equal(publication.circuit, "UNKNOWN");
  assert.equal("user_id" in publication, false);
  assert.equal(JSON.parse(rows.find((row) => row.row_type === "sync")!.row_json).sync_status, "OK");
  assert.equal((db.prepare("PRAGMA table_info(news_items)").all() as { name: string }[]).some(row => row.name === "created_by_user_id"), false);
  assert.equal((db.prepare("PRAGMA table_info(news_sources)").all() as { name: string }[]).some(row => row.name === "created_at"), true);
  db.close();
});

test("snapshot initializer rejects private fields and suspicious metadata", () => {
  assert.throws(() => validatePayload({ schemaVersion: 1, sync: [], publications: [publicRow({ user_id: "private" })] }), /FIELD_NOT_ALLOWED/);
  assert.throws(() => validatePayload({ schemaVersion: 1, sync: [], publications: [publicRow({ metadata: JSON.stringify({ contactEmail: "person@example.test" }) })] }), /POSSIBLE_PERSONAL_DATA/);
  assert.throws(() => validatePayload({ schemaVersion: 1, sync: [], publications: [publicRow({ summary: "Contacto: persona@example.test" })] }), /POSSIBLE_PERSONAL_DATA/);
  assert.throws(() => validatePayload({ schemaVersion: 1, sync: [], publications: [publicRow({ removed_at: "2026-01-01" })] }), /REMOVED_PUBLICATION/);
});

test("synthetic catalog initialization accepts 10,000 rows beyond the 440-row home preview", () => {
  const publications = Array.from({ length: 10_000 }, (_, index) => publicRow({ id: `fixture:${index + 1}` }));
  assert.equal(validatePayload({ schemaVersion: 1, sync: [], publications }).publications.length, 10_000);
});

test("public app serves the Turso catalog without opening D1", async () => {
  let readCount = 0;
  const body = JSON.stringify({ id: "fixture:1", kind: "informacion", title: "Dato público" });
  const response = await getPublicApp(new Request("https://example.test/api/public-app"),
    () => { throw new Error("D1 must not be read while Turso is selected"); },
    { PUBLIC_APP_BACKEND: "turso", PUBLIC_APP_CACHE_ENABLED: "false" },
    async () => { readCount++; return { publications: [body], sync: [{ source: "fixture", sync_status: "OK" }] }; });
  assert.equal(response.status, 200);
  assert.equal(readCount, 1);
  assert.equal(response.headers.get("X-Public-App-Cache"), "BYPASS");
  assert.deepEqual(await response.json(), {
    profile: null, publicProfile: null,
    publications: [{ id: "fixture:1", kind: "informacion", title: "Dato público" }],
    saved: [], notifications: [], reminders: [], designations: [], manualEvents: [],
    sync: [{ source: "fixture", sync_status: "OK" }],
  });
});

test("selected but unavailable Turso fails closed without D1 fallback", async () => {
  let d1Opened = false;
  const response = await getPublicApp(new Request("https://example.test/api/public-app?fresh=1"),
    () => { d1Opened = true; throw new Error("D1 fallback is forbidden"); },
    { PUBLIC_APP_BACKEND: "turso" },
    async () => { throw new Error("TURSO_UNAVAILABLE"); });
  assert.equal(response.status, 503);
  assert.equal(d1Opened, false);
  assert.deepEqual(await response.json(), { error: "No se pudo cargar la información pública." });
});

test("sync kill switch avoids touching D1 or Turso", async () => {
  const result = await syncPublicCatalog({ TURSO_SYNC_ENABLED: "false" });
  assert.deepEqual(result, { status: "disabled" });
});

test("el puente de snapshot D1 queda retirado en modo independiente", async () => {
  let d1Read = false, tursoOpened = false;
  const result = await syncPublicCatalog({ AUTH_DATABASE_BACKEND: "turso", TURSO_SYNC_ENABLED: "true",
    DB: { prepare() { d1Read = true; throw new Error("D1 access forbidden"); } } }, {
    createClient() { tursoOpened = true; throw new Error("legacy bridge must not open Turso"); },
  });
  assert.deepEqual(result, { status: "disabled", reason: "D1_BRIDGE_RETIRED_IN_TURSO_MODE" });
  assert.equal(d1Read, false);
  assert.equal(tursoOpened, false);
});

test("Turso resource quota blocks the sync before opening D1 or the database", async () => {
  let d1Read = false, tursoOpened = false;
  const result = await syncPublicCatalog({ TURSO_SYNC_ENABLED: "true", TURSO_DATABASE_URL: "libsql://test.turso.io",
    TURSO_SYNC_AUTH_TOKEN: "secret", TURSO_PLATFORM_READ_TOKEN: "platform-secret",
    DB: { prepare() { d1Read = true; throw new Error("D1 must remain untouched"); } } },
  { checkResourceBudget: async () => ({ ok: false, reason: "USAGE_HEADROOM_LOW" }),
    createClient() { tursoOpened = true; throw new Error("Turso database must remain untouched"); } });
  assert.deepEqual(result, { status: "resource_budget", reason: "USAGE_HEADROOM_LOW" });
  assert.equal(d1Read, false);
  assert.equal(tursoOpened, false);
});

test("daily D1 read budget blocks the sync before any D1 query", async () => {
  let d1Read = false, lockHeld = false;
  const createClient = () => ({
    async execute(input: string | { sql: string }) {
      const sql = typeof input === "string" ? input : input.sql;
      if (sql.includes("RETURNING owner")) { lockHeld = true; return { rows: [{ owner: "test" }] }; }
      if (sql.includes("owner=''")) lockHeld = false;
      return { rows: [] };
    },
    async batch() { return [{ rows: [] }, { rows: [] }]; },
    close() {},
  });
  const result = await syncPublicCatalog({ TURSO_SYNC_ENABLED: "true", TURSO_DATABASE_URL: "libsql://test.turso.io",
    TURSO_SYNC_AUTH_TOKEN: "secret", TURSO_PLATFORM_READ_TOKEN: "platform-secret",
    DB: { prepare() { d1Read = true; throw new Error("D1 must remain untouched"); } } },
  { createClient, checkResourceBudget: async () => ({ ok: true }), now: () => Date.parse("2026-12-02T00:00:00Z") });
  assert.deepEqual(result, { status: "daily_budget" });
  assert.equal(d1Read, false);
  assert.equal(lockHeld, false);
});

test("isolated sync worker upserts only the public projection and skips unchanged publication rows", async () => {
  const row = publicRow();
  const rowHex = Buffer.from(JSON.stringify(row), "utf8").toString("hex");
  const db = { prepare(sql: string) {
    return {
      all: async () => sql.includes("FROM publications p") ? { results: [], meta: { rows_read: 0 } }
        : sql.includes("FROM publications") && sql.includes("row_hex") ? { results: [{ row_hex: rowHex }], meta: { rows_read: 1 } }
        : sql.includes("FROM sync_state") ? { results: [{ source: "Fixture", synced_at: "2026-12-02T00:00:00Z",
          last_attempt_at: "2026-12-02T00:00:00Z", last_successful_sync_at: "2026-12-02T00:00:00Z", sync_status: "OK" }], meta: { rows_read: 1 } }
        : { results: [], meta: { rows_read: 0 } },
    };
  } };
  const publications = new Map<string, string>();
  let lockHeld = false, publicationWrites = 0;
  const createClient = () => ({
    async execute(input: string | { sql: string; args?: unknown[] }) {
      const sql = typeof input === "string" ? input : input.sql;
      if (sql.includes("RETURNING owner")) {
        if (lockHeld) return { rows: [] };
        lockHeld = true;
        return { rows: [{ owner: "test-owner" }] };
      }
      if (sql.startsWith("SELECT id,projection_hash FROM publications")) return { rows: [...publications].map(([id, projection_hash]) => ({ id, projection_hash })) };
      if (sql.startsWith("SELECT id,projection_hash FROM")) return { rows: [] };
      if (sql.startsWith("UPDATE turso_catalog_sync_lock SET owner=''")) lockHeld = false;
      return { rows: [] };
    },
    async batch(statements: { sql: string; args: unknown[] }[]) {
      if (statements[0]?.sql.startsWith("UPDATE turso_catalog_sync_budget")) return [{ rows: [] }, { rows: [{ d1_rows_read: 50_000 }] }];
      for (const statement of statements) if (statement.sql.startsWith("INSERT INTO publications")) {
        publications.set(String(statement.args[0]), String(statement.args.at(-1)));
        publicationWrites++;
      }
      return [];
    },
    close() {},
  });
  const env = { TURSO_SYNC_ENABLED: "true", TURSO_DATABASE_URL: "libsql://test.turso.io", TURSO_SYNC_AUTH_TOKEN: "secret",
    TURSO_PLATFORM_READ_TOKEN: "platform-secret", DB: db };
  const first = await syncPublicCatalog(env, { createClient, checkResourceBudget: async () => ({ ok: true }), now: () => Date.parse("2026-12-02T00:00:00Z") });
  const second = await syncPublicCatalog(env, { createClient, checkResourceBudget: async () => ({ ok: true }), now: () => Date.parse("2026-12-02T00:15:00Z") });
  assert.deepEqual(first, { status: "ok", publications: 1, d1RowsRead: 2, changed: 1, deleted: 0, syncSources: 1,
    publicNews: 0, publicNewsSources: 0, publicRevisions: 0, sourceCoverage: 0 });
  assert.deepEqual(second, { status: "ok", publications: 1, d1RowsRead: 2, changed: 0, deleted: 0, syncSources: 1,
    publicNews: 0, publicNewsSources: 0, publicRevisions: 0, sourceCoverage: 0 });
  assert.equal(publicationWrites, 1);
  assert.equal(publications.size, 1);
  assert.equal(lockHeld, false);
});
