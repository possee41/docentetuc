import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { createPrivateAuthDatabase } from "../lib/turso-auth-database.ts";

process.env.WRANGLER_WRITE_LOGS = "false";
process.env.WRANGLER_LOG_PATH = ".wrangler/logs";
process.env.WRANGLER_REGISTRY_PATH = ".wrangler/dev-registry";
process.env.MINIFLARE_REGISTRY_PATH = ".wrangler/registry";
const { unstable_dev } = await import("wrangler");

const root = new URL("../", import.meta.url);
const workerConfig = JSON.parse(await readFile(new URL("../wrangler.turso-independent.candidate.jsonc", import.meta.url), "utf8"));
assert.equal(workerConfig.d1_databases, undefined, "independent Worker config must not bind D1");
assert.equal(workerConfig.vars.TURSO_PRODUCTION_ENABLED, "false", "production activation must remain closed");
assert.equal(workerConfig.vars.TURSO_PUBLIC_OWNER_ENABLED, "false", "public ownership must remain closed");
assert.equal(workerConfig.vars.TURSO_OUTBOX_SYNC_ENABLED, "false", "outbox sync must remain closed");
assert.equal(workerConfig.vars.DOCENTETUC_MAINTENANCE_MODE, "false", "candidate is not in maintenance mode");
assert.deepEqual(workerConfig.triggers?.crons, [], "candidate config must not activate cron");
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
databases.public.prepare(`INSERT INTO sync_state(source,synced_at,last_attempt_at,last_successful_sync_at,sync_status)
  VALUES('SIME', ?, ?, ?, 'OK')`).run(now, now, now);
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
const seedPublication = (id, source, kind, category, title, metadata = "{}", extra = {}) => {
  const columns = { id, source, external_id: id, kind, category, title, official_url: "https://example.invalid/item", content_hash: `hash-${id}`,
    metadata, status: "vigente", source_status: "ACTIVE", normalized_status: "ACTIVE", last_seen_at: now,
    starts_at: now, ends_at: new Date(Date.now() + 86_400_000).toISOString(), source_published_at: now,
    registration_open_at: now, registration_close_at: new Date(Date.now() + 86_400_000).toISOString(), ...extra };
  const names = Object.keys(columns);
  databases.public.prepare(`INSERT INTO publications(${names.join(",")}) VALUES(${names.map(() => "?").join(",")})`)
    .run(...Object.values(columns));
};
seedPublication("synthetic-training-1", "Capacitación Docente", "capacitacion", "Capacitaciones", "Capacitación sintética",
  JSON.stringify({ official: { trainingId: "training-1", registrationOpensAt: "2099-01-01T10:00:00.000Z" } }));
seedPublication("synthetic-sime-1", "SIME", "vacante", "Designaciones", "Vacante SIME sintética",
  JSON.stringify({ official: { version: 1, entity: "opportunity", topics: ["INSCRIPCION_SIME"], sources: [], scope: {},
    facts: { publicationStart: { value: now, precision: "datetime" },
      publicationEnd: { value: new Date(Date.now() + 86_400_000).toISOString(), precision: "datetime" } }, abierto: true } }),
  { level: "Primaria", area: "Matemática", shift: "Mañana" });
seedPublication("padrones:synthetic-1", "Padrones y Comunicados", "junta", "Padrones", "Padrón sintético",
  JSON.stringify({ official: { entity: "reference", sourceRootId: "pad-primaria" } }));
seedPublication("notice:synthetic-1", "Padrones y Comunicados", "junta", "Comunicados", "Comunicado sintético",
  JSON.stringify({ official: { entity: "notice", sourceCategory: "Comunicados", canonicalId: "" } }));
seedPublication("resolution:synthetic-1", "Padrones y Comunicados", "junta", "Resoluciones", "Resolución sintética");
seedPublication("call:synthetic-1", "Padrones y Comunicados", "junta", "Llamados abiertos", "Llamado abierto sintético");
databases.public.prepare(`INSERT INTO juntas_document_revisions(publication_id,content_hash,recorded_at,snapshot_json)
  VALUES(?,?,?,?)`).run("padrones:synthetic-1", "revision-hash-1", now, JSON.stringify({ id: "padrones:synthetic-1", kind: "junta", category: "Padrones", title: "Padrón sintético", status: "vigente", normalized_status: "ACTIVE", removed_at: null }));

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
const authStore = createPrivateAuthDatabase({ url: privateUrl, authToken: "synthetic-private" });
const testAuth = betterAuth({
  appName: "DocenteTuc local Workerd test", database: authStore.adapter,
  baseURL: "https://docentetuc.local", secret: "synthetic-local-only-secret-at-least-32-characters",
  emailAndPassword: { enabled: true }, rateLimit: { enabled: false },
  session: { cookieCache: { enabled: false } },
  advanced: { database: { generateId: "uuid" }, useSecureCookies: true, cookiePrefix: "docentetuc-auth" },
});
async function createSession(email, name) {
  const response = await testAuth.handler(new Request("https://docentetuc.local/api/auth/sign-up/email", {
    method: "POST", headers: { origin: "https://docentetuc.local", "content-type": "application/json" },
    body: JSON.stringify({ email, password: "synthetic-password-123", name }),
  }));
  assert.equal(response.status, 200, await response.clone().text());
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "synthetic sign-in must issue a browser session cookie");
  const session = await testAuth.api.getSession({ headers: new Headers({ cookie }) });
  assert.ok(session, "synthetic cookie must resolve to a valid persisted session");
  return { cookie, userId: session.user.id };
}
const accountA = await createSession("workerd-a@example.invalid", "Docente sintético A");
const accountB = await createSession("workerd-b@example.invalid", "Docente sintético B");
await authStore.client.execute({ sql: "INSERT INTO community_moderators(user_id,role) VALUES(?, 'admin')", args: [accountA.userId] });
await authStore.client.execute({ sql: "INSERT INTO community_rules_acceptances(user_id,rules_version,accepted_at) VALUES(?, '1', ?)", args: [accountA.userId, now] });
const vars = {
  AUTH_DATABASE_BACKEND: "turso", PUBLIC_APP_BACKEND: "turso", PUBLIC_NEWS_BACKEND: "turso",
  // The deployed candidate config remains closed. This synthetic-only override exercises
  // the authenticated runtime paths; the gate's closed behavior is covered by unit tests.
  TURSO_PRODUCTION_ENABLED: "true",
  BETTER_AUTH_SECRET: "synthetic-local-only-secret-at-least-32-characters", BETTER_AUTH_URL: "https://docentetuc.local",
  GOOGLE_CLIENT_ID: "synthetic.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "synthetic-only",
  TURSO_DATABASE_URL: publicUrl, TURSO_READ_AUTH_TOKEN: "synthetic-public", TURSO_PRIVATE_DATABASE_URL: privateUrl,
  TURSO_PRIVATE_AUTH_TOKEN: "synthetic-private", TURSO_PLATFORM_READ_TOKEN: "synthetic-platform",
  TURSO_PLATFORM_API_BASE: `http://127.0.0.1:${port}`, TURSO_LOCAL_SYNTHETIC_MODE: "true",
  AI_PROVIDER: "", AI_API_KEY: "", AI_MODEL: "",
  CRON_SECRET: "synthetic-cron-secret", PUSH_DISPATCH_MODE: "worker",
  VAPID_PUBLIC_KEY: "synthetic", VAPID_PRIVATE_KEY: "synthetic", VAPID_SUBJECT: "mailto:test@example.invalid",
};

let worker, frozenWorker;
const fetchWithTimeout = async (worker, input, init) => {
  let timer;
  try {
    return await Promise.race([worker.fetch(input, init),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`WORKER_FETCH_TIMEOUT: ${input}`)), 30_000); })]);
  } finally { clearTimeout(timer); }
};
try {
  worker = await unstable_dev("dist/server/worker-entry.mjs", {
    config: "wrangler.d1-independent.local.jsonc", local: true, bundle: true,
    ip: "127.0.0.1", port: 0, inspectorPort: 0, vars, logLevel: "none",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true },
  });
  const get = (path) => fetchWithTimeout(worker, `https://docentetuc.local${path}`);
  const withSession = (cookie, path, options = {}) => fetchWithTimeout(worker, `https://docentetuc.local${path}`, {
    ...options, headers: { ...(options.headers || {}), cookie },
  });
  const home = await get("/");
  assert.equal(home.status, 200);
  const search = await get("/api/search?id=synthetic-publication-1");
  assert.equal(search.status, 200);
  assert.equal((await search.json()).items[0]?.id, "synthetic-publication-1");
  const publicApp = await get("/api/public-app");
  assert.equal(publicApp.status, 200);
  const publicAppJson = await publicApp.json();
  assert.ok(publicAppJson.publications.some((item) => item.id === "synthetic-sime-1"));
  assert.ok(publicAppJson.publications.some((item) => item.id === "synthetic-training-1"));
  const trainings = await get("/api/public-app/trainings");
  assert.equal(trainings.status, 200);
  assert.equal((await trainings.json()).items[0]?.id, "synthetic-training-1");
  const sime = await get("/api/sime");
  assert.equal(sime.status, 200, await sime.clone().text());
  assert.equal((await sime.json()).items[0]?.id, "synthetic-sime-1");
  const padrones = await get("/api/boards/padrones");
  assert.equal(padrones.status, 200);
  assert.equal((await padrones.json()).items[0]?.id, "padrones:synthetic-1");
  const comunicados = await get("/api/boards/comunicados");
  assert.equal(comunicados.status, 200);
  assert.equal((await comunicados.json()).items[0]?.id, "notice:synthetic-1");
  const llamados = await get("/api/boards?view=llamados");
  assert.equal(llamados.status, 200);
  assert.ok((await llamados.json()).items.some((item) => item.id === "call:synthetic-1"));
  const revisions = await get("/api/boards/revisions?id=padrones:synthetic-1");
  assert.equal(revisions.status, 200);
  assert.equal((await revisions.json()).items[0]?.revision, 1);
  const resolution = await get("/api/search?id=resolution:synthetic-1");
  assert.equal((await resolution.json()).items[0]?.id, "resolution:synthetic-1");
  const news = await get("/api/news");
  assert.equal(news.status, 200);
  assert.equal((await news.json()).items[0]?.id, "synthetic-news-1");
  const sync = await fetchWithTimeout(worker, "https://docentetuc.local/api/sync", {
    method: "POST", headers: { "x-docentetuc-cron": vars.CRON_SECRET },
  });
  assert.equal(sync.status, 200, await sync.clone().text());
  const syncJson = await sync.json();
  assert.equal(syncJson.reason, "external_importers_only");
  assert.deepEqual(syncJson.sources, [{ source: "SIME", sync_status: "OK", last_attempt_at: now, last_successful_sync_at: now }]);
  const auth = await get("/api/auth/status");
  assert.equal(auth.status, 200);
  assert.equal((await auth.json()).configured, true);
  assert.equal((await withSession("", "/api/app")).status, 401);
  const bootstrap = await withSession(accountA.cookie, "/api/app");
  assert.equal(bootstrap.status, 200);
  const profileSave = await withSession(accountA.cookie, "/api/app", { method: "POST", headers: { origin: "https://docentetuc.local", "content-type": "application/json" }, body: JSON.stringify({ action: "save_profile", name: "Perfil A", levels: ["Primaria"], subjects: ["Matemática"], shifts: ["Mañana"] }) });
  assert.equal(profileSave.status, 200);
  const personalized = await withSession(accountA.cookie, "/api/personalized?kind=vacante");
  assert.equal(personalized.status, 200, await personalized.clone().text());
  const personalizedJson = await personalized.json();
  assert.ok(personalizedJson.items.some((item) => item.id === "synthetic-sime-1"), `personalized results must hydrate from the synthetic Turso public catalog: ${JSON.stringify(personalizedJson)}`);
  assert.ok(personalizedJson.scanned > 0, "the endpoint must actually scan public Turso rows");
  const agendaSave = await withSession(accountA.cookie, "/api/app", { method: "POST", headers: { origin: "https://docentetuc.local", "content-type": "application/json" }, body: JSON.stringify({ action: "save_event", id: "event-a", title: "Agenda A", startsAt: "2099-01-02T10:00:00.000Z" }) });
  assert.equal(agendaSave.status, 200);
  const designationSave = await withSession(accountA.cookie, "/api/app", { method: "POST", headers: { origin: "https://docentetuc.local", "content-type": "application/json" }, body: JSON.stringify({ action: "save_designation", publicationId: "synthetic-sime-1", status: "INSCRIPTO", notes: "Seguimiento sintético" }) });
  assert.equal(designationSave.status, 200, await designationSave.clone().text());
  const privateApp = await withSession(accountA.cookie, "/api/app");
  assert.equal(privateApp.status, 200);
  const privateAppJson = await privateApp.json();
  assert.equal(privateAppJson.profile.name, "Perfil A");
  assert.equal(privateAppJson.manualEvents[0]?.id, "event-a");
  assert.equal(privateAppJson.designations[0]?.publication_id, "synthetic-sime-1");
  const publicProfileSave = await withSession(accountA.cookie, "/api/app", { method: "POST", headers: { origin: "https://docentetuc.local", "content-type": "application/json" }, body: JSON.stringify({ action: "save_public_profile", displayName: "Docente público A", avatarId: "avatar_01", bio: "Perfil sintético" }) });
  assert.equal(publicProfileSave.status, 200);
  const otherPrivateApp = await withSession(accountB.cookie, "/api/app");
  const otherPrivateJson = await otherPrivateApp.json();
  assert.equal(otherPrivateJson.manualEvents.length, 0);
  assert.equal(otherPrivateJson.designations.length, 0);
  const communityPost = await withSession(accountA.cookie, "/api/community/posts", { method: "POST", headers: { origin: "https://docentetuc.local", "content-type": "application/json" }, body: JSON.stringify({ text: "Publicación comunitaria sintética", userId: accountB.userId }) });
  assert.equal(communityPost.status, 201, await communityPost.clone().text());
  const communityJson = await communityPost.json();
  assert.equal((await authStore.client.execute({ sql: "SELECT author_user_id FROM community_posts WHERE id=?", args: [communityJson.id] })).rows[0].author_user_id, accountA.userId);
  const reviewQueue = await withSession(accountA.cookie, "/api/admin/community/pre-moderation?type=post");
  assert.equal(reviewQueue.status, 200);
  assert.ok((await reviewQueue.json()).items.some((item) => item.targetId === communityJson.id));
  const review = await withSession(accountA.cookie, "/api/admin/community/pre-moderation", { method: "POST", headers: { origin: "https://docentetuc.local", "content-type": "application/json" }, body: JSON.stringify({ targetType: "post", targetId: communityJson.id, action: "approve" }) });
  assert.equal(review.status, 200);
  const communityFeed = await withSession(accountB.cookie, "/api/community/posts");
  assert.equal(communityFeed.status, 200);
  const feedJson = await communityFeed.json();
  assert.equal(feedJson.posts[0]?.text, "Publicación comunitaria sintética");
  assert.equal(feedJson.posts[0]?.isMine, false);
  const adminDenied = await withSession(accountB.cookie, "/api/admin/community");
  assert.equal(adminDenied.status, 403);
  const adminAllowed = await withSession(accountA.cookie, "/api/admin/community");
  assert.equal(adminAllowed.status, 200);
  const aiWithoutProvider = await withSession(accountA.cookie, "/api/ai/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "Hola" }) });
  assert.equal(aiWithoutProvider.status, 503);
  const privateSqlBeforeBlockedCheck = privateSqlRequests;
  metricsAvailable = false;
  const blockedRetention = await fetchWithTimeout(worker, "https://docentetuc.local/api/community/retention", {
    method: "POST", headers: { "x-docentetuc-cron": vars.CRON_SECRET },
  });
  assert.equal(blockedRetention.status, 503);
  assert.equal(privateSqlRequests, privateSqlBeforeBlockedCheck);
  const privateSqlBeforeAllowedTasks = privateSqlRequests;
  metricsAvailable = true;
  const retention = await fetchWithTimeout(worker, "https://docentetuc.local/api/community/retention", {
    method: "POST", headers: { "x-docentetuc-cron": vars.CRON_SECRET },
  });
  assert.equal(retention.status, 200);
  const push = await fetchWithTimeout(worker, "https://docentetuc.local/api/push/dispatch", {
    method: "POST", headers: { "x-docentetuc-cron": vars.CRON_SECRET },
  });
  assert.equal(push.status, 200);
  assert.equal(privateSqlRequests > privateSqlBeforeAllowedTasks, true);
  assert.equal(usageCalls, 3);
  assert.equal(subscriptionCalls, 3);
  publicOffline = true;
  const unavailableNews = await get("/api/news");
  assert.equal(unavailableNews.status, 503);
  const privateRows = await authStore.client.execute("SELECT (SELECT COUNT(*) FROM \"user\") AS users, (SELECT COUNT(*) FROM manual_events) AS events, (SELECT COUNT(*) FROM designation_tracking) AS tracking, (SELECT COUNT(*) FROM community_posts) AS posts");
  assert.equal(Number(privateRows.rows[0].users), 2);
  assert.equal(Number(privateRows.rows[0].events), 1);
  assert.equal(Number(privateRows.rows[0].tracking), 1);
  assert.equal(Number(privateRows.rows[0].posts), 1);
  const publicRequestsBeforeFreeze = queryRequests, privateRequestsBeforeFreeze = privateSqlRequests;
  frozenWorker = await unstable_dev("dist/server/worker-entry.mjs", {
    config: "wrangler.d1-independent.local.jsonc", local: true, bundle: true,
    ip: "127.0.0.1", port: 0, inspectorPort: 0, vars: { ...vars, DOCENTETUC_MAINTENANCE_MODE: "true" }, logLevel: "none",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true },
  });
  const frozenHome = await fetchWithTimeout(frozenWorker, "https://docentetuc.local/");
  assert.equal(frozenHome.status, 503, "maintenance blocks the public shell before the application can access a database");
  const frozenNews = await fetchWithTimeout(frozenWorker, "https://docentetuc.local/api/news");
  assert.equal(frozenNews.status, 503, "maintenance rejects API reads before accessing either database");
  const frozenWrite = await fetchWithTimeout(frozenWorker, "https://docentetuc.local/api/app", {
    method: "POST", headers: { cookie: accountA.cookie, origin: "https://docentetuc.local", "content-type": "application/json" },
    body: JSON.stringify({ action: "save_event", id: "must-not-write", title: "Freeze test" }),
  });
  assert.equal(frozenWrite.status, 503, "maintenance rejects private writes before authentication or database access");
  const frozenLogin = await fetchWithTimeout(frozenWorker, "https://docentetuc.local/api/auth/sign-up/email", {
    method: "POST", headers: { origin: "https://docentetuc.local", "content-type": "application/json" },
    body: JSON.stringify({ email: "freeze@example.invalid", password: "synthetic-password-123", name: "Frozen" }),
  });
  assert.equal(frozenLogin.status, 503, "maintenance rejects session and account mutations");
  assert.equal(queryRequests, publicRequestsBeforeFreeze, "freeze must not access Turso public");
  assert.equal(privateSqlRequests, privateRequestsBeforeFreeze, "freeze must not access Turso private");
  console.log(JSON.stringify({ ok: true, d1Binding: "absent", worker: "workerd", syntheticSql: "SQLite via local Hrana HTTP", routes: {
    home: home.status, search: search.status, publicApp: publicApp.status, trainings: trainings.status, sime: sime.status,
    padrones: padrones.status, comunicados: comunicados.status, llamados: llamados.status, revisions: revisions.status,
    news: news.status, sync: sync.status, personalized: personalized.status, authStatus: auth.status, privateApp: privateApp.status, communityCreate: communityPost.status,
    communityFeed: communityFeed.status, adminDenied: adminDenied.status, adminAllowed: adminAllowed.status, adminModeration: review.status,
    aiWithoutProvider: aiWithoutProvider.status, retention: retention.status, push: push.status, publicDbUnavailable: unavailableNews.status,
  }, budgetApiChecks: { usage: usageCalls, subscription: subscriptionCalls, missingMetricsBlockedBeforeSql: blockedRetention.status === 503 },
  maintenanceFreeze: { shell: frozenHome.status, api: frozenNews.status, privateWrite: frozenWrite.status, authMutation: frozenLogin.status, databaseAccessesDuringFreeze: 0 },
  privateDataEffects: { users: Number(privateRows.rows[0].users), events: Number(privateRows.rows[0].events), tracking: Number(privateRows.rows[0].tracking), communityPosts: Number(privateRows.rows[0].posts), crossUserIsolation: "passed", adminAuthorization: "passed" },
  syntheticSqlRequests: queryRequests, publicPrivateSchemaIsolation: "passed" }));
} finally {
  await frozenWorker?.stop();
  await worker?.stop();
  await new Promise((resolve) => server.close(resolve));
  databases.private.close();
  databases.public.close();
  await authStore.client.close();
}
