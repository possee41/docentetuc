import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  adminAISection, adminAndroid, adminConsoleOverview, adminInfrastructure, adminMonetization, adminNotifications,
  adminOpportunities, adminResourceUsage, adminSecurity, adminSources, adminTrainings, adminUsersDirectory,
} from "./admin-console.ts";
import { resetOperationalLedgerCache } from "./operational-status.ts";
import type { CommunityDatabase } from "./community.ts";

const ADMIN = "550e8400-e29b-41d4-a716-446655440000";
const USER = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
const NOW = new Date("2026-12-14T15:00:00.000Z");

function fixture() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE "user"(id TEXT PRIMARY KEY, name TEXT, email TEXT, createdAt TEXT);
    CREATE TABLE "session"(id TEXT, userId TEXT, expiresAt TEXT, token TEXT);
    CREATE TABLE account(userId TEXT);
    CREATE TABLE community_moderators(user_id TEXT PRIMARY KEY, role TEXT, added_at TEXT);
    CREATE TABLE profiles(user_id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE public_profiles(user_id TEXT PRIMARY KEY, display_name TEXT);
    CREATE TABLE account_installations(device_id TEXT PRIMARY KEY, source_user_id TEXT, account_id TEXT, linked_at TEXT);
    CREATE TABLE community_posts(id TEXT PRIMARY KEY);
    CREATE TABLE community_comments(id TEXT PRIMARY KEY);
    CREATE TABLE community_reports(id TEXT PRIMARY KEY, status TEXT);
    CREATE TABLE community_pre_moderation(target_type TEXT, post_id TEXT, comment_id TEXT, decision TEXT);
    CREATE TABLE community_pre_moderation_events(id TEXT PRIMARY KEY, actor_user_id TEXT, action TEXT, created_at TEXT);
    CREATE TABLE community_moderation_events(id TEXT PRIMARY KEY, actor_user_id TEXT, action TEXT, created_at TEXT);
    CREATE TABLE admin_notices(id TEXT PRIMARY KEY, title TEXT, body TEXT, priority TEXT, starts_at TEXT, ends_at TEXT, url TEXT, active INTEGER, created_at TEXT, updated_at TEXT, created_by TEXT, updated_by TEXT);
    CREATE TABLE admin_notice_events(id TEXT PRIMARY KEY, notice_id TEXT, actor_user_id TEXT, action TEXT, created_at TEXT);
    CREATE TABLE news_items(id TEXT PRIMARY KEY, status TEXT);
    CREATE TABLE news_sync_status(id INTEGER PRIMARY KEY, last_attempt_at TEXT, last_successful_at TEXT, status TEXT, sources_json TEXT, pending_candidates INTEGER);
    CREATE TABLE news_automation_control(id INTEGER PRIMARY KEY, auto_publish_enabled INTEGER, policy_version TEXT, updated_at TEXT);
    CREATE TABLE news_events(id TEXT PRIMARY KEY, news_item_id TEXT, actor_user_id TEXT, actor_kind TEXT, action TEXT, created_at TEXT);
    CREATE TABLE push_deliveries(id INTEGER PRIMARY KEY, endpoint TEXT, notification_id INTEGER, event_key TEXT, status TEXT, attempts INTEGER, failure_reason TEXT, created_at TEXT, scheduled_at TEXT, attempted_at TEXT, accepted_at TEXT);
    CREATE TABLE push_subscriptions(endpoint TEXT PRIMARY KEY, user_id TEXT, device_id TEXT, user_agent TEXT, active INTEGER);
    CREATE TABLE push_preferences(user_id TEXT PRIMARY KEY, enabled INTEGER);
    CREATE TABLE ai_rate_limits(user_bucket TEXT PRIMARY KEY, request_count INTEGER, expires_at TEXT);
    CREATE TABLE saved_publications(user_id TEXT, publication_id TEXT);
    CREATE TABLE manual_events(id TEXT PRIMARY KEY, user_id TEXT);
    CREATE TABLE fdci_automation_control(id INTEGER PRIMARY KEY, status TEXT, last_result TEXT);
    CREATE TABLE fdci_import_checkpoint(id INTEGER PRIMARY KEY, revision INTEGER, cycle INTEGER, last_cycle_status TEXT, last_completed_at TEXT,
      failures INTEGER NOT NULL DEFAULT 0, last_error_code TEXT);
    CREATE TABLE fdci_delta_queue(id INTEGER PRIMARY KEY);
    CREATE TABLE juntas_import_checkpoint(root_id TEXT PRIMARY KEY, category TEXT, status TEXT, last_attempt_at TEXT,
      last_success_at TEXT, error_code TEXT, lease_owner TEXT, lease_until TEXT, state_json TEXT);
    CREATE TABLE publications(id TEXT PRIMARY KEY, source TEXT, kind TEXT, category TEXT, title TEXT, status TEXT,
      normalized_status TEXT, source_status TEXT, junta TEXT, level TEXT, location TEXT, character TEXT,
      starts_at TEXT, ends_at TEXT, registration_open_at TEXT, registration_close_at TEXT, expires_at TEXT,
      official_url TEXT, source_published_at TEXT, updated_at TEXT, metadata TEXT, removed_at TEXT);
    CREATE TABLE sync_state(source TEXT PRIMARY KEY, synced_at TEXT, last_attempt_at TEXT, last_successful_sync_at TEXT,
      sync_status TEXT, item_count INTEGER, error_code TEXT);
  `);
  const insertUser = raw.prepare('INSERT INTO "user" VALUES(?,?,?,?)');
  insertUser.run(ADMIN, "Admin Local", "admin@example.invalid", "2026-12-01T10:00:00.000Z");
  insertUser.run(USER, "Docente Local", "docente@example.invalid", "2026-12-10T10:00:00.000Z");
  raw.exec(`
    INSERT INTO "session" VALUES('s1','${ADMIN}','2026-12-20T10:00:00.000Z','secret-session-token');
    INSERT INTO "session" VALUES('s2','${USER}','2026-11-01T10:00:00.000Z','expired-token');
    INSERT INTO account VALUES('${ADMIN}');
    INSERT INTO community_moderators VALUES('${ADMIN}','admin','2026-12-02T10:00:00.000Z');
    INSERT INTO profiles VALUES('${USER}','Docente Local');
    INSERT INTO public_profiles VALUES('${USER}','Docente');
    INSERT INTO account_installations VALUES('device-secret-1','${USER}','${ADMIN}','2026-12-03T10:00:00.000Z');
    INSERT INTO community_posts VALUES('p1');
    INSERT INTO community_reports VALUES('r1','open');
    INSERT INTO community_pre_moderation VALUES('post','p2',NULL,'pending_review');
    INSERT INTO admin_notices VALUES('n1','Aviso activo','Texto','normal',NULL,NULL,NULL,1,'2026-12-01','2026-12-01','${ADMIN}','${ADMIN}');
    INSERT INTO news_items VALUES('news-1','published');
    INSERT INTO news_items VALUES('news-2','candidate');
    INSERT INTO news_items VALUES('news-3','approved');
    INSERT INTO news_sync_status VALUES(1,'2026-12-14T14:00:00.000Z','2026-12-14T14:00:00.000Z','success','[]',1);
    INSERT INTO news_automation_control VALUES(1,0,'news-auto-v1','2026-12-14T13:00:00.000Z');
    INSERT INTO news_events VALUES('ne1','news-2','${ADMIN}','admin','create_candidate','2026-12-14T14:30:00.000Z');
    INSERT INTO admin_notice_events VALUES('ae1','n1','${ADMIN}','create','2026-12-14T14:20:00.000Z');
    INSERT INTO community_pre_moderation_events VALUES('pe1','${ADMIN}','manual_approved','2026-12-14T14:10:00.000Z');
    INSERT INTO community_moderation_events VALUES('me1',NULL,'hide','2026-12-14T14:05:00.000Z');
    INSERT INTO push_deliveries VALUES(1,'https://push.example.invalid/SECRET_ENDPOINT',1,'notice:n1','sent',1,'NO_EXPONER','2026-12-14T12:00:00Z','2026-12-14T12:00:00Z','2026-12-14T12:01:00Z','2026-12-14T12:01:01Z');
    INSERT INTO push_deliveries VALUES(2,'https://push.example.invalid/SECRET_ENDPOINT_2',1,'manual:m1','failed',3,'PUSH_503','2026-12-14T12:00:00Z','2026-12-14T12:00:00Z','2026-12-14T12:02:00Z',NULL);
    INSERT INTO push_deliveries VALUES(3,'https://push.example.invalid/SECRET_ENDPOINT_3',1,'agenda:1','skipped',0,'PUSH_DISABLED','2026-12-14T12:00:00Z','2026-12-14T12:00:00Z',NULL,NULL);
    INSERT INTO push_subscriptions VALUES('sub-secret-1','${USER}','device-secret-1','Mozilla Android 14',1);
    INSERT INTO push_subscriptions VALUES('sub-secret-2','${ADMIN}','device-2','Mozilla iPhone',1);
    INSERT INTO push_subscriptions VALUES('sub-secret-3','${ADMIN}','device-3','Mozilla Windows',0);
    INSERT INTO push_preferences VALUES('${USER}',1);
    INSERT INTO push_preferences VALUES('${ADMIN}',1);
    INSERT INTO ai_rate_limits VALUES('bucket-1',4,'2099-01-01T00:00:00.000Z');
    INSERT INTO saved_publications VALUES('${USER}','pub-1');
    INSERT INTO manual_events VALUES('ev1','${USER}');
    INSERT INTO fdci_automation_control VALUES(1,'HALTED','raw error secret token');
    INSERT INTO fdci_import_checkpoint(id,revision,cycle,last_cycle_status,last_completed_at) VALUES(1,7,2,'OK','2026-12-12T17:00:23Z');
  `);
  const publication = raw.prepare(`INSERT INTO publications
    (id,source,kind,category,title,status,normalized_status,source_status,junta,level,location,character,starts_at,ends_at,
     registration_open_at,registration_close_at,expires_at,official_url,source_published_at,updated_at,metadata,removed_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  publication.run("sime:1", "SIME", "vacante", "Vacante", "Vacante activa", "vigente", "ACTIVE", "abierta", "Nivel Primario", "", "San Miguel", "",
    null, null, null, null, null, "https://sime.example.invalid/1", "2026-12-12T12:00:00Z", "2026-12-13T12:00:00Z", "{}", null);
  publication.run("sime:2", "SIME", "vacante", "Procedimiento pendiente de verificar", "Procedimiento a verificar", "vigente", "UNKNOWN", "abierta", "", "", "", "",
    null, null, null, null, null, "https://sime.example.invalid/2", "2026-12-12T12:00:00Z", "2026-12-13T12:00:00Z", "{}", null);
  publication.run("juntas:1", "Padrones y Comunicados", "junta", "Llamados abiertos", "Llamado vigente", "vigente", "ACTIVE", "publicado", "", "", "", "",
    null, null, null, null, null, "https://docs.example.invalid/llamado", "2026-12-10T12:00:00Z", "2026-12-13T12:00:00Z", "{}", null);
  publication.run("juntas:2", "Padrones y Comunicados", "junta", "Actos de designación", "Acto vigente", "vigente", "ACTIVE", "publicado", "", "", "", "",
    null, null, null, null, null, "https://docs.example.invalid/acto", "2026-12-10T12:00:00Z", "2026-12-13T12:00:00Z", "{}", null);
  publication.run("juntas:3", "Padrones y Comunicados", "junta", "Clasificación pendiente", "Documento sin clasificar", "vigente", "UNKNOWN", "publicado", "", "", "", "",
    null, null, null, null, null, "https://docs.example.invalid/pendiente", "2026-12-10T12:00:00Z", "2026-12-13T12:00:00Z", "{}", null);
  publication.run("juntas:4", "Padrones y Comunicados", "junta", "Padrones", "Padrón", "vigente", "UNKNOWN", "publicado", "", "", "", "",
    null, null, null, null, null, "https://docs.example.invalid/padron", "2026-12-10T12:00:00Z", "2026-12-13T12:00:00Z", "{}", null);
  publication.run("fdci:1", "Capacitación Docente", "capacitacion", "Capacitación", "Curso activo", "vigente", "ACTIVE", "abierta", "", "", "", "",
    null, null, "2026-12-01T12:00:00Z", "2026-12-30T12:00:00Z", null, "https://fdci.example.invalid/1", "2026-12-11T12:00:00Z", "2026-12-13T12:00:00Z", "{}", null);
  publication.run("fdci:2", "Capacitación Docente", "capacitacion", "Capacitación", "Curso sin fecha", "vigente", "UNKNOWN", "abierta", "", "", "", "",
    null, null, null, null, null, "javascript:alert(1)", "2026-12-11T12:00:00Z", "2026-12-13T12:00:00Z", "{}", null);
  publication.run("infod:1", "INFoD / AulaS-TIC", "capacitacion", "Curso", "Curso finalizado", "finalizado", "CLOSED", "cerrada", "", "", "", "",
    null, null, null, null, null, "https://infod.example.invalid/1", "2026-12-11T12:00:00Z", "2026-12-13T12:00:00Z", "{}", null);
  publication.run("cenet:1", "CeNET / INET", "capacitacion", "Curso", "Curso sin fecha CeNET", "vigente", "UNKNOWN", "abierta", "", "", "", "",
    null, null, null, null, null, "https://cenet.example.invalid/1", "2026-12-11T12:00:00Z", "2026-12-13T12:00:00Z", "{}", null);
  const sync = raw.prepare("INSERT INTO sync_state VALUES(?,?,?,?,?,?,?)");
  sync.run("SIME", "2026-12-14T14:00:00Z", "2026-12-14T14:00:00Z", "2026-12-14T14:00:00Z", "OK", 2, null);
  sync.run("Capacitación Docente", "2026-12-01T14:00:00Z", "2026-12-01T14:00:00Z", "2026-12-01T14:00:00Z", "OK", 2, null);
  sync.run("INFoD / AulaS-TIC", "2026-12-14T14:00:00Z", "2026-12-14T14:00:00Z", "2026-12-14T14:00:00Z", "PARTIAL", 1, null);
  sync.run("CeNET / INET", "2026-12-14T14:00:00Z", "2026-12-14T14:00:00Z", "2026-12-14T14:00:00Z", "NETWORK_ERROR", 0, "NETWORK_ERROR");
  const database = {
    prepare(sql: string) {
      return { bind(...values: unknown[]) {
        const args = values as (null | number | bigint | string | Uint8Array)[];
        return { first: async <T>() => raw.prepare(sql).get(...args) as T | null,
          all: async <T>() => ({ results: raw.prepare(sql).all(...args) as T[] }),
          run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }) };
      } };
    },
  } as CommunityDatabase;
  return { raw, database };
}

const forbidden = (payload: unknown) => {
  const serialized = JSON.stringify(payload);
  for (const secret of ["secret-session-token", "expired-token", "SECRET_ENDPOINT", "NO_EXPONER", "device-secret-1", "sub-secret-1", "TOKEN_SECRETO", "AI_KEY_SECRET"]) {
    assert.equal(serialized.includes(secret), false, `No debe exponer ${secret}`);
  }
};

test("resumen general reúne tareas, fuentes, servicios y actividad sin secretos", async () => {
  const { raw, database } = fixture();
  try {
    const overview = await adminConsoleOverview(database, database, {}, NOW);
    assert.equal(overview.counts.users, 2);
    assert.equal(overview.counts.activeSessions, 1);
    assert.equal(overview.counts.profiles, 1);
    assert.equal(overview.counts.openReports, 1);
    assert.equal(overview.counts.pendingPreModeration, 1);
    assert.equal(overview.counts.newsPublished, 1);
    assert.equal(overview.counts.newsCandidates, 1);
    assert.equal(overview.counts.activeNotices, 1);
    assert.equal(overview.opportunities.sime.total, 2);
    assert.equal(overview.opportunities.sime.active, 1);
    assert.equal(overview.opportunities.calls.active, 1);
    assert.equal(overview.trainings.total, 4);
    assert.equal(overview.trainings.active, 1);
    assert.equal(overview.trainings.unknown, 2);
    assert.equal(overview.sources.operational, 1);
    assert.ok(overview.sources.degraded >= 2);
    assert.ok(overview.sources.degraded + overview.sources.unknown >= 2);
    assert.equal(overview.services.notifications.status, "disabled");
    assert.equal(overview.services.notifications.mode, "disabled");
    assert.equal(overview.services.publicCatalog.status, "degraded");
    const tasks = Object.fromEntries(overview.tasks.map((task) => [task.id, task.count]));
    assert.equal(tasks["news-candidates"], 1);
    assert.equal(tasks["community-reports"], 1);
    assert.equal(tasks.push, 1);
    assert.equal(overview.services.notifications.deliveries.failed, 1);
    assert.equal(overview.services.news.autoPublishEnabled, false);
    assert.equal(overview.resources.available, false);
    assert.ok(overview.recent.some((item) => item.area === "Noticias"));
    forbidden(overview);
  } finally { raw.close(); }
});

test("directorio de usuarios busca, separa roles y no inventa último acceso", async () => {
  const { raw, database } = fixture();
  try {
    const all = await adminUsersDirectory(database, "", NOW);
    assert.equal(all.items.length, 2);
    assert.equal(all.stats.total, 2);
    assert.equal(all.stats.activeSessions, 1);
    assert.equal(all.stats.admins, 1);
    assert.equal(all.stats.linkedInstallations, 1);
    assert.ok(all.items.every((item) => item.lastAccess === null));
    const searched = await adminUsersDirectory(database, "docente", NOW);
    assert.equal(searched.items.length, 1);
    assert.equal(searched.items[0].email, "docente@example.invalid");
    assert.equal(searched.items[0].hasPrivateProfile, true);
    assert.equal(searched.items[0].hasPublicProfile, true);
    assert.equal(searched.items[0].hasGoogleAccount, false);
    const admin = all.items.find((item) => item.email === "admin@example.invalid");
    assert.equal(admin?.role, "admin");
    assert.equal(admin?.hasGoogleAccount, true);
    forbidden(all);
  } finally { raw.close(); }
});

test("oportunidades filtra por pestaña, estado y búsqueda con enlaces HTTPS", async () => {
  const { raw, database } = fixture();
  try {
    const sime = await adminOpportunities(database, new URLSearchParams("tab=sime"), NOW);
    assert.equal(sime.items.length, 2);
    assert.ok(sime.items.every((item) => item.source === "SIME"));
    const active = await adminOpportunities(database, new URLSearchParams("tab=sime&status=ACTIVE"), NOW);
    assert.equal(active.items.length, 1);
    assert.equal(active.items[0].title, "Vacante activa");
    const searched = await adminOpportunities(database, new URLSearchParams("tab=all&q=Padr%C3%B3n"), NOW);
    assert.equal(searched.items.length, 1);
    const issues = sime.issues.map((issue) => issue.id);
    assert.ok(issues.includes("sime-missing-end"));
    assert.ok(issues.includes("pending-classification"));
    const unknownUrl = await adminTrainings(database, database, new URLSearchParams("q=Curso+sin+fecha"), NOW);
    assert.equal(unknownUrl.items[0].officialUrl, null);
    forbidden({ sime, active, searched });
  } finally { raw.close(); }
});

test("capacitaciones resume plataformas, estados y control FDCI saneado", async () => {
  const { raw, database } = fixture();
  try {
    const result = await adminTrainings(database, database, new URLSearchParams(), NOW);
    assert.equal(result.summary.total, 4);
    assert.equal(result.summary.active, 1);
    assert.equal(result.summary.closed, 1);
    assert.equal(result.summary.unknown, 2);
    assert.equal(result.summary.platforms.length, 3);
    const fdci = result.summary.platforms.find((item) => item.source === "Capacitación Docente");
    assert.equal(fdci?.label, "FDCI · Capacitación Docente");
    assert.equal(result.fdciControl.status, "HALTED");
    assert.equal(result.fdciControl.lastResult, null);
    assert.equal(result.sync.length, 3);
    const filtered = await adminTrainings(database, database, new URLSearchParams("source=INFoD&status=CLOSED"), NOW);
    assert.equal(filtered.items.length, 1);
    forbidden(result);
  } finally { raw.close(); }
});

test("fuentes informa salud, automatizaciones y límites sin prometer horarios", async () => {
  const { raw, database } = fixture();
  try {
    const result = await adminSources(database, database, NOW);
    const bySource = Object.fromEntries(result.sources.map((row) => [row.source, row]));
    assert.equal(bySource.SIME.health.state, "operational");
    assert.equal(bySource["Capacitación Docente"].health.state, "disabled");
    assert.equal(bySource["Capacitación Docente"].lifecycle, "manual");
    assert.equal(bySource["INFoD / AulaS-TIC"].health.state, "degraded");
    assert.equal(bySource["INFoD / AulaS-TIC"].health.label, "Recorrido parcial");
    assert.equal(bySource["CeNET / INET"].health.state, "degraded");
    assert.equal(bySource["CeNET / INET"].errorCode, "NETWORK_ERROR");
    assert.equal(bySource["Padrones y Comunicados"].health.state, "unknown");
    assert.equal(bySource["Llamados abiertos"].health.state, "disabled");
    assert.equal(bySource["Llamados abiertos"].lifecycle, "legacy");
    assert.equal(bySource["Información oficial Tucumán"].health.state, "disabled");
    assert.equal(bySource["Información oficial Tucumán"].lifecycle, "static");
    assert.equal(bySource.Resoluciones.health.state, "disabled");
    assert.equal(result.sources.length, 10);
    assert.equal(result.news.autoPublishEnabled, false);
    assert.equal(result.news.pendingCandidates, 1);
    assert.equal(result.fdci.controlStatus, "HALTED");
    assert.equal(result.fdci.checkpointRevision, 7);
    assert.equal(result.fdci.pendingQueue, 0);
    assert.ok(result.notes.some((note) => note.includes("checkpoints reales")));
    forbidden(result);
  } finally { raw.close(); }
});

test("notificaciones muestra historial agregado sin destinos, tokens ni envío masivo", async () => {
  const { raw, database } = fixture();
  try {
    const result = await adminNotifications(database, {}, NOW);
    assert.equal(result.mode, "disabled");
    assert.equal(result.massSendAvailable, false);
    assert.equal(result.subscriptions.total, 3);
    assert.equal(result.subscriptions.active, 2);
    assert.deepEqual(result.subscriptions.byPlatform, { android: 1, ios: 1, desktop: 0, unknown: 0 });
    assert.equal(result.subscriptions.preferencesEnabled, 2);
    assert.equal(result.history.length, 3);
    assert.equal(result.history.find((item) => item.errorCode === "PUSH_503")?.category, "Evento manual");
    assert.equal(result.history.some((item) => item.errorCode === "PUSH_DISABLED"), false);
    assert.ok(result.segmentationNote.includes("No hay segmentos guardados ni envío masivo"));
    forbidden(result);
  } finally { raw.close(); }
});

test("IA, infraestructura y seguridad no exponen credenciales y marcan métricas no disponibles", async () => {
  const { raw, database } = fixture();
  const settings = {
    AI_PROVIDER: "gemini", AI_MODEL: "modelo-prueba", AI_API_KEY: "AI_KEY_SECRET", PUBLIC_APP_BACKEND: "turso",
    AUTH_DATABASE_BACKEND: "turso", TURSO_PLATFORM_READ_TOKEN: "TOKEN_SECRETO", VAPID_PRIVATE_KEY: "VAPID_SECRETO",
  };
  try {
    const ai = await adminAISection(database, database, settings, NOW);
    assert.equal(ai.available, true);
    assert.equal(ai.recentRequests, 4);
    assert.equal(ai.knowledgeSources.length, 4);
    assert.ok(ai.privacyNote.includes("no muestra claves"));
    const infra = await adminInfrastructure(database, database, {}, NOW);
    assert.equal(infra.resources.available, false);
    assert.equal(infra.resources.reason, "PLATFORM_TOKEN_REQUIRED");
    assert.equal(infra.resources.metrics.length, 0);
    assert.equal(infra.backends.publicCatalog, "No especificado");
    assert.equal(infra.dataVolume.publicRecords, 10);
    assert.equal(infra.worker.version, null);
    const security = await adminSecurity(database, settings, NOW);
    assert.equal(security.admins.length, 1);
    assert.equal(security.admins[0].role, "admin");
    assert.equal(security.admins[0].email, "admin@example.invalid");
    assert.ok(security.unavailable.some((item) => item.includes("Cambio de rol")));
    assert.ok(security.controls.some((item) => item.includes("mismo origen")));
    forbidden({ ai, infra, security });
    assert.equal(JSON.stringify(infra).includes("VAPID"), false);
  } finally { raw.close(); }
});

test("consumo Turso usa fuente, fecha y métricas reales cuando la API responde", async () => {
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/usage")) return new Response(JSON.stringify({ organization: { usage: {
      rows_read: 1_000, rows_written: 200, storage_bytes: 1_048_576, bytes_synced: 2_048,
    } } }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.endsWith("/subscription")) return new Response(JSON.stringify({ subscription: { plan: "free", overages: false } }), { status: 200, headers: { "Content-Type": "application/json" } });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  const result = await adminResourceUsage({ TURSO_PLATFORM_READ_TOKEN: "TOKEN_SECRETO" }, { fetcher, now: NOW.getTime(), bypassCache: true });
  assert.equal(result.available, true);
  assert.equal(result.plan, "free");
  assert.equal(result.checkedAt, NOW.toISOString());
  assert.equal(result.source, "API de organización de Turso");
  assert.equal(result.metrics.length, 4);
  const storage = result.metrics.find((metric) => metric.key === "storage_bytes");
  assert.equal(storage?.used, 1_048_576);
  assert.equal(JSON.stringify(result).includes("TOKEN_SECRETO"), false);
});

test("bajo consumo no se presenta como verificado", async () => {
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/usage")) return new Response(JSON.stringify({ organization: { usage: {
      rows_read: 490_000_000, rows_written: 200, storage_bytes: 1_048_576, bytes_synced: 2_048,
    } } }), { status: 200 });
    return new Response(JSON.stringify({ subscription: { plan: "free", overages: false } }), { status: 200 });
  }) as typeof fetch;
  const result = await adminResourceUsage({ TURSO_PLATFORM_READ_TOKEN: "TOKEN_SECRETO" }, { fetcher, now: NOW.getTime(), bypassCache: true });
  assert.equal(result.available, false);
  assert.equal(result.reason, "USAGE_HEADROOM_LOW");
  assert.equal(result.metrics.length, 1);
  assert.match(result.message, /umbral de resguardo/u);
});

test("Android y monetización futura informan límites y no simulan funciones activas", () => {
  const android = adminAndroid(NOW);
  assert.equal(android.packageId, "ar.com.docentetuc.app");
  assert.equal(android.versionName, "1.3.0");
  assert.equal(android.versionCode, 13);
  assert.equal(android.metrics.installations, null);
  assert.equal(android.exclusiveFeatures.length, 0);
  assert.ok(android.notes.some((note) => note.includes("no envía telemetría")));
  const money = adminMonetization(NOW);
  assert.equal(money.paymentsEnabled, false);
  assert.equal(money.activePlans.length, 0);
  assert.ok(money.planned.every((item) => item.active === false));
});

test("ruta de datos exige administrador y expone todas las áreas nuevas", () => {
  const route = readFileSync(new URL("../app/api/admin/data/route.ts", import.meta.url), "utf8");
  assert.ok(route.indexOf("await authorizedAdmin(request)") < route.indexOf('section === "overview"'));
  for (const section of ["overview", "growth", "directory", "opportunities", "trainings", "sources", "notifications", "ai", "android", "monetization", "infrastructure", "security", "dashboard", "users", "publications", "sync", "config"]) {
    assert.ok(route.includes(`section === "${section}"`), `Falta la sección ${section}`);
  }
  for (const legacy of ["adminDashboard", "adminUsers", "adminPublications", "adminSyncStatus", "adminConfiguration"]) {
    assert.ok(route.includes(legacy), `Se conserva ${legacy}`);
  }
  assert.equal(route.includes("VAPID_PRIVATE_KEY"), false);
  assert.equal(route.includes("BETTER_AUTH_SECRET"), false);
});

test("panel Admin 1.0 conserva módulos, navegación agrupada, tema y avisos reales", () => {
  const panel = readFileSync(new URL("../components/admin-panel.tsx", import.meta.url), "utf8");
  const sections = readFileSync(new URL("../components/admin/admin-sections.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../app/admin/admin.css", import.meta.url), "utf8");
  assert.match(panel, /section === "news" && <NewsAdminPanel \/>/);
  assert.match(panel, /<CommunityAdminPanel embedded \/>/);
  assert.match(panel, /docentetuc-logo-dark\.webp/);
  for (const label of ["Resumen general", "Estadísticas y crecimiento", "Usuarios", "Oportunidades docentes", "Capacitaciones", "Noticias", "Avisos de Inicio",
    "Comunidad", "Fuentes y automatizaciones", "Notificaciones", "IA", "Android", "Monetización futura", "Infraestructura y consumo", "Seguridad y configuración"]) {
    assert.ok(panel.includes(label), `Falta el área ${label}`);
  }
  assert.match(panel, /aria-pressed=\{preference === value\}/);
  assert.ok(panel.includes("DocenteTuc Admin 3.0"));
  assert.ok(sections.includes("No existe una interfaz para enviar notificaciones masivas"));
  assert.ok(sections.includes("No hay cobros, planes comerciales definitivos ni integraciones de pago activas"));
  assert.ok(sections.includes("Diagnóstico técnico"));
  assert.ok(css.includes(".dt-admin {"));
  assert.ok(css.includes("[data-theme=\"dark\"] .dt-admin"));
  assert.ok(css.includes("@media (max-width: 960px)"));
  assert.equal(/^\s*body\s*\{/m.test(css), false);
});

test("Estadísticas y crecimiento separa cuentas, perfiles, instalaciones y métricas no disponibles", () => {
  const sections = readFileSync(new URL("../components/admin/admin-sections.tsx", import.meta.url), "utf8");
  const growth = readFileSync(new URL("../lib/admin-growth.ts", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../components/admin-panel.tsx", import.meta.url), "utf8");
  for (const marker of [
    "Estadísticas y crecimiento", "Cuentas registradas", "no administradoras", "no se etiquetan automáticamente como docentes",
    "Altas últimos 7 días", "Altas últimos 30 días", "Cuentas con sesión no vencida", "no equivale a usuarios activos",
    "Perfiles personalizados", "Perfiles automáticos vacíos", "Instalaciones vinculadas", "Credenciales de instalación",
    "no son descargas ni personas", "Suscripciones activas", "Plataforma aproximada", "Despacho de notificaciones",
    "No disponible", "No se implementó seguimiento nuevo de visitantes",
  ]) assert.ok(sections.includes(marker), `Falta el marcador de crecimiento: ${marker}`);
  for (const marker of ["Visitantes únicos", "Visitantes anónimos únicos", "Cuentas activas diarias, semanales y mensuales", "Personas alcanzadas por push"]) {
    assert.ok(growth.includes(marker), `Falta el motivo no disponible: ${marker}`);
  }
  for (const obsolete of ["Perfil docente completo", "Sin perfil docente", "Perfiles docentes"]) assert.equal(sections.includes(obsolete), false, `No debe conservarse el texto engañoso: ${obsolete}`);
  assert.match(panel, /section === "growth" && <GrowthSection \/>/);
  assert.equal(panel.includes("DocenteTuc Admin 1.0"), false);
});

test("fechas mixtas no rompen sesiones ni altas y el directorio ordena por fecha normalizada", async () => {
  const { raw, database } = fixture();
  try {
    raw.prepare('UPDATE "user" SET createdAt=? WHERE email=?').run(Date.parse("2026-12-12T10:00:00.000Z"), "admin@example.invalid");
    raw.prepare("UPDATE session SET expiresAt=? WHERE id='s1'").run(Date.parse("2026-12-20T10:00:00.000Z"));
    raw.prepare('INSERT INTO "session" VALUES(?,?,?,?)').run("s3", USER, Date.parse("2026-12-21T10:00:00.000Z"), "token");
    const directory = await adminUsersDirectory(database, "", NOW);
    assert.equal(directory.stats.activeSessions, 2);
    assert.equal(directory.stats.activeSessionRows, 2);
    assert.equal(directory.stats.last7, 2);
    assert.equal(directory.stats.last30, 2);
    assert.equal(directory.items[0].email, "admin@example.invalid");
    assert.equal(directory.items[1].email, "docente@example.invalid");
    assert.equal(directory.items[1].profileKind, "personalized");
    assert.equal(directory.items[0].profileKind, "none");
    assert.equal(directory.items.find((item) => item.email === "docente@example.invalid")?.hasNonExpiredSession, true);
    const overview = await adminConsoleOverview(database, database, {}, NOW);
    assert.equal(overview.counts.users, 2);
    assert.equal(overview.counts.activeSessions, 2);
    forbidden({ directory, overview });
  } finally { raw.close(); }
});

test("fuentes distingue Juntas parciales, registros históricos, estáticos y frescura diaria", async () => {
  const { raw, database } = fixture();
  try {
    const juntas = raw.prepare(`INSERT INTO juntas_import_checkpoint
      (root_id,category,status,last_attempt_at,last_success_at,error_code,lease_owner,lease_until,state_json)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    juntas.run("pad-primaria","Padrones","PARTIAL","2026-12-14T14:50:00Z","2026-12-13T14:00:00Z",null,null,null,JSON.stringify({ queue: Array(33).fill({ id: "folder" }) }));
    juntas.run("pad-secundaria","Padrones","OK","2026-12-14T14:55:00Z","2026-12-14T14:30:00Z",null,null,null,"{}");
    juntas.run("com-tecnica","Comunicados","PARTIAL","2026-12-14T14:58:00Z","2026-12-13T14:00:00Z",null,null,null,JSON.stringify({ docIndex: 3, queue: [] }));
    raw.prepare("UPDATE sync_state SET last_successful_sync_at=?, last_attempt_at=? WHERE source='SIME'").run("2026-12-13T01:00:00Z","2026-12-13T01:00:00Z");
    const result = await adminSources(database, database, { LEGACY_SYNC_PAUSED: "true" }, NOW);
    const bySource = Object.fromEntries(result.sources.map((row) => [row.source, row]));
    assert.equal(bySource.SIME.health.state, "degraded");
    assert.equal(bySource.SIME.health.subtype, "stale");
    assert.match(bySource.SIME.health.reason, /26 h/);
    assert.equal(bySource.Padrones.health.state, "degraded");
    assert.match(bySource.Padrones.pendingNote, /1 de 2 raíces/);
    assert.match(bySource.Padrones.pendingNote, /33 carpetas en cola/);
    assert.equal(bySource.Comunicados.health.state, "degraded");
    assert.match(bySource.Comunicados.pendingNote, /1 documento en curso/);
    assert.equal(bySource.Comunicados.lifecycle, "active");
    assert.equal(bySource.Comunicados.label, "Juntas · comunicados");
    assert.equal(bySource["Padrones y Comunicados"].health.state, "degraded");
    assert.match(bySource["Padrones y Comunicados"].health.reason, /corte inicial/);
    assert.equal(bySource["Llamados abiertos"].health.state, "disabled");
    assert.equal(bySource.Resoluciones.lifecycle, "legacy");
    assert.equal(bySource["Información oficial Tucumán"].lifecycle, "static");
    assert.equal(bySource["Capacitación Docente"].lifecycle, "manual");
  } finally { raw.close(); }
});

test("fuentes y resumen usan el ledger operativo para intento real, pendientes y causa sin exponer token ni datos privados", async () => {
  const { raw, database } = fixture();
  resetOperationalLedgerCache();
  try {
    const token = "ghp_TEST_SECRET_TOKEN_0123456789ABCDEF";
    const calls: { url: string; init?: RequestInit }[] = [];
    const ledger = (source: string, data: Record<string, unknown>) => ({
      sha256: "ignored",
      data: {
        format: 1, repository: "possee41/docentetuc", source,
        owner: "PRIVATE_OWNER",
        queue: { "sime:1": { title: "PRIVATE_TITLE", url: "https://private.invalid/item" } },
        ...data,
      },
    });
    const responses: Record<string, unknown> = {
      sime: ledger("sime", {
        lastAttemptAt: "2026-12-14T14:50:00.000Z", lastSuccessAt: "2026-12-14T14:30:00.000Z", pending: 4,
        lastRun: { at: "2026-12-14T14:50:00.000Z", completed: false, code: "DAILY_SOURCE_INCOMPLETE", processed: 0, pending: 4, raw: "PRIVATE_RAW_ERROR" },
        simeMaintenance: { attemptedAt: "2026-12-13T15:00:00.000Z", boardErrors: [{ board: 1, code: "TIMEOUT" }] },
      }),
      infd: ledger("infd", { lastAttemptAt: "2026-12-14T14:50:00.000Z", lastSuccessAt: "2026-12-14T14:50:00.000Z", pending: 0 }),
      cenet: ledger("cenet", { lastAttemptAt: "2026-12-14T14:55:00.000Z", lastSuccessAt: "2026-12-14T14:55:00.000Z", pending: 0 }),
      news: ledger("news", {
        lastAttemptAt: "2026-12-14T14:58:00.000Z", lastSuccessAt: "2026-12-14T14:55:00.000Z", pending: 2, newsCollectionComplete: true,
        newsFeeds: { ministry: { status: "ERROR", errorType: "TIMEOUT", error: "PRIVATE_LEDGER_ERROR" }, atep: { status: "OK" } },
      }),
    };
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      for (const source of ["sime", "infd", "cenet", "news"]) {
        if (url.endsWith(`/daily-state-production-${source}/${source}.json`)) {
          return new Response(JSON.stringify(responses[source]), { status: 200, headers: { "Content-Type": "application/json" } });
        }
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    const settings = { GITHUB_AUTOMATION_TOKEN: token };
    const result = await adminSources(database, database, settings, NOW, fetcher);
    const bySource = Object.fromEntries(result.sources.map((row) => [row.source, row]));
    assert.equal(bySource.SIME.operational?.condition, "external_error");
    assert.equal(bySource.SIME.operational?.lastAttemptAt, "2026-12-14T14:50:00.000Z");
    assert.equal(bySource.SIME.operational?.lastAttemptSource, "Ledger operativo de la automatización (GitHub)");
    assert.equal(bySource.SIME.operational?.lastSuccessAt, "2026-12-14T14:30:00.000Z");
    assert.equal(bySource.SIME.operational?.lastSuccessSource, "Ledger operativo de la automatización (GitHub)");
    assert.equal(bySource.SIME.operational?.pendingCount, 4);
    assert.equal(bySource.SIME.operational?.pendingSource, "Ledger operativo de la automatización (GitHub)");
    assert.equal(bySource.SIME.operational?.lastFailure?.confirmed, true);
    assert.equal(bySource.SIME.operational?.lastFailure?.code, "DAILY_SOURCE_INCOMPLETE");
    assert.equal(bySource.SIME.operational?.lastFailure?.codes.includes("TIMEOUT"), false, "ignora mantenimiento vencido");
    assert.equal(bySource.SIME.health.state, "degraded");
    assert.equal(bySource.SIME.health.label, "Falla de comunicación");
    assert.match(bySource.SIME.pendingNote || "", /4 publicaciones pendientes/);
    assert.equal(bySource["INFoD / AulaS-TIC"].operational?.condition, "expected_partial");
    assert.equal(bySource["INFoD / AulaS-TIC"].operational?.pendingCount, 0);
    assert.equal(bySource["INFoD / AulaS-TIC"].operational?.pendingSource, "Ledger operativo de la automatización (GitHub)");
    assert.equal(bySource["CeNET / INET"].operational?.condition, "external_error");
    assert.equal(bySource["CeNET / INET"].operational?.lastFailure?.confirmed, false);
    assert.equal(bySource["CeNET / INET"].operational?.lastFailure?.source, "Estado público sync_state");
    assert.equal(result.news.operational?.lastAttemptAt, "2026-12-14T14:58:00.000Z");
    assert.equal(result.news.operational?.lastSuccessAt, "2026-12-14T14:55:00.000Z");
    assert.equal(result.news.operational?.pendingCount, 2);
    assert.equal(result.news.operational?.pendingSource, "Ledger operativo de la automatización (GitHub)");
    assert.equal(result.news.operational?.condition, "external_error");
    assert.equal(result.news.operational?.lastFailure?.confirmed, true);
    assert.deepEqual(result.news.operational?.lastFailure?.codes, ["TIMEOUT"]);
    assert.equal(calls.length, 4);
    for (const { url, init } of calls) {
      assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/possee41\/docentetuc\/daily-state-production-(sime|infd|cenet|news)\/\1\.json$/);
      assert.equal(url.includes(token), false);
      const headers = new Headers(init?.headers);
      assert.equal(headers.has("authorization"), false);
    }
    const serialized = JSON.stringify(result);
    for (const secret of [token, "PRIVATE_OWNER", "PRIVATE_TITLE", "PRIVATE_RAW_ERROR", "PRIVATE_LEDGER_ERROR", "https://private.invalid"]) {
      assert.equal(serialized.includes(secret), false, `No debe exponer ${secret}`);
    }

    const overview = await adminConsoleOverview(database, database, settings, NOW, fetcher);
    assert.equal(overview.services.news.operational?.lastAttemptAt, "2026-12-14T14:58:00.000Z");
    assert.equal(overview.services.news.operational?.pendingCount, 2);
    assert.match(overview.sources.rows.find((row) => row.source === "SIME")?.pendingNote || "", /4 publicaciones pendientes/);
    assert.equal(JSON.stringify(overview).includes(token), false);
    assert.equal(calls.length, 4, "el resumen reutiliza los ledgers en caché dentro de la ventana de 30 s");
  } finally {
    raw.close();
    resetOperationalLedgerCache();
  }
});

test("si los ledgers no responden, fuentes degrada al estado público sin inventar valores ni exponer el token", async () => {
  const { raw, database } = fixture();
  resetOperationalLedgerCache();
  try {
    const token = "ghp_TEST_SECRET_TOKEN_0123456789ABCDEF";
    const fetcher = (async () => new Response("", { status: 503 })) as typeof fetch;
    const result = await adminSources(database, database, { GITHUB_AUTOMATION_TOKEN: token }, NOW, fetcher);
    const bySource = Object.fromEntries(result.sources.map((row) => [row.source, row]));
    assert.equal(bySource.SIME.health.state, "operational");
    assert.equal(bySource.SIME.operational?.condition, "ok");
    assert.equal(bySource.SIME.operational?.pendingCount, null);
    assert.equal(bySource.SIME.operational?.lastAttemptSource, "Estado público sync_state");
    assert.equal(bySource["INFoD / AulaS-TIC"].operational?.condition, "expected_partial");
    assert.equal(bySource["CeNET / INET"].operational?.condition, "external_error");
    assert.equal(bySource["CeNET / INET"].operational?.lastFailure?.confirmed, false);
    assert.equal(JSON.stringify(result).includes(token), false);
  } finally {
    raw.close();
    resetOperationalLedgerCache();
  }
});
