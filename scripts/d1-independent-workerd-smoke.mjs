import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";

process.env.WRANGLER_WRITE_LOGS = "false";
process.env.WRANGLER_LOG_PATH = ".wrangler/logs";
process.env.WRANGLER_REGISTRY_PATH = ".wrangler/dev-registry";
process.env.MINIFLARE_REGISTRY_PATH = ".wrangler/registry";
const { unstable_dev } = await import("wrangler");

const root = new URL("../", import.meta.url);
const databases = { private: new DatabaseSync(":memory:"), public: new DatabaseSync(":memory:") };
const storedSql = { private: new Map(), public: new Map() };
let queryRequests = 0;
let privateSqlRequests = 0, usageCalls = 0, subscriptionCalls = 0;
let metricsAvailable = true, publicOffline = false;
const read = (path) => readFile(new URL(path, root), "utf8");

for (const migration of ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql"])
  databases.private.exec(await read(`turso/private-migrations/${migration}`));
for (const migration of ["0001_public_catalog.sql", "0002_full_public_catalog.sql", "0002_public_news_sync_status.sql", "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"])
  databases.public.exec(await read(`turso/migrations/${migration}`));
assert.equal(databases.private.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='user'").get().count, 1);
assert.equal(databases.public.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='user'").get().count, 0);

const now = new Date().toISOString();
databases.public.prepare(`INSERT INTO news_items(id,status,editorial_title,editorial_summary,topic,published_at,created_at,updated_at)
  VALUES(?, 'published', ?, ?, ?, ?, ?, ?)`)
  .run("synthetic-news-1", "Noticia sintética", "Contenido de prueba independiente de D1", "Educación", now, now, now);
databases.public.prepare(`INSERT INTO news_sources(id,news_item_id,source_name,source_title,url,normalized_url,source_type,is_primary,source_published_at,created_at)
  VALUES(?, ?, ?, ?, ?, ?, 'official', 1, ?, ?)`)
  .run("synthetic-source-1", "synthetic-news-1", "Fuente sintética", "Aviso", "https://example.invalid/aviso", "https://example.invalid/aviso", now, now);
databases.public.prepare(`INSERT INTO news_sync_status(id,last_attempt_at,last_successful_at,status,sources_json,pending_candidates,updated_at)
  VALUES(1, ?, ?, 'success', '[]', 0, ?)`)
  .run(now, now, now);
databases.public.prepare(`INSERT INTO publications(id,source,external_id,kind,category,title,official_url,content_hash)
  VALUES(?, 'synthetic', '1', 'vacante', 'designaciones', 'Vacante sintética', 'https://example.invalid/vacante', 'hash-1')`)
  .run("synthetic-publication-1");

function decodeValue(value) {
  if (!value || value.type === "null") return null;
  if (value.type === "integer") return Number(value.value);
  if (value.type === "float" || value.type === "text") return value.value;
  if (value.type === "blob") return Buffer.from(value.base64, "base64");
  throw new Error("HRANA_VALUE_UNSUPPORTED");
}

function encodeValue(value) {
  if (value == null) return { type: "null" };
  if (typeof value === "bigint" || typeof value === "number") return Number.isInteger(Number(value))
    ? { type: "integer", value: String(value) } : { type: "float", value: Number(value) };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { type: "blob", base64: Buffer.from(value).toString("base64") };
  return { type: "text", value: String(value) };
}

function execute(database, statement, sqlMap) {
  const sql = statement.sql ?? sqlMap.get(statement.sql_id);
  if (typeof sql !== "string") throw new Error("HRANA_SQL_NOT_STORED");
  const args = (statement.args || []).map(decodeValue);
  const prepared = database.prepare(sql);
  const columns = prepared.columns();
  if (columns.length) {
    const rows = prepared.all(...args).map((row) => columns.map(({ name }) => encodeValue(row[name])));
    return { type: "execute", result: { cols: columns.map(({ name, type }) => ({ name, decltype: type || null })), rows, affected_row_count: 0, last_insert_rowid: "0" } };
  }
  const result = prepared.run(...args);
  return { type: "execute", result: { cols: [], rows: [], affected_row_count: Number(result.changes), last_insert_rowid: String(result.lastInsertRowid || 0) } };
}

const server = createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const path = new URL(request.url || "/", "http://127.0.0.1").pathname;
    if (path.startsWith("/v1/organizations/")) {
      response.writeHead(200, { "content-type": "application/json" });
      if (path.endsWith("/usage")) {
        usageCalls++;
        response.end(JSON.stringify({ organization: { usage: metricsAvailable
          ? { rows_read: 0, rows_written: 0, storage_bytes: 0, bytes_synced: 0 } : { rows_read: 0 } } }));
      } else {
        subscriptionCalls++;
        response.end(JSON.stringify({ subscription: { plan: "free", overages: false } }));
      }
      return;
    }
    const databaseName = request.headers.authorization === "Bearer synthetic-private" ? "private" : "public";
    if (databaseName === "private") privateSqlRequests++;
    else queryRequests++;
    if (databaseName === "public" && publicOffline) { response.writeHead(503).end(); return; }
    const database = databases[databaseName];
    if (!database) { response.writeHead(404).end(); return; }
    try {
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const results = (payload.requests || []).map((item) => {
        if (item.type === "close") return { type: "ok", response: { type: "close" } };
        if (item.type === "store_sql") {
          storedSql[databaseName].set(item.sql_id, item.sql);
          return { type: "ok", response: { type: "store_sql" } };
        }
        if (item.type === "close_sql") {
          storedSql[databaseName].delete(item.sql_id);
          return { type: "ok", response: { type: "close_sql" } };
        }
        if (item.type === "execute") return { type: "ok", response: execute(database, item.stmt, storedSql[databaseName]) };
        if (item.type === "batch") {
          const stepResults = [], stepErrors = [];
          for (const step of item.batch.steps) {
            const condition = step.condition;
            const required = condition?.type === "ok" ? stepErrors[condition.step] === null
              : condition?.type === "not" ? stepErrors[condition.cond.step] !== null : true;
            if (!required) { stepResults.push(null); stepErrors.push(null); continue; }
            try {
              stepResults.push(execute(database, step.stmt, storedSql[databaseName]).result);
              stepErrors.push(null);
            } catch (error) {
              stepResults.push(null);
              stepErrors.push({ message: error instanceof Error ? error.message : "SYNTHETIC_SQL_ERROR" });
            }
          }
          return { type: "ok", response: { type: "batch", result: { step_results: stepResults, step_errors: stepErrors } } };
        }
        throw new Error("HRANA_REQUEST_UNSUPPORTED");
      });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ baton: null, results }));
    } catch {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Synthetic local SQL request failed" } }));
    }
  });
});

await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const port = server.address().port;
const publicUrl = `http://127.0.0.1:${port}/public`;
const privateUrl = `http://127.0.0.1:${port}/private`;
const vars = {
  AUTH_DATABASE_BACKEND: "turso", PUBLIC_APP_BACKEND: "turso", PUBLIC_NEWS_BACKEND: "turso",
  BETTER_AUTH_SECRET: "synthetic-local-only-secret-at-least-32-characters", BETTER_AUTH_URL: "https://docentetuc.local",
  GOOGLE_CLIENT_ID: "synthetic.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "synthetic-only",
  TURSO_DATABASE_URL: publicUrl, TURSO_READ_AUTH_TOKEN: "synthetic-public", TURSO_PRIVATE_DATABASE_URL: privateUrl,
  TURSO_PRIVATE_AUTH_TOKEN: "synthetic-private", TURSO_PLATFORM_READ_TOKEN: "synthetic-platform",
  TURSO_PLATFORM_API_BASE: `http://127.0.0.1:${port}`, TURSO_LOCAL_SYNTHETIC_MODE: "true",
  CRON_SECRET: "synthetic-cron-secret", PUSH_DISPATCH_MODE: "worker",
  VAPID_PUBLIC_KEY: "synthetic", VAPID_PRIVATE_KEY: "synthetic", VAPID_SUBJECT: "mailto:test@example.invalid",
};

let worker;
try {
  worker = await unstable_dev("dist/server/worker-entry.mjs", {
    config: "wrangler.d1-independent.local.jsonc", local: true, bundle: true,
    ip: "127.0.0.1", port: 0, inspectorPort: 0, vars, logLevel: "none",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true },
  });
  const get = (path) => worker.fetch(`https://docentetuc.local${path}`);
  const home = await get("/");
  assert.equal(home.status, 200);
  const search = await get("/api/search?id=synthetic-publication-1");
  assert.equal(search.status, 200);
  assert.equal((await search.json()).items[0]?.id, "synthetic-publication-1");
  const news = await get("/api/news");
  assert.equal(news.status, 200);
  assert.equal((await news.json()).items[0]?.id, "synthetic-news-1");
  const auth = await get("/api/auth/status");
  assert.equal(auth.status, 200);
  assert.equal((await auth.json()).configured, true);
  const privateSqlBeforeBlockedCheck = privateSqlRequests;
  metricsAvailable = false;
  const blockedRetention = await worker.fetch("https://docentetuc.local/api/community/retention", {
    method: "POST", headers: { "x-docentetuc-cron": vars.CRON_SECRET },
  });
  assert.equal(blockedRetention.status, 503);
  assert.equal(privateSqlRequests, privateSqlBeforeBlockedCheck);
  const privateSqlBeforeAllowedTasks = privateSqlRequests;
  metricsAvailable = true;
  const retention = await worker.fetch("https://docentetuc.local/api/community/retention", {
    method: "POST", headers: { "x-docentetuc-cron": vars.CRON_SECRET },
  });
  assert.equal(retention.status, 200);
  const push = await worker.fetch("https://docentetuc.local/api/push/dispatch", {
    method: "POST", headers: { "x-docentetuc-cron": vars.CRON_SECRET },
  });
  assert.equal(push.status, 200);
  assert.equal(privateSqlRequests > privateSqlBeforeAllowedTasks, true);
  assert.equal(usageCalls, 3);
  assert.equal(subscriptionCalls, 3);
  publicOffline = true;
  const unavailableNews = await get("/api/news");
  assert.equal(unavailableNews.status, 503);
  console.log(JSON.stringify({ ok: true, d1Binding: "absent", worker: "workerd", syntheticSql: "sqlite via local Hrana HTTP", routes: {
    home: home.status, search: search.status, news: news.status, authStatus: auth.status,
    retention: retention.status, push: push.status, publicDbUnavailable: unavailableNews.status,
  }, budgetApiChecks: { usage: usageCalls, subscription: subscriptionCalls, missingMetricsBlockedBeforeSql: blockedRetention.status === 503 },
  syntheticSqlRequests: queryRequests, publicPrivateSchemaIsolation: "passed" }));
} finally {
  await worker?.stop();
  await new Promise((resolve) => server.close(resolve));
  databases.private.close();
  databases.public.close();
}
