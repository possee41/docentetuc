import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { createPrivateAuthDatabase } from "../lib/turso-auth-database.ts";
import { createAIProvider } from "../lib/ai.ts";
import { syncPublicCatalogOutbox } from "../workers/turso-public-catalog-outbox.mjs";

process.env.WRANGLER_WRITE_LOGS = "false";
process.env.WRANGLER_LOG_PATH = ".wrangler/logs";
const { unstable_dev } = await import("wrangler");
const fetchWithTimeout = async (worker, input, init) => {
  let timer;
  try {
    return await Promise.race([worker.fetch(input, init),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`WORKER_FETCH_TIMEOUT: ${input}`)), 30_000); })]);
  } finally { clearTimeout(timer); }
};
const root = new URL("../", import.meta.url), privateDb = new DatabaseSync(":memory:"), publicDb = new DatabaseSync(":memory:");
const sqlMaps = { private: new Map(), public: new Map() };
let lastSqlError = "";
let metricsAvailable = true, privateSqlRequests = 0, usageCalls = 0, subscriptionCalls = 0;
const read = path => readFile(new URL(path, root), "utf8");
for (const file of ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql"])
  privateDb.exec(await read(`turso/private-migrations/${file}`));
for (const file of ["0001_public_catalog.sql", "0002_full_public_catalog.sql", "0002_public_news_sync_status.sql", "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"])
  publicDb.exec(await read(`turso/migrations/${file}`));

const decode = value => !value || value.type === "null" ? null : value.type === "integer" ? Number(value.value)
  : value.type === "blob" ? Buffer.from(value.base64, "base64") : value.value;
const encode = value => value == null ? { type: "null" } : typeof value === "number" || typeof value === "bigint"
  ? Number.isInteger(Number(value)) ? { type: "integer", value: String(value) } : { type: "float", value: Number(value) }
  : Buffer.isBuffer(value) || value instanceof Uint8Array ? { type: "blob", base64: Buffer.from(value).toString("base64") }
  : { type: "text", value: String(value) };
function run(db, stmt, map) {
  const sql = stmt.sql ?? map.get(stmt.sql_id);
  if (!sql) throw new Error("SYNTHETIC_SQL_MISSING");
  const args = (stmt.args || []).map(decode), query = db.prepare(sql), columns = query.columns();
  if (columns.length) return { type: "execute", result: { cols: columns.map(c => ({ name: c.name, decltype: c.type || null })), rows: query.all(...args).map(row => columns.map(c => encode(row[c.name]))), affected_row_count: 0, last_insert_rowid: "0" } };
  const result = query.run(...args);
  return { type: "execute", result: { cols: [], rows: [], affected_row_count: Number(result.changes), last_insert_rowid: String(result.lastInsertRowid || 0) } };
}
const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", chunk => chunks.push(chunk));
  req.on("end", () => {
    const path = new URL(req.url || "/", "http://localhost").pathname;
    if (path.startsWith("/v1/organizations/")) {
      res.writeHead(200, { "content-type": "application/json" });
      if (path.endsWith("/usage")) {
        usageCalls++;
        res.end(JSON.stringify({ organization: { usage: metricsAvailable
          ? { rows_read: 0, rows_written: 0, storage_bytes: 0, bytes_synced: 0 } : { rows_read: 0 } } }));
      } else { subscriptionCalls++; res.end(JSON.stringify({ subscription: { plan: "free", overages: false } })); }
      return;
    }
    const key = req.headers.authorization === "Bearer synthetic-private" ? "private" : "public", db = key === "private" ? privateDb : publicDb, map = sqlMaps[key];
    if (key === "private") privateSqlRequests++;
    try {
      const payload = JSON.parse(Buffer.concat(chunks).toString()), results = (payload.requests || []).map(item => {
        if (item.type === "store_sql") { map.set(item.sql_id, item.sql); return { type: "ok", response: { type: "store_sql" } }; }
        if (item.type === "close_sql") { map.delete(item.sql_id); return { type: "ok", response: { type: "close_sql" } }; }
        if (item.type === "execute") return { type: "ok", response: run(db, item.stmt, map) };
        if (item.type === "batch") {
          const step_results = [], step_errors = [];
          for (const step of item.batch.steps) {
            try { step_results.push(run(db, step.stmt, map).result); step_errors.push(null); }
            catch (error) { step_results.push(null); step_errors.push({ message: String(error.message).slice(0, 100) }); }
          }
          return { type: "ok", response: { type: "batch", result: { step_results, step_errors } } };
        }
        if (item.type === "close") return { type: "ok", response: { type: "close" } };
        throw new Error("SYNTHETIC_REQUEST_UNSUPPORTED");
      });
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ baton: null, results }));
    } catch (error) { lastSqlError = String(error?.stack || error).slice(0, 500); res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "Synthetic SQL request failed" } })); }
  });
});
await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
const port = server.address().port, privateUrl = `http://127.0.0.1:${port}/private`, publicUrl = `http://127.0.0.1:${port}/public`;
const authStore = createPrivateAuthDatabase({ url: privateUrl, authToken: "synthetic-private" });
const auth = betterAuth({ appName: "News/AI Workerd synthetic", database: authStore.adapter, baseURL: "https://docentetuc.local",
  secret: "synthetic-local-only-secret-at-least-32-characters", emailAndPassword: { enabled: true }, rateLimit: { enabled: false },
  session: { cookieCache: { enabled: false } }, advanced: { database: { generateId: "uuid" }, useSecureCookies: true, cookiePrefix: "docentetuc-auth" } });
async function session(email) {
  const response = await auth.handler(new Request("https://docentetuc.local/api/auth/sign-up/email", { method: "POST",
    headers: { origin: "https://docentetuc.local", "content-type": "application/json" }, body: JSON.stringify({ email, password: "synthetic-password-123", name: email }) }));
  assert.equal(response.status, 200, await response.clone().text());
  const cookie = response.headers.get("set-cookie")?.split(";")[0]; assert.ok(cookie);
  return { cookie, user: await auth.api.getSession({ headers: new Headers({ cookie }) }) };
}
const admin = await session("news-admin@example.invalid"), member = await session("news-member@example.invalid");
assert.ok(admin.user && member.user);
await authStore.client.execute({ sql: "INSERT INTO community_moderators(user_id,role) VALUES(?, 'admin')", args: [admin.user.user.id] });
const openingAt = new Date(Date.now() + 60 * 60_000).toISOString(), remindAt = new Date(Date.now() - 60_000).toISOString();
const trainingId = "synthetic-training-notification";
publicDb.prepare(`INSERT INTO publications(id,source,external_id,kind,category,title,official_url,content_hash,metadata,status,normalized_status)
  VALUES(?, 'Fuente sintética', ?, 'capacitacion', 'Capacitaciones', 'Capacitación con aviso', 'https://example.invalid/training', ?, ?, 'vigente', 'ACTIVE')`)
  .run(trainingId, trainingId, "a".repeat(64), JSON.stringify({ dateStatus: "confirmed", registrationHasTime: true,
    registrationOpensAt: openingAt, availablePreCapacity: 3 }));
privateDb.prepare(`INSERT INTO training_reminders(id,user_id,training_id,publication_id,opens_at,precision,advance_minutes,remind_at,notified)
  VALUES(?,?,?,?,?,?,?,?,0)`)
  .run("synthetic-reminder-a", member.user.user.id, trainingId, trainingId, openingAt, "datetime", 0, remindAt);
privateDb.prepare("INSERT INTO notifications(user_id,publication_id,type,dedupe_key,scheduled_at) VALUES(?,?,'NUEVA_PUBLICACION','synthetic-notice-a',?)")
  .run(member.user.user.id, trainingId, remindAt);
privateDb.prepare("INSERT INTO notifications(user_id,publication_id,type,dedupe_key,scheduled_at) VALUES(?,?,'NUEVA_PUBLICACION','synthetic-notice-b',?)")
  .run(admin.user.user.id, trainingId, remindAt);
const vars = { AUTH_DATABASE_BACKEND: "turso", PUBLIC_APP_BACKEND: "turso", PUBLIC_NEWS_BACKEND: "turso",
  // Isolated synthetic runtime only; production and candidate config keep activation false.
  TURSO_PRODUCTION_ENABLED: "true",
  BETTER_AUTH_SECRET: "synthetic-local-only-secret-at-least-32-characters", BETTER_AUTH_URL: "https://docentetuc.local",
  GOOGLE_CLIENT_ID: "synthetic.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "synthetic-only",
  TURSO_DATABASE_URL: publicUrl, TURSO_READ_AUTH_TOKEN: "synthetic-public", TURSO_PRIVATE_DATABASE_URL: privateUrl,
  TURSO_PRIVATE_AUTH_TOKEN: "synthetic-private", TURSO_PLATFORM_READ_TOKEN: "synthetic-platform",
  TURSO_PLATFORM_API_BASE: `http://127.0.0.1:${port}`, TURSO_LOCAL_SYNTHETIC_MODE: "true",
  CRON_SECRET: "synthetic-cron-only", PUSH_DISPATCH_MODE: "worker", VAPID_PUBLIC_KEY: "synthetic-public",
  VAPID_PRIVATE_KEY: "synthetic-private", VAPID_SUBJECT: "mailto:test@example.invalid",
  AI_PROVIDER: "", AI_API_KEY: "", AI_MODEL: "" };
let worker, aiWorker;
try {
  worker = await unstable_dev("dist/server/worker-entry.mjs", { config: "wrangler.d1-independent.local.jsonc", local: true, bundle: true,
    ip: "127.0.0.1", port: 0, inspectorPort: 0, vars, logLevel: "none",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true } });
  const req = (path, cookie = "", body, method = body ? "POST" : "GET") => fetchWithTimeout(worker, `https://docentetuc.local${path}`, { method,
    headers: { ...(cookie ? { cookie } : {}), ...(body ? { origin: "https://docentetuc.local", "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const memberAppResponse = await req("/api/app", member.cookie);
  assert.equal(memberAppResponse.status, 200, await memberAppResponse.clone().text());
  const memberApp = await memberAppResponse.json(), memberNotifications = memberApp.notifications;
  assert.ok(memberNotifications.some(item => item.dedupe_key === "synthetic-notice-a" && item.title === "Capacitación con aviso"));
  const trainingReminder = memberNotifications.filter(item => item.type === "CAPACITACION_ABRE");
  assert.equal(trainingReminder.length, 1, "one eligible private reminder is visible to its owner");
  const otherAppResponse = await req("/api/app", admin.cookie);
  assert.equal(otherAppResponse.status, 200, await otherAppResponse.clone().text());
  const otherNotifications = (await otherAppResponse.json()).notifications;
  assert.ok(otherNotifications.some(item => item.dedupe_key === "synthetic-notice-b"));
  assert.equal(otherNotifications.some(item => item.dedupe_key === "synthetic-notice-a"), false, "another account's notification is not visible");
  await req("/api/app", member.cookie);
  const reminderKey = `training-reminder:synthetic-reminder-a:${openingAt}:0`;
  assert.equal(privateDb.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND dedupe_key=?")
    .get(member.user.user.id, reminderKey).n, 1, "repeat account loads do not duplicate a reminder");
  assert.equal(privateDb.prepare("SELECT notified FROM training_reminders WHERE id='synthetic-reminder-a'").get().notified, 1);
  const ownedNoticeId = Number(privateDb.prepare("SELECT id FROM notifications WHERE dedupe_key='synthetic-notice-a'").get().id);
  const readOwn = await req("/api/app", member.cookie, { action: "read_notification", id: ownedNoticeId });
  assert.equal(readOwn.status, 200, await readOwn.clone().text());
  assert.equal(privateDb.prepare("SELECT read FROM notifications WHERE dedupe_key='synthetic-notice-a'").get().read, 1);
  assert.equal(privateDb.prepare("SELECT read FROM notifications WHERE dedupe_key='synthetic-notice-b'").get().read, 0,
    "marking a notification read cannot mutate another owner's row");

  const cronHeaders = { "x-docentetuc-cron": vars.CRON_SECRET };
  const usageBeforeUnauthorized = usageCalls;
  const unauthorizedPush = await worker.fetch("https://docentetuc.local/api/push/dispatch", { method: "POST" });
  assert.equal(unauthorizedPush.status, 401);
  assert.equal(usageCalls, usageBeforeUnauthorized, "unauthorized cron does not query the Turso budget API");
  metricsAvailable = false;
  const privateSqlBeforeBlockedPush = privateSqlRequests, usageBeforeBlockedPush = usageCalls;
  const blockedPush = await worker.fetch("https://docentetuc.local/api/push/dispatch", { method: "POST", headers: cronHeaders });
  assert.equal(blockedPush.status, 503);
  assert.equal(usageCalls, usageBeforeBlockedPush + 1);
  assert.equal(privateSqlRequests, privateSqlBeforeBlockedPush, "an unavailable budget stops before private/public Turso queries");
  metricsAvailable = true;
  const usageBeforeAllowedPush = usageCalls, subscriptionBeforeAllowedPush = subscriptionCalls;
  const allowedPush = await worker.fetch("https://docentetuc.local/api/push/dispatch", { method: "POST", headers: cronHeaders });
  assert.equal(allowedPush.status, 200, await allowedPush.clone().text());
  const pushResult = await allowedPush.json();
  assert.equal(pushResult.delivery.sent, 0);
  assert.equal(usageCalls, usageBeforeAllowedPush + 1);
  assert.equal(subscriptionCalls, subscriptionBeforeAllowedPush + 1);
  assert.equal(privateDb.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get().n, 0,
    "the synthetic fixture contains no push endpoint, so dispatch cannot contact a provider");
  assert.equal(privateDb.prepare("SELECT COUNT(*) AS n FROM push_deliveries").get().n, 0);

  assert.equal((await req("/api/admin/news", "", { action: "create_draft" })).status, 401, "unauthenticated mutation denied");
  assert.equal((await req("/api/admin/news", member.cookie, { action: "create_draft" })).status, 403, "non-admin denied");
  const adminCheck = await req("/api/admin/community", admin.cookie);
  assert.equal(adminCheck.status, 200, `admin session/role setup: ${await adminCheck.clone().text()}`);
  const createdResponse = await req("/api/admin/news", admin.cookie, { action: "create_draft", title: "Noticia sintética inicial",
    summary: "Resumen inicial", sourceName: "Fuente sintética", sourceType: "official", url: "https://example.invalid/news" });
  assert.equal(createdResponse.status, 200, `${await createdResponse.clone().text()} localSql=${lastSqlError}`);
  const { id } = await createdResponse.json();
  const detail = async () => { const response = await req(`/api/admin/news?id=${encodeURIComponent(id)}`, admin.cookie); assert.equal(response.status, 200); return response.json(); };
  let item = await detail(); assert.equal(item.item.status, "candidate");
  let response = await req("/api/admin/news", admin.cookie, { action: "edit", id, updatedAt: item.item.updated_at,
    title: "Noticia sintética editada", summary: "Contenido revisado", body: "Texto editorial sintético", topic: "Educación",
    relevance: "informativa", validFrom: null, validUntil: null });
  assert.equal(response.status, 200, await response.clone().text());
  item = await detail();
  response = await req("/api/admin/news", admin.cookie, { action: "approve", id, updatedAt: item.item.updated_at });
  assert.equal(response.status, 200, await response.clone().text());
  item = await detail();
  response = await req("/api/admin/news", admin.cookie, { action: "publish", id, updatedAt: item.item.updated_at });
  assert.equal(response.status, 200, await response.clone().text());
  const queued = Number((await authStore.client.execute("SELECT COUNT(*) AS n FROM turso_public_catalog_outbox WHERE entity_type IN ('news_item','news_source')")).rows[0].n);
  assert.ok(queued >= 2, "publish must enqueue the item and source projection");

  publicDb.exec("INSERT OR IGNORE INTO turso_catalog_sync_lock VALUES(1,'',0);");
  const dbClient = db => ({
    async execute(statement) { const prepared = db.prepare(statement.sql), columns = prepared.columns(), args = statement.args || [];
      if (columns.length) { const rows = prepared.all(...args); return { rows, rowsRead: rows.length, rowsWritten: 0 }; }
      const result = prepared.run(...args); return { rows: [], rowsRead: 0, rowsWritten: Number(result.changes) }; },
    async batch(statements) { db.exec("SAVEPOINT outbox_batch"); try { for (const statement of statements) db.prepare(statement.sql).run(...(statement.args || [])); db.exec("RELEASE outbox_batch"); }
      catch (error) { db.exec("ROLLBACK TO outbox_batch"); db.exec("RELEASE outbox_batch"); throw error; } }, close() {} });
  const outboxEnv = { TURSO_OUTBOX_SYNC_ENABLED: "true", TURSO_OUTBOX_SCOPE: "news", AUTH_DATABASE_BACKEND: "turso",
    TURSO_PRIVATE_DATABASE_URL: "private", TURSO_PRIVATE_AUTH_TOKEN: "private", TURSO_DATABASE_URL: "public",
    TURSO_SYNC_AUTH_TOKEN: "sync", TURSO_PLATFORM_READ_TOKEN: "platform" };
  const sync = () => syncPublicCatalogOutbox(outboxEnv, { checkResourceBudget: async () => ({ ok: true }), now: () => Date.now(),
    randomUUID: () => "synthetic-lock", createClient: ({ url }) => dbClient(url === "private" ? privateDb : publicDb) });
  const projection = await sync(); assert.equal(projection.status, "ok");
  assert.equal(publicDb.prepare("SELECT editorial_title FROM news_items WHERE id=?").get(id).editorial_title, "Noticia sintética editada");
  assert.equal(publicDb.prepare("SELECT COUNT(*) AS n FROM news_sources WHERE news_item_id=?").get(id).n, 1);
  assert.equal(privateDb.prepare("SELECT COUNT(*) AS n FROM turso_public_catalog_outbox").get().n, 0);
  item = await detail();
  response = await req("/api/admin/news", admin.cookie, { action: "source_add", id, updatedAt: item.item.updated_at,
    sourceName: "Segunda fuente sintética", sourceTitle: "Actualización oficial", url: "https://example.invalid/news-update",
    sourceType: "official", isPrimary: false });
  assert.equal(response.status, 200, await response.clone().text());
  const updateProjection = await sync(); assert.equal(updateProjection.status, "ok");
  assert.equal(publicDb.prepare("SELECT COUNT(*) AS n FROM news_sources WHERE news_item_id=?").get(id).n, 2,
    "adding a source to a published item must update its public projection");
  item = await detail();
  response = await req("/api/admin/news", admin.cookie, { action: "archive", id, updatedAt: item.item.updated_at });
  assert.equal(response.status, 200, await response.clone().text());
  const withdrawalProjection = await sync(); assert.equal(withdrawalProjection.status, "ok");
  assert.equal(publicDb.prepare("SELECT COUNT(*) AS n FROM news_items WHERE id=?").get(id).n, 0, "archival must withdraw public projection");
  assert.equal(publicDb.prepare("SELECT COUNT(*) AS n FROM news_sources WHERE news_item_id=?").get(id).n, 0);

  assert.equal((await req("/api/ai/chat", "", { message: "hola" })).status, 401, "AI requires a session");
  assert.equal((await req("/api/ai/chat", member.cookie, { message: "hola" })).status, 503, "unconfigured AI fails closed without Turso private/public access");
  assert.equal(Number((await authStore.client.execute("SELECT COUNT(*) AS n FROM ai_rate_limits")).rows[0].n), 0);
  aiWorker = await unstable_dev("scripts/ai-route-workerd-test-worker.mjs", { config: "wrangler.ai-route-workerd.local.jsonc", local: true, bundle: true,
    ip: "127.0.0.1", port: 0, inspectorPort: 0,
    vars: { ...vars, AI_PROVIDER: "openai", AI_API_KEY: "synthetic-provider-key", AI_MODEL: "synthetic-model" }, logLevel: "none",
    experimental: { disableExperimentalWarning: true, disableDevRegistry: true } });
  const aiRequest = mode => fetchWithTimeout(aiWorker, "https://docentetuc.local/api/ai/chat", { method: "POST",
    headers: { cookie: member.cookie, "content-type": "application/json", "x-synthetic-provider-mode": mode }, body: JSON.stringify({ message: "hola" }) });
  const aiSuccess = await aiRequest("success"); assert.equal(aiSuccess.status, 200, await aiSuccess.clone().text());
  assert.equal((await aiSuccess.json()).answer, "Respuesta del proveedor simulado en Workerd");
  const aiFailure = await aiRequest("failure"); assert.equal(aiFailure.status, 503, await aiFailure.clone().text());
  assert.equal(Number((await authStore.client.execute("SELECT request_count FROM ai_rate_limits WHERE user_bucket LIKE ?", [`${member.user.user.id}:%`])).rows[0].request_count), 2,
    "successful and failing provider calls both account against the user's private rate limit");
  const originalFetch = globalThis.fetch; let simulatedCalls = 0;
  try {
    globalThis.fetch = async (url, init) => { simulatedCalls++; assert.equal(String(url), "https://api.openai.com/v1/responses");
      assert.match(String(init.headers.Authorization), /^Bearer synthetic-provider-key$/);
      return Response.json({ output_text: "Respuesta IA simulada" }); };
    assert.equal(await createAIProvider({ provider: "openai", apiKey: "synthetic-provider-key", model: "synthetic-model" }).generate("Pregunta", "Instrucciones"), "Respuesta IA simulada");
    globalThis.fetch = async () => { simulatedCalls++; return new Response("{}", { status: 503 }); };
    await assert.rejects(() => createAIProvider({ provider: "openai", apiKey: "synthetic-provider-key", model: "synthetic-model" }).generate("Pregunta", "Instrucciones"), error => error.status === 503);
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(simulatedCalls, 2);
  const eventCounts = privateDb.prepare("SELECT action, COUNT(*) AS n FROM news_events WHERE news_item_id=? GROUP BY action ORDER BY action").all(id);
  assert.ok(eventCounts.some(row => row.action === "publish")); assert.ok(eventCounts.some(row => row.action === "archive"));
  console.log(JSON.stringify({ ok: true, d1Binding: "absent", workerd: true, newsLifecycle: { id, createdEditedApprovedPublishedUpdatedWithdrawn: true,
    outboxProjections: [projection.status, updateProjection.status, withdrawalProjection.status], events: eventCounts },
    permissions: { anonymous: 401, member: 403, admin: 200 }, ai: { routeAnonymous: 401, routeUnconfigured: 503,
      routeSimulatedSuccess: aiSuccess.status, routeSimulatedProviderFailure: aiFailure.status,
      providerModuleSuccess: true, providerModule503: true, providerCalls: simulatedCalls,
      rateLimitWrites: 2, note: "The test Worker imports the actual API route and intercepts only the fixed OpenAI URL; all other fetches go to the synthetic local Hrana server." },
    notifications: { ownerIsolation: true, trainingReminderIdempotent: true, markReadOwnerScoped: true,
      pushBudgetBlockedBeforeDatabase: blockedPush.status === 503, allowedDispatchSent: pushResult.delivery.sent, noPushSubscriptions: true },
    publicPrivateSplit: "passed", dataSynthetic: true }));
} finally {
  await aiWorker?.stop(); await worker?.stop(); await new Promise(resolve => server.close(resolve)); privateDb.close(); publicDb.close(); await authStore.client.close();
}
