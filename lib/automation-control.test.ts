import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  adminAutomations, automationDefinition, dispatchGithubAutomation, executeAutomationOperation, nextRunsForCron, recoverFailedPushNotifications,
  refreshRunningAutomationOperations, resetAutomationGithubCache, runConnectivityDiagnostic, tucumanTimesForCron,
} from "./automation-control.ts";
import { runAdminOperation, listAdminOperations, adminIncidents } from "./admin-operations.ts";
import type { CommunityDatabase } from "./community.ts";

const ADMIN = "550e8400-e29b-41d4-a716-446655440000";
const USER = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
const NOW = new Date("2026-12-15T10:57:00.000Z");
const migration40 = readFileSync(new URL("../migrations/0040_admin_operations.sql", import.meta.url), "utf8");
const migration41 = readFileSync(new URL("../migrations/0041_admin_automation_lock.sql", import.meta.url), "utf8");

function fixture() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE "user"(id TEXT PRIMARY KEY, name TEXT, email TEXT, createdAt TEXT);
    CREATE TABLE "session"(id TEXT, userId TEXT, expiresAt TEXT, token TEXT);
    CREATE TABLE community_moderators(user_id TEXT PRIMARY KEY, role TEXT, added_at TEXT);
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
    CREATE TABLE sync_state(source TEXT PRIMARY KEY, synced_at TEXT, last_attempt_at TEXT, last_successful_sync_at TEXT, sync_status TEXT, item_count INTEGER, error_code TEXT);
    CREATE TABLE fdci_automation_control(id INTEGER PRIMARY KEY, status TEXT, last_result TEXT);
    CREATE TABLE fdci_import_checkpoint(id INTEGER PRIMARY KEY, revision INTEGER, cycle INTEGER, last_cycle_status TEXT, last_completed_at TEXT);
    CREATE TABLE fdci_delta_queue(id INTEGER PRIMARY KEY);
    CREATE TABLE push_deliveries(id INTEGER PRIMARY KEY, endpoint TEXT, notification_id INTEGER, event_key TEXT, status TEXT, attempts INTEGER,
      failure_reason TEXT, created_at TEXT, scheduled_at TEXT, attempted_at TEXT, accepted_at TEXT, sent_at TEXT, next_attempt_at TEXT, last_error TEXT);
    CREATE TABLE push_subscriptions(endpoint TEXT PRIMARY KEY, user_id TEXT, device_id TEXT, user_agent TEXT, active INTEGER);
    CREATE TABLE push_preferences(user_id TEXT PRIMARY KEY, enabled INTEGER);
    CREATE TABLE community_reports(id TEXT PRIMARY KEY, status TEXT);
    CREATE TABLE community_pre_moderation(target_type TEXT, post_id TEXT, comment_id TEXT, decision TEXT);
    CREATE TABLE import_gate_lease(id INTEGER PRIMARY KEY, source TEXT, expires_at TEXT, opened_at TEXT, opened_by TEXT);
  `);
  raw.exec(migration40); raw.exec(migration41);
  raw.prepare('INSERT INTO "user" VALUES(?,?,?,?)').run(ADMIN, "Admin Local", "admin@example.invalid", "2026-12-01T10:00:00.000Z");
  raw.prepare('INSERT INTO "user" VALUES(?,?,?,?)').run(USER, "Docente", "docente@example.invalid", "2026-12-10T10:00:00.000Z");
  raw.exec(`
    INSERT INTO community_moderators VALUES('${ADMIN}','admin','2026-12-02T10:00:00.000Z');
    INSERT INTO news_automation_control VALUES(1,0,'news-auto-v1','2026-12-14T20:48:26.983Z','${ADMIN}');
    INSERT INTO news_sync_status VALUES(1,'2026-12-15T09:30:00.000Z','2026-12-14T22:00:00.000Z','failed','[]',0,'2026-12-15T09:30:05.000Z');
    INSERT INTO sync_state VALUES('INFoD / AulaS-TIC','2026-12-15T10:00:00.000Z','2026-12-15T10:00:00.000Z',NULL,'PARTIAL',0,NULL);
    INSERT INTO sync_state VALUES('CeNET / INET','2026-12-15T10:00:00.000Z','2026-12-15T10:00:00.000Z','2026-12-15T10:00:00.000Z','OK',1,NULL);
    INSERT INTO sync_state VALUES('SIME','2026-12-15T10:00:00.000Z','2026-12-15T10:00:00.000Z','2026-12-15T10:00:00.000Z','OK',1,NULL);
    INSERT INTO fdci_automation_control VALUES(1,'HALTED','OK');
    INSERT INTO fdci_import_checkpoint VALUES(1,12,3,'OK','2026-12-14T21:30:00.000Z');
    INSERT INTO push_deliveries VALUES(1,'https://push.invalid/eligible',1,'manual:eligible','failed',1,'PUSH_503',NULL,'2026-12-14T12:00:00Z','2026-12-14T12:00:00Z',NULL,NULL,NULL,NULL);
    INSERT INTO push_deliveries VALUES(2,'https://push.invalid/ambiguous',1,'manual:ambiguous','failed',1,'PUSH_500',NULL,'2026-12-14T12:00:00Z','2026-12-14T12:00:00Z',NULL,NULL,NULL,NULL);
    INSERT INTO push_deliveries VALUES(3,'https://push.invalid/max',1,'manual:max','failed',3,'PUSH_503',NULL,'2026-12-14T12:00:00Z','2026-12-14T12:00:00Z',NULL,NULL,NULL,NULL);
    INSERT INTO push_deliveries VALUES(4,'https://push.invalid/scheduled',1,'manual:scheduled','failed',1,'PUSH_503',NULL,'2026-12-14T12:00:00Z','2026-12-14T12:00:00Z',NULL,NULL,'2026-12-15T12:00:00.000Z',NULL);
    INSERT INTO push_deliveries VALUES(5,'https://push.invalid/duplicate',1,'manual:dup','failed',1,'PUSH_503',NULL,'2026-12-14T12:00:00Z','2026-12-14T12:00:00Z',NULL,NULL,NULL,NULL);
    INSERT INTO push_deliveries VALUES(6,'https://push.invalid/duplicate',1,'manual:dup','sent',1,NULL,NULL,'2026-12-14T12:00:00Z','2026-12-14T12:00:00Z','2026-12-14T12:00:01Z',NULL,NULL,NULL);
  `);
  const database = {
    prepare(sql: string) { return { bind(...values: unknown[]) {
      const args = values as (null | number | bigint | string | Uint8Array)[];
      const statement = {
        first: async <T>() => raw.prepare(sql).get(...args) as T | null,
        all: async <T>() => ({ results: raw.prepare(sql).all(...args) as T[] }),
        run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }),
        runSync: () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }),
      };
      return statement;
    } }; },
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

const LOCAL = { AUTOMATION_EXECUTION_MODE: "local_synthetic" };
const GITHUB = { GITHUB_AUTOMATION_TOKEN: "test_token_1234567890abcdef" };

test("horarios se calculan en hora de Tucumán y próxima ejecución nominal", () => {
  assert.deepEqual(tucumanTimesForCron("47 11,23 * * *"), ["08:47", "20:47"]);
  assert.deepEqual(tucumanTimesForCron("7 9 * * *"), ["06:07"]);
  assert.deepEqual(tucumanTimesForCron("7 10 * * *"), ["07:07"]);
  assert.deepEqual(tucumanTimesForCron("37 10 * * *"), ["07:37"]);
  assert.deepEqual(tucumanTimesForCron("7 11 * * *"), ["08:07"]);
  const newsNext = nextRunsForCron("47 11,23 * * *", NOW, 2);
  assert.deepEqual(newsNext.map((run) => run.at), ["2026-12-15T11:47:00.000Z", "2026-12-15T23:47:00.000Z"]);
  assert.deepEqual(newsNext.map((run) => run.time), ["08:47", "20:47"]);
  const simeNext = nextRunsForCron("7 9 * * *", NOW, 1);
  assert.equal(simeNext[0].at, "2026-12-16T09:07:00.000Z");
  assert.equal(simeNext[0].time, "06:07");
});

test("reintento local sintético ejecuta Noticias, informa contadores reales y resuelve el fallo", async () => {
  const { raw, database } = fixture();
  try {
    const first = await runAdminOperation(database, database, LOCAL, ADMIN, {
      action: "trigger_automation_sync", automationId: "news", idempotencyKey: "auto-local-0001", target: "automation:news",
    }, NOW);
    assert.equal(first.operation.status, "success");
    assert.equal(first.operation.resolved, true);
    assert.equal(first.operation.target, "automation:news");
    const counts = first.operation.result.counts as Record<string, number>;
    assert.deepEqual({ new: counts.new, updated: counts.updated, rejected: counts.rejected, duplicates: counts.duplicates }, { new: 1, updated: 0, rejected: 1, duplicates: 0 });
    assert.equal((raw.prepare("SELECT status FROM news_items LIMIT 1").get() as { status: string }).status, "candidate");
    assert.equal((raw.prepare("SELECT status FROM news_sync_status WHERE id=1").get() as { status: string }).status, "success");
    const repeat = await runAdminOperation(database, database, LOCAL, ADMIN, {
      action: "trigger_automation_sync", automationId: "news", idempotencyKey: "auto-local-0002", target: "automation:news",
    }, new Date("2026-12-15T11:00:00.000Z"));
    const secondCounts = repeat.operation.result.counts as Record<string, number>;
    assert.deepEqual({ new: secondCounts.new, updated: secondCounts.updated, rejected: secondCounts.rejected, duplicates: secondCounts.duplicates }, { new: 0, updated: 0, rejected: 1, duplicates: 1 });
    assert.equal(repeat.operation.resolved, false);
    const duplicate = await runAdminOperation(database, database, LOCAL, ADMIN, {
      action: "trigger_automation_sync", automationId: "news", idempotencyKey: "auto-local-0001", target: "automation:news",
    }, NOW);
    assert.equal(duplicate.duplicate, true);
    assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM admin_operations").get() as { n: number }).n, 2);
    // Reintento solo permitido tras un fallo registrado.
    await assert.rejects(runAdminOperation(database, database, LOCAL, ADMIN, {
      action: "retry_automation", automationId: "news", idempotencyKey: "auto-local-0003", target: "automation:news",
    }, NOW), (error: { code?: string; status?: number }) => error.status === 409 && error.code === "AUTOMATION_NOT_FAILED");
    raw.prepare("UPDATE news_sync_status SET status='failed',last_attempt_at='2026-12-15T11:05:00.000Z',last_successful_at='2026-12-14T22:00:00.000Z' WHERE id=1").run();
    const retry = await runAdminOperation(database, database, LOCAL, ADMIN, {
      action: "retry_automation", automationId: "news", idempotencyKey: "auto-local-0004", target: "automation:news",
    }, new Date("2026-12-15T11:06:00.000Z"));
    assert.equal(retry.operation.status, "success");
    assert.equal(retry.operation.resolved, true);
    const history = await listAdminOperations(database);
    assert.ok(history.some((operation) => operation.kind === "retry_automation" && operation.resolved));
    await assert.rejects(runAdminOperation(database, database, LOCAL, USER, {
      action: "trigger_automation_sync", automationId: "news", idempotencyKey: "auto-local-0005",
    }, NOW), { status: 403 });
    await assert.rejects(runAdminOperation(database, database, LOCAL, ADMIN, {
      action: "trigger_automation_sync", automationId: "arbitrary", idempotencyKey: "auto-local-0006",
    }, NOW), { status: 400 });
  } finally { raw.close(); }
});

test("índice de bloqueo impide dos ejecuciones simultáneas de la misma automatización", async () => {
  const { raw, database } = fixture();
  try {
    raw.prepare(`INSERT INTO admin_operations (id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at)
      VALUES('running-1','trigger_automation_sync','automation:news','En curso','running',0,'run-key-0001','{}',?,?)`).run(ADMIN, NOW.toISOString());
    await assert.rejects(runAdminOperation(database, database, LOCAL, ADMIN, {
      action: "trigger_automation_sync", automationId: "news", idempotencyKey: "run-key-0002",
    }, NOW), (error: { code?: string; status?: number }) => error.status === 409 && error.code === "OPERATION_IN_PROGRESS");
    assert.throws(() => raw.prepare(`INSERT INTO admin_operations (id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at)
      VALUES('running-2','retry_automation','automation:news','En curso','running',0,'run-key-0003','{}',?,?)`).run(ADMIN, NOW.toISOString()), /UNIQUE/);
    // Un diagnóstico en curso no bloquea la automatización.
    raw.prepare(`INSERT INTO admin_operations (id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at)
      VALUES('diag-1','run_diagnostics','automation:news','En curso','running',0,'run-key-0004','{}',?,?)`).run(ADMIN, NOW.toISOString());
  } finally { raw.close(); }
});

test("despacho GitHub usa workflow, ref e inputs fijos y nunca devuelve el token", async () => {
  resetAutomationGithubCache();
  const definition = automationDefinition("news")!;
  const calls: { url: string; method: string; body: unknown; auth: string | null }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method || "GET", body: init?.body ? JSON.parse(String(init.body)) : null, auth: headers.get("authorization") });
    if (url.endsWith("/repos/possee41/docentetuc")) return Response.json({ default_branch: "fix/navigation-community-1.1" });
    if (url.includes("/actions/workflows/news-discovery.yml/runs")) return Response.json({ workflow_runs: [] });
    if (url.endsWith("/actions/workflows/news-discovery.yml/dispatches")) return new Response(null, { status: 204 });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  const result = await dispatchGithubAutomation(definition, GITHUB, NOW, fetcher);
  assert.equal(result.ok, true);
  assert.equal(result.status, "running");
  const dispatchCall = calls.find((call) => call.url.endsWith("/dispatches"));
  assert.ok(dispatchCall);
  assert.equal(dispatchCall.method, "POST");
  assert.deepEqual(dispatchCall.body, { ref: "fix/navigation-community-1.1", inputs: { target: "production", dry_run: "false" } });
  assert.equal(dispatchCall.auth, `Bearer ${GITHUB.GITHUB_AUTOMATION_TOKEN}`);
  assert.equal(calls.every((call) => call.auth === `Bearer ${GITHUB.GITHUB_AUTOMATION_TOKEN}`), true);
  assert.equal(JSON.stringify(result).includes(GITHUB.GITHUB_AUTOMATION_TOKEN), false);
  assert.equal(result.ok && result.result.phase, "dispatched");
  assert.equal(result.ok && result.result.progress, 15);
  // sin token no inventa credencial ni despacha
  const noToken = await dispatchGithubAutomation(definition, {}, NOW, fetcher);
  assert.equal(noToken.ok, false);
  assert.equal(noToken.code, "GITHUB_CREDENTIAL_MISSING");
  // ejecución activa en GitHub bloquea un segundo despacho
  resetAutomationGithubCache();
  const activeCalls: string[] = [];
  const activeFetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); activeCalls.push(`${init?.method || "GET"} ${url}`);
    if (url.endsWith("/repos/possee41/docentetuc")) return Response.json({ default_branch: "fix/navigation-community-1.1" });
    if (url.includes("/runs")) return Response.json({ workflow_runs: [{ id: 99, status: "in_progress", conclusion: null, event: "schedule", created_at: NOW.toISOString(), updated_at: NOW.toISOString() }] });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const busy = await dispatchGithubAutomation(definition, GITHUB, NOW, activeFetcher);
  assert.equal(busy.ok, false);
  assert.equal(busy.code, "AUTOMATION_BUSY");
  assert.equal(activeCalls.some((call) => call.startsWith("POST")), false);
  // error HTTP no expone cuerpo crudo
  resetAutomationGithubCache();
  const denied = (async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/repos/possee41/docentetuc")) return Response.json({ default_branch: "fix/navigation-community-1.1" });
    if (String(input).includes("/runs")) return Response.json({ workflow_runs: [] });
    return Response.json({ message: "secret body NEVER_EXPOSE" }, { status: 403 });
  }) as typeof fetch;
  const failed = await dispatchGithubAutomation(definition, GITHUB, NOW, denied);
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "GITHUB_HTTP_403");
  assert.equal(JSON.stringify(failed).includes("NEVER_EXPOSE"), false);
});

test("seguimiento de ejecución GitHub actualiza progreso, resultado y páginas permitidas", async () => {
  const { raw, database } = fixture();
  try {
    resetAutomationGithubCache();
    raw.prepare(`INSERT INTO admin_operations (id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at)
      VALUES('gh-run-1','trigger_automation_sync','automation:news','Encolada','running',0,'gh-key-0001',?,?,?)`)
      .run(JSON.stringify({ automationId: "news", mode: "github", phase: "dispatched", progress: 15, workflowFile: "news-discovery.yml", dispatchedAt: "2026-12-15T10:57:00.000Z", startedAt: "2026-12-15T10:57:00.000Z", githubRunId: 12345 }), ADMIN, NOW.toISOString());
    raw.prepare(`INSERT INTO news_items(id,status,editorial_title,editorial_summary,created_at,updated_at) VALUES('new-gh','candidate','Nueva GH','Resumen',?,?)`).run("2026-12-15T10:58:00.000Z", "2026-12-15T10:58:00.000Z");
    const fetcher = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/actions/workflows/news-discovery.yml/runs")) return Response.json({ workflow_runs: [
        { id: 12345, status: "completed", conclusion: "success", event: "workflow_dispatch", created_at: "2026-12-15T10:57:02.000Z", updated_at: "2026-12-15T10:59:30.000Z" },
      ] });
      return Response.json({}, { status: 404 });
    }) as typeof fetch;
    await refreshRunningAutomationOperations(database, GITHUB, new Date("2026-12-15T11:00:00.000Z"), fetcher);
    const row = raw.prepare("SELECT status,summary,result_json,completed_at FROM admin_operations WHERE id='gh-run-1'").get() as Record<string, string>;
    assert.equal(row.status, "success");
    assert.match(row.summary, /completada en GitHub Actions/);
    const parsed = JSON.parse(row.result_json);
    assert.equal(parsed.phase, "completed");
    assert.equal(parsed.progress, 100);
    assert.equal(parsed.workflowUrl, "https://github.com/possee41/docentetuc/actions/runs/12345");
    assert.equal(parsed.counts.new >= 1, true);
    assert.equal(row.completed_at, "2026-12-15T10:59:30.000Z");
  } finally { raw.close(); }
});

test("recuperación de notificaciones fallidas solo reprograma filas seguras y no duplica", async () => {
  const { raw, database } = fixture();
  try {
    const before = Number((raw.prepare("SELECT COUNT(*) AS n FROM push_deliveries").get() as { n: number }).n);
    const op = await runAdminOperation(database, database, {}, ADMIN, { action: "recover_failed_push", idempotencyKey: "push-recover-0001", target: "notifications:push-recovery" }, NOW);
    assert.equal(op.operation.status, "success");
    assert.equal(op.operation.resolved, false);
    assert.equal(op.operation.result.recovered, 1);
    assert.equal(op.operation.result.duplicateRowsCreated, 0);
    assert.equal((raw.prepare("SELECT next_attempt_at FROM push_deliveries WHERE id=1").get() as { next_attempt_at: string }).next_attempt_at, NOW.toISOString());
    for (const id of [2, 3, 4, 5]) {
      assert.equal((raw.prepare("SELECT next_attempt_at FROM push_deliveries WHERE id=?").get(id) as { next_attempt_at: string | null }).next_attempt_at, id === 4 ? "2026-12-15T12:00:00.000Z" : null);
    }
    assert.equal(Number((raw.prepare("SELECT COUNT(*) AS n FROM push_deliveries").get() as { n: number }).n), before, "no inserta filas de entrega nuevas");
    const again = await recoverFailedPushNotifications(database, {}, NOW);
    assert.equal(again.status, "no_change");
    assert.equal(again.result.recovered, 0);
    assert.equal(again.result.duplicateRowsCreated, 0);
    assert.equal(JSON.stringify(op).includes("push.invalid"), false, "no expone endpoints push");
  } finally { raw.close(); }
});

test("diagnóstico de conectividad usa solo hosts fijos y resume respuestas y errores", async () => {
  const calls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input); calls.push(url);
    if (url.includes("comunicaciontucuman")) { const error = new Error("timeout"); error.name = "TimeoutError"; throw error; }
    if (url.includes("sime.educaciontuc")) return new Response("no", { status: 503 });
    const response = new Response("ok", { status: 200, headers: { "Content-Type": "text/html" } });
    return response;
  }) as typeof fetch;
  const result = await runConnectivityDiagnostic(fetcher, NOW);
  assert.equal(result.checks.length, 6);
  assert.equal(calls.length, 6);
  assert.ok(calls.every((url) => ["educaciontuc.gov.ar", "comunicaciontucuman.gob.ar", "infd.edu.ar", "cenet.inet.edu.ar"].some((host) => url.includes(host))));
  const byId = Object.fromEntries(result.checks.map((check) => [check.id, check]));
  assert.equal(byId["news-ministry"].reachable, true);
  assert.equal(byId["news-ministry"].statusCode, 200);
  assert.equal(byId["news-comtucuman"].reachable, false);
  assert.equal(byId["news-comtucuman"].errorType, "TIMEOUT");
  assert.equal(byId["sime"].reachable, false);
  assert.equal(byId["sime"].errorType, "HTTP_503");
  assert.equal(result.overall, "warning");
  assert.equal(result.status, "warning");
  assert.match(result.summary, /4 de 6 fuentes respondieron correctamente/);
});

test("panel de automatizaciones integra programación, estado y recuperación sin exponer secretos", async () => {
  const { raw, database } = fixture();
  try {
    const data = await adminAutomations(database, database, LOCAL, NOW);
    assert.equal(data.executionMode, "local_synthetic");
    assert.equal(data.automations.length, 6);
    const news = data.automations.find((item) => item.id === "news")!;
    assert.equal(news.manual.enabled, true);
    assert.equal(news.manual.mode, "local_synthetic");
    assert.equal(news.retry.enabled, true);
    assert.equal(news.nextRun?.time, "08:47");
    assert.equal(news.schedules[0].timesTucuman.includes("20:47"), true);
    assert.equal(news.lastRun?.outcome, "failed");
    const infd = data.automations.find((item) => item.id === "infd")!;
    assert.equal(infd.manual.enabled, false);
    assert.match(infd.manual.reason || "", /vista previa sintética/);
    const sime = data.automations.find((item) => item.id === "sime")!;
    assert.equal(sime.manual.enabled, false);
    assert.match(sime.manual.reason || "", /SIME/);
    assert.equal(data.push.failed, 5);
    assert.equal(data.push.recoverable, 1);
    assert.equal(data.push.dispatchMode, "disabled");
    assert.equal(data.githubConfigured, false);
    const json = JSON.stringify(data);
    assert.equal(json.includes("test_token"), false);
    assert.equal(json.includes("push.invalid"), false);
  } finally { raw.close(); }
});

test("fallos de automatización y conectividad se integran como incidencias con clasificación", async () => {
  const { raw, database } = fixture();
  try {
    raw.prepare("UPDATE news_sync_status SET status='success',last_attempt_at='2026-12-15T10:00:00.000Z',last_successful_at='2026-12-15T10:00:00.000Z' WHERE id=1").run();
    raw.prepare(`INSERT INTO admin_operations (id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at,completed_at)
      VALUES('auto-fail-1','trigger_automation_sync','automation:news','No se pudo despachar el workflow en GitHub Actions.','failed',0,'fail-key-1',?,?,?,?)`)
      .run(JSON.stringify({ automationId: "news", mode: "github", phase: "failed", errorCode: "GITHUB_HTTP_401" }), ADMIN, NOW.toISOString(), NOW.toISOString());
    raw.prepare(`INSERT INTO admin_operations (id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at,completed_at)
      VALUES('conn-fail-1','diagnose_connectivity','connectivity','Diagnóstico de conectividad: 5 de 6 fuentes respondieron correctamente.','warning',0,'conn-key-1',?,?,?,?)`)
      .run(JSON.stringify({ overall: "warning", checks: [{ id: "sime", label: "SIME", host: "sime.educaciontuc.gov.ar", reachable: false, statusCode: null, errorType: "TIMEOUT", latencyMs: 6000 }] }), ADMIN, NOW.toISOString(), NOW.toISOString());
    const data = await adminIncidents(database, database, {}, new Date("2026-12-15T11:30:00.000Z"));
    const automationIncident = data.incidents.find((incident) => incident.id === "automation-run:news");
    assert.ok(automationIncident);
    assert.equal(automationIncident.classification, "requires_configuration");
    assert.equal(automationIncident.actions.some((action) => action.navigateTo === "automations"), true);
    assert.ok(automationIncident.technicalReport.includes("Informe técnico"));
    const connectivity = data.incidents.find((incident) => incident.id === "connectivity:sime");
    assert.ok(connectivity);
    assert.equal(connectivity.classification, "external");
    assert.equal(connectivity.cause.status, "pending");
    assert.equal(JSON.stringify(data).includes("test_token"), false);
  } finally { raw.close(); }
});

test("panel incorpora Automatizaciones con controles y sin exponer el token", () => {
  const panel = readFileSync(new URL("../components/admin-panel.tsx", import.meta.url), "utf8");
  const section = readFileSync(new URL("../components/admin/admin-automations-section.tsx", import.meta.url), "utf8");
  const control = readFileSync(new URL("./automation-control.ts", import.meta.url), "utf8");
  assert.ok(panel.includes('label: "Automatizaciones"'));
  assert.ok(panel.includes('<AutomationsSection onNavigate={changeSection} />'));
  for (const marker of ["Horario programado", "Última ejecución", "Ejecutar sincronización manual", "Reintentar fallo", "Reintentar entregas seguras",
    "Diagnosticar conectividad", "Nuevos", "Actualizados", "Rechazados", "Duplicados", "Historial de automatizaciones", "Actualizando automáticamente", "Seguimiento FDCI"]) assert.ok(section.includes(marker), marker);
  assert.ok(control.includes("https://api.github.com"));
  assert.ok(control.includes("AUTOMATION_EXECUTION_MODE"));
  assert.ok(control.includes("idx_admin_operations_active_automation") === false);
  assert.equal(control.includes("console.log(token"), false);
  assert.equal(control.includes('redirect: "error"'), false);
});

test("solo las automatizaciones canónicas autorizadas pueden despacharse; SIME y Juntas quedan bloqueadas y FDCI usa su workflow acotado", async () => {
  const calls: { url: string; method: string }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => { calls.push({ url: String(input), method: init?.method || "GET" }); return Response.json({}, { status: 500 }); }) as typeof fetch;
  const { raw, database } = fixture();
  try {
    // En modo producción con token, las definiciones no autorizadas siguen sin habilitar ejecución manual.
    const data = await adminAutomations(database, database, GITHUB, NOW, fetcher);
    for (const id of ["sime", "juntas"]) {
      const card = data.automations.find((item) => item.id === id)!;
      assert.equal(card.manual.enabled, false, id);
      assert.equal(card.retry.enabled, false, id);
      assert.match(card.manual.reason || "", /workflow|propietario|HALTED/i);
      const outcome = await executeAutomationOperation("trigger_automation_sync", database, database, GITHUB, { automationId: id }, NOW, fetcher);
      assert.equal(outcome.status, "no_change", id);
      assert.equal(outcome.result.phase, "blocked", id);
      assert.equal(outcome.result.errorCode, "AUTOMATION_UNAVAILABLE", id);
    }
    const fdci = data.automations.find((item) => item.id === "fdci")!;
    assert.equal(fdci.manual.enabled, true);
    assert.equal(fdci.manual.mode, "github");
    assert.match(fdci.manual.confirmation || "", /máximo 2 publicaciones|maximo 2 publicaciones|2 publicaciones/i);
    assert.equal(fdci.schedules[0]?.cron, "17 11,23 * * *");
    assert.deepEqual(fdci.schedules[0]?.timesTucuman, ["08:17", "20:17"]);
    assert.equal(fdci.fdci?.controlStatus, "HALTED");
    assert.equal(fdci.fdci?.checkpointRevision, 12);
    assert.equal(fdci.fdci?.checkpointCycle, 3);
    assert.equal(fdci.fdci?.pendingQueue, 0);
    assert.equal(fdci.fdci?.lastCompletedAt, "2026-12-14T21:30:00.000Z");
    for (const id of ["news", "infd", "cenet", "fdci"]) assert.equal(data.automations.find((item) => item.id === id)!.manual.enabled, true, id);
    assert.equal(calls.every((call) => call.method === "GET" && !call.url.includes("/dispatches")), true, "la evaluación de estado solo lee, nunca despacha");
  } finally { raw.close(); }
  calls.length = 0;
  const canonical = automationDefinition("news")!;
  const crafted = { ...canonical, workflowFile: "juntas-maintenance-production.yml", githubManualAllowed: true } as typeof canonical;
  const blocked = await dispatchGithubAutomation(crafted, GITHUB, NOW, fetcher);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "AUTOMATION_NOT_ALLOWED");
  assert.equal(calls.length, 0);
  const disallowed = { ...automationDefinition("sime")!, githubManualAllowed: true } as typeof canonical;
  const blockedSime = await dispatchGithubAutomation(disallowed, GITHUB, NOW, fetcher);
  assert.equal(blockedSime.ok, false);
  assert.equal(blockedSime.code, "AUTOMATION_NOT_ALLOWED");
  assert.equal(calls.length, 0);
  const craftedFdci = { ...automationDefinition("fdci")!, workflowFile: "juntas-maintenance-production.yml" } as typeof canonical;
  const blockedFdci = await dispatchGithubAutomation(craftedFdci, GITHUB, NOW, fetcher);
  assert.equal(blockedFdci.ok, false);
  assert.equal(blockedFdci.code, "AUTOMATION_NOT_ALLOWED");
  assert.equal(calls.length, 0);
  for (const id of ["news", "infd", "cenet", "fdci"]) {
    const allowed = automationDefinition(id)!;
    assert.equal(["news-discovery.yml", "daily-production-sources.yml", "fdci-automation.yml"].includes(allowed.workflowFile || ""), true, id);
  }
});

test("FDCI manual desde Administración despacha su workflow canónico sin parámetros arbitrarios", async () => {
  resetAutomationGithubCache();
  const calls: { url: string; method: string; body: unknown; auth: string | null }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method || "GET", body: init?.body ? JSON.parse(String(init.body)) : null, auth: headers.get("authorization") });
    if (url.endsWith("/repos/possee41/docentetuc")) return Response.json({ default_branch: "fix/navigation-community-1.1" });
    if (url.includes("/actions/workflows/fdci-automation.yml/runs")) return Response.json({ workflow_runs: [] });
    if (url.endsWith("/actions/workflows/fdci-automation.yml/dispatches")) return new Response(null, { status: 204 });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  const result = await dispatchGithubAutomation(automationDefinition("fdci")!, GITHUB, NOW, fetcher);
  assert.equal(result.ok, true);
  const dispatchCall = calls.find((call) => call.url.endsWith("/dispatches"));
  assert.ok(dispatchCall);
  assert.match(dispatchCall.url, /fdci-automation\.yml\/dispatches$/);
  assert.deepEqual(dispatchCall.body, { ref: "fix/navigation-community-1.1", inputs: {} });
  assert.equal(dispatchCall.auth, `Bearer ${GITHUB.GITHUB_AUTOMATION_TOKEN}`);
  assert.equal(JSON.stringify(result).includes(GITHUB.GITHUB_AUTOMATION_TOKEN), false);
});
