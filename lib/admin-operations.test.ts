import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  adminIncidents, listAdminOperations, runAdminDiagnostics, runAdminOperation,
} from "./admin-operations.ts";
import { resetOperationalLedgerCache } from "./operational-status.ts";
import type { CommunityDatabase } from "./community.ts";

const ADMIN = "550e8400-e29b-41d4-a716-446655440000";
const USER = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
const NOW = new Date("2026-12-15T12:00:00.000Z");
const operationsMigration = readFileSync(new URL("../migrations/0040_admin_operations.sql", import.meta.url), "utf8");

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
    CREATE TABLE community_posts(id TEXT PRIMARY KEY, author_user_id TEXT, body TEXT, created_at TEXT, moderation_status TEXT);
    CREATE TABLE community_comments(id TEXT PRIMARY KEY, post_id TEXT, author_user_id TEXT, body TEXT, created_at TEXT, moderation_status TEXT);
    CREATE TABLE community_reports(id TEXT PRIMARY KEY, reporter_user_id TEXT, target_type TEXT, post_id TEXT, comment_id TEXT, reason TEXT, status TEXT, created_at TEXT);
    CREATE TABLE community_pre_moderation(target_type TEXT, post_id TEXT, comment_id TEXT, decision TEXT, categories TEXT, confidence REAL, reason TEXT, decision_source TEXT, created_at TEXT);
    CREATE TABLE community_pre_moderation_events(id TEXT PRIMARY KEY, actor_user_id TEXT, action TEXT, created_at TEXT);
    CREATE TABLE community_moderation_events(id TEXT PRIMARY KEY, actor_user_id TEXT, action TEXT, created_at TEXT);
    CREATE TABLE admin_notices(id TEXT PRIMARY KEY, title TEXT, body TEXT, priority TEXT, starts_at TEXT, ends_at TEXT, url TEXT, active INTEGER, created_at TEXT, updated_at TEXT);
    CREATE TABLE admin_notice_events(id TEXT PRIMARY KEY, notice_id TEXT, actor_user_id TEXT, action TEXT, created_at TEXT);
    CREATE TABLE news_items(id TEXT PRIMARY KEY, origin_publication_id TEXT, status TEXT, editorial_title TEXT, editorial_summary TEXT,
      editorial_body TEXT, topic TEXT, relevance TEXT, featured INTEGER DEFAULT 0, valid_from TEXT, valid_until TEXT,
      approved_at TEXT, published_at TEXT, created_by_user_id TEXT, approved_by_user_id TEXT, replaced_by_news_id TEXT,
      created_at TEXT, updated_at TEXT, hero_image_url TEXT, hero_image_alt TEXT, hero_image_credit TEXT,
      hero_image_source_url TEXT, hero_image_rights_note TEXT, hero_image_rights_url TEXT);
    CREATE TABLE news_sources(id TEXT PRIMARY KEY, news_item_id TEXT, publication_id TEXT, source_name TEXT, source_title TEXT,
      url TEXT, normalized_url TEXT, source_type TEXT, is_primary INTEGER, position INTEGER DEFAULT 0, source_published_at TEXT, created_at TEXT);
    CREATE TABLE news_events(id TEXT PRIMARY KEY, news_item_id TEXT, actor_user_id TEXT, actor_kind TEXT, action TEXT,
      previous_status TEXT, next_status TEXT, details TEXT, created_at TEXT);
    CREATE TABLE news_sync_status(id INTEGER PRIMARY KEY, last_attempt_at TEXT, last_successful_at TEXT, status TEXT, sources_json TEXT, pending_candidates INTEGER, updated_at TEXT);
    CREATE TABLE news_automation_control(id INTEGER PRIMARY KEY, auto_publish_enabled INTEGER, policy_version TEXT, updated_at TEXT, updated_by_user_id TEXT);
    CREATE TABLE push_deliveries(id INTEGER PRIMARY KEY, endpoint TEXT, notification_id INTEGER, event_key TEXT, status TEXT, attempts INTEGER,
      failure_reason TEXT, created_at TEXT, scheduled_at TEXT, attempted_at TEXT, accepted_at TEXT);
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
    CREATE TABLE import_gate_lease(id INTEGER PRIMARY KEY, source TEXT, expires_at TEXT, opened_at TEXT, opened_by TEXT);
    CREATE TABLE import_gateway_identity(id INTEGER PRIMARY KEY, database_name TEXT, database_id TEXT);
    CREATE TABLE publications(id TEXT PRIMARY KEY, source TEXT, kind TEXT, category TEXT, title TEXT, status TEXT,
      normalized_status TEXT, source_status TEXT, junta TEXT, level TEXT, location TEXT, character TEXT,
      starts_at TEXT, ends_at TEXT, registration_open_at TEXT, registration_close_at TEXT, expires_at TEXT,
      official_url TEXT, source_published_at TEXT, updated_at TEXT, metadata TEXT, removed_at TEXT);
    CREATE TABLE sync_state(source TEXT PRIMARY KEY, synced_at TEXT, last_attempt_at TEXT, last_successful_sync_at TEXT,
      sync_status TEXT, item_count INTEGER, error_code TEXT);
  `);
  raw.exec(operationsMigration);
  raw.prepare('INSERT INTO "user" VALUES(?,?,?,?)').run(ADMIN, "Admin Local", "admin@example.invalid", "2026-12-01T10:00:00.000Z");
  raw.prepare('INSERT INTO "user" VALUES(?,?,?,?)').run(USER, "Docente", "docente@example.invalid", "2026-12-10T10:00:00.000Z");
  raw.exec(`
    INSERT INTO community_moderators VALUES('${ADMIN}','admin','2026-12-02T10:00:00.000Z');
    INSERT INTO news_automation_control VALUES(1,0,'news-auto-v1','2026-12-14T20:48:26.983Z','${ADMIN}');
    INSERT INTO fdci_automation_control VALUES(1,'HALTED',NULL);
    INSERT INTO fdci_import_checkpoint(id,revision,cycle,last_cycle_status,last_completed_at) VALUES(1,4,2,'OK','2026-12-12T17:00:23Z');
    INSERT INTO news_sync_status VALUES(1,'2026-12-15T08:57:23.638Z','2026-12-15T08:57:23.638Z','success','[]',0,'2026-12-15T08:57:45.207Z');
    INSERT INTO community_posts VALUES('post-1','${USER}','Consulta sintética','2026-12-14T18:00:00.000Z','visible');
    INSERT INTO community_reports VALUES('report-1','${USER}','post','post-1',NULL,'off_topic','open','2026-12-14T19:00:00.000Z');
    INSERT INTO community_pre_moderation VALUES('post','post-2',NULL,'pending_review','["uncertain"]',0.4,'Revisión sintética','automatic','2026-12-14T20:00:00.000Z');
    INSERT INTO push_deliveries VALUES(1,'https://push.example.invalid/SECRET_ENDPOINT',1,'manual:1','failed',3,'PUSH_503','2026-12-14T12:00:00Z','2026-12-14T12:00:00Z','2026-12-14T12:02:00Z',NULL);
    INSERT INTO import_gate_lease VALUES(1,'news','2026-12-14T12:00:00.000Z','2026-12-14T11:50:00.000Z','interrupted-run');
    INSERT INTO publications(id,source,kind,category,title,status,normalized_status,official_url,updated_at,removed_at)
      VALUES('pub-1','SIME','vacante','Vacante','Vacante sintética','vigente','ACTIVE','https://sime.example.invalid/1','2026-12-14T12:00:00Z',NULL);
    INSERT INTO sync_state VALUES('SIME','2026-12-15T10:00:00Z','2026-12-15T10:00:00Z','2026-12-15T10:00:00Z','OK',1,NULL);
    INSERT INTO sync_state VALUES('INFoD / AulaS-TIC','2026-12-15T10:00:00Z','2026-12-15T10:00:00Z','2026-12-15T10:00:00Z','PARTIAL',0,NULL);
    INSERT INTO sync_state VALUES('CeNET / INET','2026-12-15T10:00:00Z','2026-12-15T10:00:00Z','2026-12-15T10:00:00Z','NETWORK_ERROR',0,'NETWORK_ERROR');
  `);
  const database = {
    prepare(sql: string) {
      return { bind(...values: unknown[]) {
        const args = values as (null | number | bigint | string | Uint8Array)[];
        const statement = {
          first: async <T>() => raw.prepare(sql).get(...args) as T | null,
          all: async <T>() => ({ results: raw.prepare(sql).all(...args) as T[] }),
          run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }),
          runSync: () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }),
        };
        return statement;
      } };
    },
    async batch(statements: unknown[]) {
      raw.exec("BEGIN");
      try {
        const result = statements.map((statement) => (statement as { runSync(): { meta: { changes: number } } }).runSync());
        raw.exec("COMMIT"); return result;
      } catch (error) { raw.exec("ROLLBACK"); throw error; }
    },
  } as CommunityDatabase;
  return { raw, database };
}

function addEligibleCandidate(raw: DatabaseSync, id = "news-candidate-1", title = "Jornada provincial de formación docente") {
  const published = "2026-12-14T12:00:00.000Z";
  raw.prepare(`INSERT INTO news_items (id,status,editorial_title,editorial_summary,topic,relevance,created_at,updated_at)
    VALUES(?,'candidate',?,?,'Formación docente','informativa',?,?)`)
    .run(id, title, "Información sintética de la vista previa local para evaluar la publicación segura.", NOW.toISOString(), NOW.toISOString());
  raw.prepare(`INSERT INTO news_sources (id,news_item_id,source_name,source_title,url,normalized_url,source_type,is_primary,source_published_at,created_at)
    VALUES(?,?,?,?,?,?, 'official',1,?,?)`)
    .run(`${id}-source`, id, "Ministerio de Educación de Tucumán", title,
      `https://www.educaciontuc.gov.ar/2026/12/14/${id}/`, `https://www.educaciontuc.gov.ar/2026/12/14/${id}/`, published, NOW.toISOString());
}

const SECRETS = ["NEVER_EXPOSE_VAPID", "AI_KEY_SECRET", "SECRET_ENDPOINT", "admin@example.invalid", "docente@example.invalid"];

test("centro de incidencias detecta, clasifica y explica problemas con evidencia", async () => {
  const { raw, database } = fixture();
  const settings = { AI_PROVIDER: "gemini", AI_MODEL: "test", AI_API_KEY: "AI_KEY_SECRET", PUSH_DISPATCH_MODE: "disabled", VAPID_PRIVATE_KEY: "NEVER_EXPOSE_VAPID" };
  try {
    addEligibleCandidate(raw);
    const result = await adminIncidents(database, database, settings, NOW);
    const byId = Object.fromEntries(result.incidents.map((incident) => [incident.id, incident]));
    assert.equal(byId["import-lease-expired"].classification, "resolvable_admin");
    assert.equal(byId["import-lease-expired"].cause.status, "confirmed");
    assert.ok(byId["import-lease-expired"].actions.some((action) => action.operationAction === "recover_expired_lease"));
    assert.equal(byId["news-pending-publication"].classification, "resolvable_admin");
    assert.ok(byId["news-pending-publication"].actions.some((action) => action.operationAction === "publish_eligible_candidates"));
    assert.equal(byId["source:INFoD / AulaS-TIC"].classification, "requires_programming");
    assert.equal(byId["source:CeNET / INET"].classification, "external");
    assert.equal(byId["source:CeNET / INET"].cause.status, "pending");
    assert.equal(byId["push-deliveries-failed"].classification, "requires_configuration");
    assert.equal(byId["push-deliveries-failed"].cause.status, "confirmed");
    assert.equal(byId["community-moderation-backlog"].classification, "resolvable_admin");
    assert.ok(result.incidents.some((incident) => incident.classification === "requires_programming"));
    assert.ok(result.counts.resolvableAdmin >= 3);
    assert.ok(result.counts.requiresTechnical >= 2);
    assert.equal(result.configuration.newsAutoPublish.enabled, false);
    const report = byId["source:INFoD / AulaS-TIC"].technicalReport;
    for (const heading of ["# Informe técnico", "## Versión del sistema", "## Objetivo de la corrección", "## Contexto",
      "## Error o situación observada", "## Impacto sobre los usuarios", "## Evidencias disponibles", "## Acciones intentadas", "## Posibles soluciones",
      "## Contexto específico para OpenCode"]) {
      assert.ok(report.includes(heading), heading);
    }
    assert.match(report, /Fuente técnica: INFoD \/ AulaS-TIC/);
    assert.match(report, /Referencias sugeridas:/);
    const serialized = JSON.stringify(result);
    for (const secret of SECRETS) assert.equal(serialized.includes(secret), false, `no debe exponer ${secret}`);
  } finally { raw.close(); }
});

test("diagnóstico comprueba bases, noticias, fuentes, notificaciones y lease sin modificar datos", async () => {
  const { raw, database } = fixture();
  const settings = { AI_API_KEY: "AI_KEY_SECRET", VAPID_PRIVATE_KEY: "NEVER_EXPOSE_VAPID" };
  try {
    const diagnostics = await runAdminDiagnostics(database, database, settings, NOW);
    const byId = Object.fromEntries(diagnostics.checks.map((check) => [check.id, check]));
    assert.equal(byId["private-db"].status, "ok");
    assert.equal(byId["public-catalog"].status, "ok");
    assert.equal(byId["news-sync"].status, "ok");
    assert.equal(byId["news-parity"].status, "ok");
    assert.equal(byId["sources"].status, "warning");
    assert.equal(byId["import-lease"].status, "warning");
    assert.equal(byId["notifications"].status, "disabled");
    assert.match(byId["notifications"].detail, /Despacho deshabilitado intencionalmente/);
    assert.equal(byId["community"].status, "warning");
    assert.equal(byId["resources"].status, "not_verified");
    assert.equal(diagnostics.overall, "warning");
    const serialized = JSON.stringify(diagnostics);
    for (const secret of SECRETS) assert.equal(serialized.includes(secret), false);
    assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM import_gate_lease").get() as { n: number }).n, 1, "el diagnóstico no modifica datos");
  } finally { raw.close(); }
});

test("operaciones exigen rol admin y validan acciones e idempotencia", async () => {
  const { raw, database } = fixture();
  try {
    await assert.rejects(runAdminOperation(database, database, {}, USER, { action: "run_diagnostics", idempotencyKey: "op-12345678" }, NOW), { status: 403 });
    await assert.rejects(runAdminOperation(database, database, {}, ADMIN, { action: "exec_arbitrary", idempotencyKey: "op-12345678" }, NOW), { status: 400 });
    await assert.rejects(runAdminOperation(database, database, {}, ADMIN, { action: "run_diagnostics", idempotencyKey: "short" }, NOW), { status: 400 });
    await assert.rejects(runAdminOperation(database, database, {}, ADMIN, { action: "set_news_automation", idempotencyKey: "op-12345678", enabled: "yes" }, NOW), { status: 400 });
  } finally { raw.close(); }
});

test("recuperar bloqueo vencido resuelve la incidencia y audita sin duplicar ejecuciones", async () => {
  const { raw, database } = fixture();
  try {
    const first = await runAdminOperation(database, database, {}, ADMIN, { action: "recover_expired_lease", idempotencyKey: "lease-op-0001", incidentId: "import-lease-expired", target: "import-lease-expired" }, NOW);
    assert.equal(first.operation.status, "success");
    assert.equal(first.operation.resolved, true);
    assert.equal(first.duplicate, false);
    assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM import_gate_lease").get() as { n: number }).n, 0);
    const duplicate = await runAdminOperation(database, database, {}, ADMIN, { action: "recover_expired_lease", idempotencyKey: "lease-op-0001", incidentId: "import-lease-expired" }, NOW);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.operation.id, first.operation.id);
    assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM admin_operations").get() as { n: number }).n, 1);
    const again = await runAdminOperation(database, database, {}, ADMIN, { action: "recover_expired_lease", idempotencyKey: "lease-op-0002" }, NOW);
    assert.equal(again.operation.status, "no_change");
    assert.equal(again.operation.resolved, true);
    const operations = await listAdminOperations(database);
    assert.equal(operations.length, 2);
    assert.equal(operations[0].actorName, "Admin Local");
    assert.equal(JSON.stringify(operations).includes("SECRET_ENDPOINT"), false);
    // Un bloqueo vigente nunca se libera.
    raw.prepare("INSERT INTO import_gate_lease VALUES(1,'news','2026-12-20T12:00:00.000Z','2026-12-15T11:50:00.000Z','active-run')").run();
    const active = await runAdminOperation(database, database, {}, ADMIN, { action: "recover_expired_lease", idempotencyKey: "lease-op-0003" }, NOW);
    assert.equal(active.operation.status, "no_change");
    assert.equal(active.operation.resolved, false);
    assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM import_gate_lease").get() as { n: number }).n, 1);
  } finally { raw.close(); }
});

test("publicar candidatas aptas usa la política existente, respeta el máximo y marca resuelta la incidencia", async () => {
  const { raw, database } = fixture();
  try {
    addEligibleCandidate(raw, "news-candidate-1", "Jornada provincial de formación docente");
    const result = await runAdminOperation(database, database, {}, ADMIN, {
      action: "publish_eligible_candidates", idempotencyKey: "publish-op-0001", incidentId: "news-pending-publication", target: "news-pending-publication",
    }, NOW);
    assert.equal(result.operation.status, "success");
    assert.equal(result.operation.resolved, true);
    assert.equal(result.operation.result.published, 1);
    assert.equal(result.operation.result.remainingCandidates, 0);
    assert.equal((raw.prepare("SELECT status FROM news_items WHERE id='news-candidate-1'").get() as { status: string }).status, "published");
    assert.equal((raw.prepare("SELECT action,actor_kind,actor_user_id FROM news_events").get() as { action: string; actor_kind: string; actor_user_id: string }).action, "publish");
    const duplicate = await runAdminOperation(database, database, {}, ADMIN, {
      action: "publish_eligible_candidates", idempotencyKey: "publish-op-0001", incidentId: "news-pending-publication",
    }, NOW);
    assert.equal(duplicate.duplicate, true);
    assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM news_events WHERE action='publish'").get() as { n: number }).n, 1, "no duplica la publicación");
    const incidents = await adminIncidents(database, database, {}, NOW);
    assert.equal(incidents.incidents.some((incident) => incident.id === "news-pending-publication"), false);
    assert.ok(incidents.resolvedIncidents.some((operation) => operation.id === result.operation.id && operation.resolved));
  } finally { raw.close(); }
});

test("configuración de publicación automática se valida, audita y no duplica cambios", async () => {
  const { raw, database } = fixture();
  try {
    const enabled = await runAdminOperation(database, database, {}, ADMIN, { action: "set_news_automation", idempotencyKey: "auto-op-0001", enabled: true }, NOW);
    assert.equal(enabled.operation.status, "success");
    assert.equal(enabled.operation.result.changed, true);
    assert.equal((raw.prepare("SELECT auto_publish_enabled FROM news_automation_control WHERE id=1").get() as { auto_publish_enabled: number }).auto_publish_enabled, 1);
    const duplicate = await runAdminOperation(database, database, {}, ADMIN, { action: "set_news_automation", idempotencyKey: "auto-op-0001", enabled: true }, NOW);
    assert.equal(duplicate.duplicate, true);
    const sameState = await runAdminOperation(database, database, {}, ADMIN, { action: "set_news_automation", idempotencyKey: "auto-op-0002", enabled: true }, NOW);
    assert.equal(sameState.operation.status, "no_change");
    const disabled = await runAdminOperation(database, database, {}, ADMIN, { action: "set_news_automation", idempotencyKey: "auto-op-0003", enabled: false }, NOW);
    assert.equal(disabled.operation.status, "success");
    assert.equal((raw.prepare("SELECT auto_publish_enabled FROM news_automation_control WHERE id=1").get() as { auto_publish_enabled: number }).auto_publish_enabled, 0);
    assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM admin_operations").get() as { n: number }).n, 3);
  } finally { raw.close(); }
});

test("el informe técnico redacta secretos y correos aunque aparezcan en datos", async () => {
  const { raw, database } = fixture();
  try {
    raw.prepare("UPDATE news_sync_status SET status='failed' WHERE id=1").run();
    const result = await adminIncidents(database, database, {}, NOW);
    const report = result.incidents.find((incident) => incident.id === "news-sync")?.technicalReport || "";
    assert.ok(report.includes("Informe técnico"));
    assert.ok(report.includes("Objetivo de la corrección"));
    assert.equal(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(report), false);
    assert.equal(report.includes("NEVER_EXPOSE"), false);
  } finally { raw.close(); }
});

test("ruta de operaciones exige administrador, cuerpo acotado y mismo origen; el panel conserva navegación", () => {
  const route = readFileSync(new URL("../app/api/admin/operations/route.ts", import.meta.url), "utf8");
  const post = route.split("export async function POST")[1] || "";
  assert.ok(post.indexOf("await jsonObject(request)") >= 0 && post.indexOf("await jsonObject(request)") < post.indexOf("await authorizedAdmin(request)"));
  assert.ok(post.includes("isSameOriginMutation(request)"));
  assert.ok(route.includes("getPublicReadDatabase"));
  assert.equal(route.includes("eval("), false);
  assert.equal(route.includes("BETTER_AUTH_SECRET"), false);
  const panel = readFileSync(new URL("../components/admin-panel.tsx", import.meta.url), "utf8");
  const incidents = readFileSync(new URL("../components/admin/admin-incidents-section.tsx", import.meta.url), "utf8");
  for (const marker of ["popstate", "pushState", "history.back()", "Centro de incidencias", "Volver", "Resumen general", "← Volver"]) assert.ok(panel.includes(marker), marker);
  for (const marker of ["Copiar informe", "navigator.clipboard", "technicalReport", "Causa confirmada", "Requiere programación", "Volver a incidencias", "Resultado de intervenciones", "Publicar candidatas aptas"]) assert.ok(incidents.includes(marker), marker);
  assert.match(panel, /section === "news" && <NewsAdminPanel \/>/);
});

test("diagnóstico específico de una fuente entrega comprobaciones propias y no solo el diagnóstico general", async () => {
  const { raw, database } = fixture();
  try {
    const juntas = raw.prepare(`INSERT INTO juntas_import_checkpoint
      (root_id,category,status,last_attempt_at,last_success_at,error_code,lease_owner,lease_until,state_json)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    juntas.run("pad-primaria","Padrones","PARTIAL","2026-12-15T11:00:00Z","2026-12-14T11:00:00Z",null,null,null,JSON.stringify({ queue: Array(33).fill({ id: "folder" }) }));
    juntas.run("pad-secundaria","Padrones","OK","2026-12-15T11:05:00Z","2026-12-15T11:00:00Z",null,null,null,"{}");
    juntas.run("com-tecnica","Comunicados","PARTIAL","2026-12-15T11:10:00Z","2026-12-14T11:00:00Z",null,null,null,JSON.stringify({ docIndex: 3, queue: [] }));
    raw.prepare("UPDATE sync_state SET last_successful_sync_at=?, last_attempt_at=? WHERE source='SIME'").run("2026-12-14T00:00:00Z","2026-12-14T00:00:00Z");
    const calls: string[] = [];
    const fetcher = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response("ok", { status: 200, headers: { "Content-Type": "text/html" } });
    }) as typeof fetch;
    const settings = { PUSH_DISPATCH_MODE: "disabled" };
    const padrones = await runAdminDiagnostics(database, database, settings, NOW, { incidentId: "source:Padrones" }, fetcher);
    assert.equal(padrones.scope, "source");
    assert.equal(padrones.source?.id, "Padrones");
    assert.equal(padrones.overall, "warning");
    const padChecks = Object.fromEntries((padrones.checks || []).map((check) => [check.id, check]));
    for (const id of ["source-state","source-lifecycle","source-pending","source-catalog","juntas-coverage","juntas-errors","juntas-leases","source-connectivity"]) assert.ok(padChecks[id], id);
    assert.equal(padChecks["source-state"].status, "warning");
    assert.match(padChecks["juntas-coverage"].detail, /1 de 2 raíces/);
    assert.match(padChecks["juntas-coverage"].detail, /33 carpetas en cola/);
    assert.equal(padChecks["juntas-errors"].status, "ok");
    assert.equal(padChecks["source-connectivity"].status, "not_verified");
    assert.equal(calls.length, 0, "Padrones no dispara una sonda de red no configurada");

    const sime = await runAdminDiagnostics(database, database, settings, NOW, { target: "source:SIME" }, fetcher);
    const simeChecks = Object.fromEntries((sime.checks || []).map((check) => [check.id, check]));
    assert.equal(sime.source?.id, "SIME");
    assert.equal(simeChecks["source-state"].status, "warning");
    assert.match(simeChecks["source-state"].detail, /26 h/);
    assert.equal(simeChecks["source-connectivity"].status, "ok");
    assert.equal(calls.length, 1);
    assert.match(calls[0], /sime\.educaciontuc\.gov\.ar/);

    const fdci = await runAdminDiagnostics(database, database, settings, NOW, { target: "source:Capacitación Docente" }, fetcher);
    const fdciChecks = Object.fromEntries((fdci.checks || []).map((check) => [check.id, check]));
    assert.equal(fdci.source?.health?.state, "disabled");
    assert.equal(fdciChecks["source-lifecycle"].status, "disabled");
    assert.equal(fdciChecks["fdci-control"].status, "disabled");
    assert.equal(fdciChecks["fdci-queue"].status, "ok");

    const legacy = await runAdminDiagnostics(database, database, settings, NOW, { target: "source:Llamados abiertos" }, fetcher);
    const legacyChecks = Object.fromEntries((legacy.checks || []).map((check) => [check.id, check]));
    assert.equal(legacy.source?.health?.state, "disabled");
    assert.equal(legacyChecks["source-lifecycle"].status, "disabled");
    assert.equal(legacyChecks["juntas-coverage"].status, "disabled");

    const op = await runAdminOperation(database, database, settings, ADMIN, {
      action: "run_diagnostics", idempotencyKey: "diag-source-0001", incidentId: "source:Padrones", target: "source:Padrones",
    }, NOW);
    assert.equal(op.operation.result.scope, "source");
    assert.equal((op.operation.result.source as { id?: string } | undefined)?.id, "Padrones");
    assert.match(op.operation.summary, /Diagnóstico específico de Juntas · padrones/);
    assert.ok(Array.isArray(op.operation.result.checks));
    assert.equal(op.operation.status, "warning");
  } finally { raw.close(); }
});

test("Juntas parciales esperadas no generan incidencias; un error real sí queda visible y sin duplicar el agregado", async () => {
  const { raw, database } = fixture();
  try {
    const juntas = raw.prepare(`INSERT INTO juntas_import_checkpoint
      (root_id,category,status,last_attempt_at,last_success_at,error_code,lease_owner,lease_until,state_json)
      VALUES(?,?,?,?,?,?,?,?,?)`);
    juntas.run("pad-primaria","Padrones","PARTIAL","2026-12-15T11:00:00Z","2026-12-14T11:00:00Z",null,null,null,
      JSON.stringify({ queue: Array(33).fill({ id: "folder" }) }));
    juntas.run("pad-secundaria","Padrones","OK","2026-12-15T11:05:00Z","2026-12-15T11:00:00Z",null,null,null,"{}");
    juntas.run("com-tecnica","Comunicados","PARTIAL","2026-12-15T11:10:00Z","2026-12-14T11:00:00Z",null,null,null,JSON.stringify({ docIndex: 3, queue: [] }));
    const initial = await adminIncidents(database, database, { PUSH_DISPATCH_MODE: "disabled" }, NOW);
    const initialById = Object.fromEntries(initial.incidents.map((incident) => [incident.id, incident]));
    assert.equal(initialById["source:Padrones"], undefined, "el lote parcial acotado sin errores no es una incidencia");
    assert.equal(initialById["source:Comunicados"], undefined, "el recorrido parcial acotado sin errores no es una incidencia");
    assert.equal(initialById["source:Padrones y Comunicados"], undefined, "el agregado no duplica las categorías de Juntas");
    assert.equal(initialById["source:Llamados abiertos"], undefined);
    assert.equal(initialById["source:Resoluciones"], undefined);
    assert.equal(initialById["source:Información oficial Tucumán"], undefined);

    raw.prepare("UPDATE juntas_import_checkpoint SET error_code='JUNTAS_GATEWAY_UNAVAILABLE' WHERE root_id='pad-primaria'").run();
    const failed = await adminIncidents(database, database, { PUSH_DISPATCH_MODE: "disabled" }, NOW);
    const byId = Object.fromEntries(failed.incidents.map((incident) => [incident.id, incident]));
    const juntasIncident = byId["source:Padrones"];
    assert.ok(juntasIncident);
    assert.equal(byId["source:Padrones y Comunicados"], undefined);
    assert.equal(byId["source:Comunicados"], undefined);
    assert.equal(juntasIncident.classification, "requires_programming");
    assert.equal(juntasIncident.actions.some((action) => action.label === "Diagnosticar esta fuente"), true);
    assert.ok(juntasIncident.actions.some((action) => action.navigateTo === "sources"));
    assert.ok(juntasIncident.actions.some((action) => action.navigateTo === "automations"));
    assert.ok(juntasIncident.openCodeContext?.some((line) => line.includes("Referencias sugeridas")));
    assert.match(juntasIncident.technicalReport, /## Contexto específico para OpenCode/);
    assert.match(juntasIncident.technicalReport, /Pendientes conocidos: Pendientes actuales de Juntas/);
    assert.match(juntasIncident.evidence.join(" "), /JUNTAS_GATEWAY_UNAVAILABLE/);
  } finally { raw.close(); }
});

test("Juntas sin actividad reciente sigue visible como incidencia necesaria", async () => {
  const { raw, database } = fixture();
  try {
    raw.prepare(`INSERT INTO juntas_import_checkpoint
      (root_id,category,status,last_attempt_at,last_success_at,error_code,lease_owner,lease_until,state_json)
      VALUES('com-tecnica','Comunicados','PARTIAL','2026-12-13T09:00:00Z','2026-12-12T09:00:00Z',NULL,NULL,NULL,'{}')`).run();
    const result = await adminIncidents(database, database, { PUSH_DISPATCH_MODE: "disabled" }, NOW);
    const byId = Object.fromEntries(result.incidents.map((incident) => [incident.id, incident]));
    assert.ok(byId["source:Comunicados"]);
    assert.equal(byId["source:Comunicados"].classification, "requires_programming");
    assert.match(byId["source:Comunicados"].title, /cobertura parcial sin actividad reciente/i);
    assert.equal(byId["source:Padrones y Comunicados"], undefined);
  } finally { raw.close(); }
});

test("SIME confirma causa externa con el ledger real, pendientes y sin exponer secretos ni pedir Contents con token", async () => {
  const { raw, database } = fixture();
  resetOperationalLedgerCache();
  try {
    raw.prepare("UPDATE sync_state SET sync_status='PARTIAL', last_attempt_at='2026-12-18T15:44:19.422Z', last_successful_sync_at='2026-12-16T04:19:28.288Z' WHERE source='SIME'").run();
    const token = "ghp_TEST_SECRET_TOKEN_0123456789ABCDEF";
    const ledgerCalls: { url: string; init?: RequestInit }[] = [];
    const simePayload = {
      sha256: "ignored",
      data: {
        format: 1, repository: "possee41/docentetuc", source: "sime",
        lastAttemptAt: "2026-12-19T14:56:10.697Z", lastSuccessAt: "2026-12-16T04:15:14.922Z", pending: 1,
        owner: "PRIVATE_OWNER",
        queue: { "sime:146663": { title: "PRIVATE_TITLE", url: "https://private.invalid/item", metadata: { teacher: "PRIVATE_PERSON" } } },
        lastRun: { at: "2026-12-19T14:56:10.697Z", completed: false, code: "DAILY_SOURCE_INCOMPLETE", processed: 0, pending: 1, raw: "PRIVATE_RAW_ERROR" },
        simeMaintenance: { attemptedAt: "2026-12-18T15:41:49.726Z", boardErrors: [{ board: 1, code: "TIMEOUT" }] },
      },
    };
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("raw.githubusercontent.com")) {
        ledgerCalls.push({ url, init });
        if (url.includes("daily-state-production-sime/")) return new Response(JSON.stringify(simePayload), { status: 200, headers: { "Content-Type": "application/json" } });
        return new Response("{}", { status: 404 });
      }
      return new Response("", { status: 200 });
    }) as typeof fetch;
    const now = new Date("2026-12-19T18:00:00.000Z");
    const settings = { GITHUB_AUTOMATION_TOKEN: token, PUSH_DISPATCH_MODE: "disabled" };
    const result = await adminIncidents(database, database, settings, now, fetcher);
    const sime = result.incidents.find((incident) => incident.id === "source:SIME");
    assert.ok(sime, "la incidencia real de SIME sigue visible");
    assert.equal(sime.operational?.condition, "external_error");
    assert.equal(sime.operational?.lastAttemptAt, "2026-12-19T14:56:10.697Z");
    assert.equal(sime.operational?.lastAttemptSource, "Ledger operativo de la automatización (GitHub)");
    assert.equal(sime.operational?.lastSuccessAt, "2026-12-16T04:19:28.288Z");
    assert.equal(sime.operational?.lastSuccessSource, "Estado público sync_state");
    assert.equal(sime.operational?.pendingCount, 1);
    assert.equal(sime.operational?.lastFailure?.confirmed, true);
    assert.equal(sime.operational?.lastFailure?.code, "DAILY_SOURCE_INCOMPLETE");
    assert.equal(sime.operational?.lastFailure?.codes.includes("TIMEOUT"), false, "no atribuye errores de mantenimiento vencidos de una corrida anterior");
    assert.equal(sime.classification, "external");
    assert.equal(sime.cause.status, "confirmed");
    assert.match(sime.cause.text, /DAILY_SOURCE_INCOMPLETE/);
    assert.ok(sime.evidence.some((line) => line.includes("Último intento real: 2026-12-19T14:56:10.697Z")));
    assert.ok(sime.evidence.some((line) => line.includes("Pendientes operativos: 1 publicaciones pendientes")));
    assert.ok(sime.evidence.some((line) => line.includes("Último intento (estado público): 2026-12-18T15:44:19.422Z")));
    assert.match(sime.technicalReport, /DAILY_SOURCE_INCOMPLETE/);
    assert.equal(ledgerCalls.length, 4, "solo consulta los cuatro ledgers fijos, no acceso genérico a Contents");
    for (const { url, init } of ledgerCalls) {
      assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/possee41\/docentetuc\/daily-state-production-(sime|infd|cenet|news)\/\1\.json$/);
      assert.equal(url.includes(token), false);
      const headers = new Headers(init?.headers);
      assert.equal(headers.has("authorization"), false);
      assert.equal(JSON.stringify(init?.headers || {}).includes(token), false);
      assert.equal(String(init?.body || "").includes(token), false);
    }
    const serialized = JSON.stringify(result);
    for (const secret of [token, "PRIVATE_TITLE", "PRIVATE_PERSON", "PRIVATE_OWNER", "PRIVATE_RAW_ERROR", "https://private.invalid"]) {
      assert.equal(serialized.includes(secret), false, `No debe exponer ${secret}`);
    }

    const diagnostics = await runAdminDiagnostics(database, database, settings, now, { target: "source:SIME" }, fetcher);
    const check = diagnostics.checks.find((item) => item.id === "source-operational");
    assert.ok(check);
    assert.equal(check.status, "warning");
    assert.match(check.detail, /Último intento real: 2026-12-19T14:56:10\.697Z/);
    assert.match(check.detail, /1 publicaciones pendientes/);
    assert.equal(JSON.stringify(diagnostics).includes(token), false);
  } finally {
    raw.close();
    resetOperationalLedgerCache();
  }
});

test("SIME con estado público OK pero fallo en el ledger no oculta la incidencia y distingue parcial esperada e interna", async () => {
  const { raw, database } = fixture();
  resetOperationalLedgerCache();
  try {
    raw.prepare("UPDATE sync_state SET sync_status='OK', last_attempt_at='2026-12-15T11:00:00.000Z', last_successful_sync_at='2026-12-15T11:00:00.000Z' WHERE source='SIME'").run();
    const token = "ghp_TEST_SECRET_TOKEN_0123456789ABCDEF";
    const now = new Date("2026-12-15T12:00:00.000Z");
    const makeFetcher = (lastRun: Record<string, unknown>) => (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("daily-state-production-sime/")) {
        return new Response(JSON.stringify({
          data: {
            format: 1, repository: "possee41/docentetuc", source: "sime",
            lastAttemptAt: "2026-12-15T11:30:00.000Z", lastSuccessAt: "2026-12-15T11:00:00.000Z", pending: 1,
            lastRun: { at: "2026-12-15T11:30:00.000Z", ...lastRun },
          },
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    const settings = { GITHUB_AUTOMATION_TOKEN: token, PUSH_DISPATCH_MODE: "disabled" };

    const partial = await adminIncidents(database, database, settings, now, makeFetcher({ completed: false, code: "DAILY_SYNC_INCOMPLETE", processed: 48, pending: 1 }));
    const partialIncident = partial.incidents.find((incident) => incident.id === "source:SIME");
    assert.ok(partialIncident, "el recorrido parcial de SIME sigue visible aunque el estado público figure OK");
    assert.equal(partialIncident.operational?.condition, "expected_partial");
    assert.equal(partialIncident.operational?.lastFailure?.confirmed, true);
    assert.equal(partialIncident.cause.status, "confirmed");
    assert.match(partialIncident.cause.text, /48 procesadas y 1 pendientes/);

    const partialDiagnostics = await runAdminDiagnostics(database, database, settings, now, { target: "source:SIME" }, makeFetcher({ completed: false, code: "DAILY_SYNC_INCOMPLETE", processed: 48, pending: 1 }));
    assert.equal(partialDiagnostics.source?.health?.state, "degraded");
    assert.equal(partialDiagnostics.source?.health?.label, "Recorrido parcial");

    resetOperationalLedgerCache();
    const internal = await adminIncidents(database, database, settings, now, makeFetcher({ completed: false, code: "DAILY_STATE_INVALID", processed: 1, pending: 0 }));
    const internalIncident = internal.incidents.find((incident) => incident.id === "source:SIME");
    assert.ok(internalIncident, "el fallo interno confirmado tampoco se oculta");
    assert.equal(internalIncident.operational?.condition, "internal_error");
    assert.equal(internalIncident.operational?.lastFailure?.confirmed, true);
    assert.equal(internalIncident.operational?.lastFailure?.code, "DAILY_STATE_INVALID");
    assert.equal(internalIncident.cause.status, "confirmed");
    assert.equal(internalIncident.classification, "requires_programming");
  } finally {
    raw.close();
    resetOperationalLedgerCache();
  }
});

test("paneles muestran el detalle operativo real en Fuentes e incidencias sin marcadores faltantes", () => {
  const sections = readFileSync(new URL("../components/admin/admin-sections.tsx", import.meta.url), "utf8");
  const incidents = readFileSync(new URL("../components/admin/admin-incidents-section.tsx", import.meta.url), "utf8");
  for (const marker of [
    "Último intento real", "Última ejecución exitosa", "Pendientes operativos", "Estado operativo",
    "Último fallo técnico", "Causa técnica confirmada", "Causa técnica no confirmada", "Clasificación operativa",
    "lastAttemptSource", "lastSuccessSource", "pendingSource", "operationalConditionLabel",
  ]) assert.ok(sections.includes(marker), `Fuentes debe mostrar ${marker}`);
  for (const marker of [
    "Detalle de la última ejecución real", "Último intento real", "Última ejecución exitosa", "Pendientes operativos",
    "Estado operativo", "Último fallo técnico", "Causa técnica confirmada", "Causa técnica no confirmada",
    "OPERATIONAL_CONDITION_LABELS", "lastAttemptSource", "lastSuccessSource", "pendingSource",
  ]) assert.ok(incidents.includes(marker), `Incidencias debe mostrar ${marker}`);
});

test("paneles muestran resultados legibles en español y estados diferenciados sin JSON crudo como resultado principal", () => {
  const resultView = readFileSync(new URL("../components/admin/admin-operation-result.tsx", import.meta.url), "utf8");
  const incidents = readFileSync(new URL("../components/admin/admin-incidents-section.tsx", import.meta.url), "utf8");
  const sections = readFileSync(new URL("../components/admin/admin-sections.tsx", import.meta.url), "utf8");
  for (const marker of ["OperationResultSummary", "Correcto", "Requiere atención", "No verificado", "Deshabilitado", "Diagnóstico específico de"]) assert.ok(resultView.includes(marker), marker);
  assert.ok(incidents.includes("<OperationResultSummary result={outcome.result} />"));
  assert.ok(incidents.includes("<OperationResultSummary result={operation.result} />"));
  assert.ok(incidents.includes("Ver detalle técnico JSON"));
  for (const marker of ["Fuentes operativas", "Fuentes degradadas", "Fuentes deshabilitadas", "Fuentes no verificadas",
    "Despacho de notificaciones deshabilitado", "Registro histórico", "Contenido estático", "Manual deshabilitado"]) assert.ok(sections.includes(marker), marker);
});

test("Centro de Incidencias usa textos y versión administrativa consistentes", async () => {
  const { raw, database } = fixture();
  try {
    const result = await adminIncidents(database, database, {}, NOW);
    const report = result.incidents[0]?.technicalReport || "";
    assert.equal(result.systemVersion, "DocenteTuc 1.3 · Admin 3.0");
    assert.equal(result.systemVersion.includes("candidata"), false);
    assert.ok(report.includes("## Contexto específico para OpenCode o Codex"));
    assert.ok(report.includes("Informe técnico · DocenteTuc Admin 3.0"));
    const panel = readFileSync(new URL("../components/admin-panel.tsx", import.meta.url), "utf8");
    const incidents = readFileSync(new URL("../components/admin/admin-incidents-section.tsx", import.meta.url), "utf8");
    assert.ok(panel.includes("DocenteTuc Admin 3.0"));
    assert.equal(panel.includes("DocenteTuc Admin 1.0"), false);
    assert.ok(incidents.includes("Solucionables desde Administración"));
    assert.ok(incidents.includes("Versión del sistema:"));
  } finally { raw.close(); }
});
