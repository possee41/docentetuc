import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  AUTOMATION_DRY_RUN_FLAG, AUTOMATION_REPOSITORY, AUTOMATION_SCHEDULER_FLAG, AUTOMATION_SCHEDULES, AUTOMATION_SOURCES_FLAG,
  MAX_CYCLE_ATTEMPTS, MAX_DISPATCH_REQUESTS_PER_CYCLE, cycleArtDate, cycleIdForSlot, dispatchRequestWindow, dueSchedules,
  nominalCycleForSchedule, parseCycleId, runAutomationScheduler, runNameForCycle,
} from "../scripts/automation-scheduler.mjs";
import { createScheduledHandler } from "../scripts/scheduled-task.mjs";
import { scheduledCycleDisposition } from "../scripts/daily-sources.mjs";

const TOKEN = "test_token_1234567890abcdef";
const ENV = {
  [AUTOMATION_SCHEDULER_FLAG]: "true",
  [AUTOMATION_SOURCES_FLAG]: "sime,infd,cenet,juntas,news",
  CRON_SECRET: "synthetic-cron-secret",
  GITHUB_AUTOMATION_TOKEN: TOKEN,
};
const JOB_FOR_WORKFLOW: Record<string, string> = {
  "daily-production-sources.yml": "sync",
  "juntas-maintenance-production.yml": "maintain",
  "news-discovery.yml": "production",
};
const STEPS_FOR_WORKFLOW: Record<string, string[]> = {
  "daily-production-sources.yml": ["Synchronize one bounded source and close its temporary lease", "Require completed synchronization evidence"],
  "juntas-maintenance-production.yml": ["One bounded collection with ACK and mandatory close", "Require completed Juntas evidence", "Independent idempotent closure, including failures"],
  "news-discovery.yml": ["Collect feeds in Node and persist at most five candidates", "Require completed News synchronization evidence"],
};

type RunRow = {
  id: number;
  event?: string;
  status?: string;
  conclusion?: string | null;
  display_title?: string;
  created_at?: string;
  run_started_at?: string;
  updated_at?: string;
  jobs?: { name: string; conclusion: string; steps?: { name: string; conclusion: string }[] }[];
  [key: string]: unknown;
};
type FixtureOptions = {
  defaultBranch?: string;
  runs?: Record<string, RunRow[]>;
  record?: boolean;
  recordConclusion?: string;
  recordJobs?: { name: string; conclusion: string; steps?: { name: string; conclusion: string }[] }[];
  recordAt?: string;
  dispatchStatus?: number;
  failDispatches?: number;
  throwOnDispatch?: boolean;
};
function fixture(options: FixtureOptions = {}) {
  const { defaultBranch = AUTOMATION_REPOSITORY.defaultBranch, record = false, recordConclusion = "success",
    recordJobs, recordAt = "2026-12-17T09:10:00.000Z", dispatchStatus = 204, failDispatches = 0, throwOnDispatch = false } = options;
  const calls: { method: string; url: string; auth: string | null; body: unknown }[] = [];
  const state: Record<string, RunRow[]> = Object.fromEntries(Object.entries(options.runs || {}).map(([key, value]) => [key, value.map((run) => ({ ...run }))]));
  let nextRunId = 9000, failures = failDispatches;
  const jobsFor = (workflow: string, run: RunRow) => {
    if (run.jobs) return run.jobs;
    const conclusion = run.conclusion === "success" ? "success" : "failure";
    const steps = (STEPS_FOR_WORKFLOW[workflow] || []).map(name => ({ name, conclusion }));
    if (workflow === "juntas-maintenance-production.yml")
      return [{ name: "preflight", conclusion: "success", steps: [] }, { name: JOB_FOR_WORKFLOW[workflow], conclusion, steps }];
    return [{ name: JOB_FOR_WORKFLOW[workflow], conclusion, steps }];
  };
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), method = init?.method || "GET", headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, auth: headers.get("authorization"), body });
    if (url === `https://api.github.com/repos/${AUTOMATION_REPOSITORY.owner}/${AUTOMATION_REPOSITORY.name}`) return Response.json({ default_branch: defaultBranch });
    const runsMatch = url.match(/\/actions\/workflows\/([^/]+)\/runs\?per_page=50$/);
    if (runsMatch) return Response.json({ workflow_runs: state[decodeURIComponent(runsMatch[1])] || [] });
    const jobsMatch = url.match(/\/actions\/runs\/(\d+)\/jobs\?per_page=100$/);
    if (jobsMatch) {
      const id = Number(jobsMatch[1]);
      for (const [workflow, rows] of Object.entries(state)) {
        const run = rows.find((item) => item.id === id);
        if (run) return Response.json({ jobs: jobsFor(workflow, run) });
      }
      return Response.json({ jobs: [] });
    }
    const dispatchMatch = url.match(/\/actions\/workflows\/([^/]+)\/dispatches$/);
    if (dispatchMatch) {
      if (throwOnDispatch) throw Error(`network secret ${TOKEN}`);
      if (failures > 0) { failures--; return Response.json({ message: `secret ${TOKEN}` }, { status: dispatchStatus }); }
      if (record) {
        const workflow = decodeURIComponent(dispatchMatch[1]);
        const cycleId = body.inputs.cycle_id, attempt = Number(body.inputs.cycle_attempt || "1");
        const row: RunRow = {
          id: nextRunId++, event: "workflow_dispatch", status: "completed", conclusion: recordConclusion,
          display_title: runNameForCycle(cycleId, attempt), created_at: recordAt, updated_at: recordAt, run_started_at: recordAt,
          ...(recordJobs ? { jobs: recordJobs } : {}),
        };
        (state[workflow] ||= []).unshift(row);
      }
      return new Response(null, { status: 204 });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  return { calls, fetcher, state, posts: () => calls.filter((call) => call.method === "POST") };
}
const at = (iso: string) => new Date(iso);

test("horarios nominales, ciclos UTC, cambio de fecha ART y límites de intentos", () => {
  assert.deepEqual(AUTOMATION_SCHEDULES.map(item => [item.id, item.workflow, [...item.slotsUtc], item.requiredJob]), [
    ["sime", "daily-production-sources.yml", ["09:07"], "sync"],
    ["infd", "daily-production-sources.yml", ["10:07"], "sync"],
    ["cenet", "daily-production-sources.yml", ["10:37"], "sync"],
    ["juntas", "juntas-maintenance-production.yml", ["11:07"], "maintain"],
    ["news", "news-discovery.yml", ["11:47", "23:47"], "production"],
  ]);
  assert.equal(AUTOMATION_SCHEDULES.find(item => item.id === "news")?.concurrencyGroup, "daily-public-source-writes");
  const slot = new Date("2026-12-17T09:07:00.000Z");
  const cycle = cycleIdForSlot("sime", slot);
  assert.equal(cycle, "sime:2026-12-17T09:07Z");
  assert.equal(runNameForCycle(cycle, 1), "DocenteTuc sime:2026-12-17T09:07Z");
  assert.equal(runNameForCycle(cycle, 2), "DocenteTuc sime:2026-12-17T09:07Z#2");
  assert.equal(runNameForCycle(cycle, 3), "DocenteTuc sime:2026-12-17T09:07Z#3");
  assert.throws(() => runNameForCycle(cycle, MAX_CYCLE_ATTEMPTS + 1), /AUTOMATION_ATTEMPT_INVALID/);
  assert.deepEqual(parseCycleId(cycle, "sime"), { scheduleId: "sime", slotAt: slot.toISOString(), cycleId: cycle });
  assert.equal(parseCycleId(cycle, "news"), null);
  assert.equal(parseCycleId("sime:2026-12-17T09:08Z", "sime"), null);
  assert.equal(cycleArtDate(cycle), "2026-12-17");
  assert.equal(cycleArtDate("news:2026-12-16T23:47Z"), "2026-12-16");
  const acrossUtcMidnight = nominalCycleForSchedule("news", at("2026-12-17T00:05:00.000Z"));
  assert.equal(acrossUtcMidnight.cycleId, "news:2026-12-16T23:47Z");
  assert.equal(acrossUtcMidnight.artDate, "2026-12-16");
  assert.throws(() => cycleIdForSlot("sime", new Date("2026-12-17T09:08:00.000Z")), /AUTOMATION_SLOT_INVALID/);
  const zero = "2026-12-17T09:07:00.000Z";
  const eligible = [
    ["2026-12-17T09:10:00.000Z", 1], ["2026-12-17T09:25:00.000Z", 2], ["2026-12-17T09:40:00.000Z", 3],
    ["2026-12-17T09:55:00.000Z", 4], ["2026-12-17T10:10:00.000Z", 5], ["2026-12-17T10:25:00.000Z", 6],
    ["2026-12-17T10:40:00.000Z", 7], ["2026-12-17T10:55:00.000Z", 8],
  ] as const;
  for (const [iso, window] of eligible) assert.deepEqual(dispatchRequestWindow(new Date(zero), at(iso)),
    { eligible: true, window, exhausted: false, offsetMs: 3 * 60_000 }, iso);
  assert.equal(dispatchRequestWindow(new Date(zero), at("2026-12-17T09:15:00.000Z")).eligible, false);
  assert.equal(dispatchRequestWindow(new Date(zero), at("2026-12-17T11:07:00.000Z")).exhausted, true);
  assert.equal(eligible.length, MAX_DISPATCH_REQUESTS_PER_CYCLE);
});

test("el ledger distingue ciclo ya completado de intento fallido o pendiente que debe retomarse", () => {
  const day = "2026-12-17";
  assert.deepEqual(scheduledCycleDisposition({ lastScheduledDay: undefined }, day), { completed: false, resume: false });
  assert.deepEqual(scheduledCycleDisposition({ lastScheduledDay: "2026-12-16" }, day), { completed: false, resume: false });
  assert.deepEqual(scheduledCycleDisposition({ lastScheduledDay: day, pending: 0, lastRun: undefined }, day), { completed: false, resume: true });
  assert.deepEqual(scheduledCycleDisposition({ lastScheduledDay: day, pending: 1, lastRun: { completed: true, at: "2026-12-17T09:20:00Z" } }, day), { completed: false, resume: true });
  assert.deepEqual(scheduledCycleDisposition({ lastScheduledDay: day, pending: 0, lastRun: { completed: false, at: "2026-12-17T09:20:00Z" } }, day), { completed: false, resume: true });
  assert.deepEqual(scheduledCycleDisposition({ lastScheduledDay: day, pending: 0, lastRun: { completed: true, at: "2026-12-16T09:20:00Z" } }, day), { completed: false, resume: true });
  assert.deepEqual(scheduledCycleDisposition({ lastScheduledDay: day, pending: 0, lastRun: { completed: true, at: "2026-12-17T09:20:00Z" } }, day), { completed: true, resume: false });
});

test("la ventana de recuperación respeta allowlist y no adelanta horarios futuros", () => {
  assert.deepEqual(dueSchedules(at("2026-12-17T09:04:00.000Z")), []);
  const due = dueSchedules(at("2026-12-17T09:10:00.000Z"));
  assert.deepEqual(due.map(item => [item.scheduleId, item.cycleId, item.ageMinutes]), [["sime", "sime:2026-12-17T09:07Z", 3]]);
  assert.equal(dueSchedules(at("2026-12-17T11:08:00.000Z")).some(item => item.scheduleId === "sime"), false);
  assert.equal(dueSchedules(at("2026-12-17T09:10:00.000Z"), 120, new Set(["infd"])).length, 0);
  assert.throws(() => dueSchedules(new Date(), 1), /AUTOMATION_RECOVERY_INVALID/);
});

test("desactivado por defecto, sin fuentes, mantenimiento o credenciales no toca GitHub", async () => {
  const f = fixture();
  assert.equal((await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: {}, fetcher: f.fetcher })).status, "disabled");
  const empty = await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "" }, fetcher: f.fetcher });
  assert.deepEqual([empty.status, empty.code], ["disabled", "AUTOMATION_SOURCES_EMPTY"]);
  for (const bad of ["sime,desconocida", " sime", "SIME", "sime,sime"]) {
    const invalid = await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: bad }, fetcher: f.fetcher });
    assert.deepEqual([invalid.status, invalid.code], ["failed", "AUTOMATION_SOURCES_INVALID"], bad);
  }
  assert.equal((await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SCHEDULER_FLAG]: "TRUE" }, fetcher: f.fetcher })).status, "disabled");
  const upperDryRun = fixture();
  const activeWithOddDryRun = await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"),
    environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime", [AUTOMATION_DRY_RUN_FLAG]: "TRUE" }, fetcher: upperDryRun.fetcher });
  // Sólo el literal minúsculo "true" es dry-run en Cloudflare; GitHub usa la misma comparación exacta.
  assert.equal(activeWithOddDryRun.status, "dispatched");
  assert.equal(upperDryRun.posts().length, 1);
  assert.equal((await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { ...ENV, DOCENTETUC_MAINTENANCE_MODE: "true" }, fetcher: f.fetcher })).status, "maintenance-paused");
  assert.equal((await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { [AUTOMATION_SCHEDULER_FLAG]: "true", CRON_SECRET: "x" }, fetcher: f.fetcher })).status, "credential-missing");
  assert.equal(f.calls.length, 0);
});

test("despacha el ciclo SIME con SHA/inputs fijos, intento y rama por defecto sin exponer el token", async () => {
  const f = fixture();
  const result = await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: f.fetcher });
  assert.equal(result.status, "dispatched");
  assert.deepEqual(result.dispatched, [{ scheduleId: "sime", cycleId: "sime:2026-12-17T09:07Z", action: "dispatched", attempt: 1, dispatchWindow: 1 }]);
  assert.equal(JSON.stringify(result).includes(TOKEN), false);
  assert.equal(f.calls.every(call => !call.url.includes(TOKEN)), true);
  assert.equal(f.calls.every(call => call.auth === `Bearer ${TOKEN}`), true);
  const post = f.posts()[0];
  assert.equal(post.url.endsWith("/actions/workflows/daily-production-sources.yml/dispatches"), true);
  assert.deepEqual(post.body, { ref: AUTOMATION_REPOSITORY.defaultBranch,
    inputs: { source: "sime", confirm_sime_recovery: "false", cycle_id: "sime:2026-12-17T09:07Z", cycle_attempt: "1" } });
  assert.equal(f.calls.some(call => call.url.includes("news-discovery.yml")), false);
  assert.equal(f.calls.some(call => call.url.includes("juntas-maintenance-production.yml")), true);
});

test("dry-run valida sin despachos productivos y respeta concurrencia virtual", async () => {
  const f = fixture();
  const result = await runAutomationScheduler({ now: at("2026-12-17T11:10:00.000Z"),
    environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "infd,cenet,juntas,news", [AUTOMATION_DRY_RUN_FLAG]: "true" }, fetcher: f.fetcher });
  assert.equal(result.status, "dry-run");
  assert.equal(f.posts().length, 0);
  assert.deepEqual(result.dispatched.map(item => [item.scheduleId, item.action, item.attempt, item.dispatchWindow]), [
    ["infd", "would-dispatch", 1, 5], ["cenet", "skip-busy", 1, undefined], ["juntas", "skip-busy", 1, undefined],
  ]);
  const news = await runAutomationScheduler({ now: at("2026-12-17T11:50:00.000Z"),
    environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "news", [AUTOMATION_DRY_RUN_FLAG]: "true" }, fetcher: f.fetcher });
  assert.equal(news.status, "dry-run");
  assert.deepEqual(news.dispatched.map(item => [item.scheduleId, item.action, item.attempt, item.dispatchWindow]), [["news", "would-dispatch", 1, 1]]);
  assert.equal(f.posts().length, 0);
});

test("transición: un ciclo reciente se recupera al activar y la suspensión vuelve a disabled sin llamadas", async () => {
  const active = fixture();
  // Slot 09:07, activación tardía a las 09:55: la ventana de recuperación aún cubre el ciclo.
  const result = await runAutomationScheduler({ now: at("2026-12-17T09:55:00.000Z"),
    environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: active.fetcher });
  assert.equal(result.status, "dispatched");
  assert.equal(result.dispatched[0].dispatchWindow, 4);
  assert.equal(active.posts().length, 1);
  const suspended = await runAutomationScheduler({ now: at("2026-12-17T10:00:00.000Z"), fetcher: active.fetcher,
    environment: { ...ENV, [AUTOMATION_SCHEDULER_FLAG]: "false", [AUTOMATION_SOURCES_FLAG]: "sime" } });
  assert.equal(suspended.status, "disabled");
  assert.equal(active.posts().length, 1);
});

test("solo un run exitoso con el job requerido completa el ciclo; un run fallido no se confunde con éxito", async () => {
  const cycle = "sime:2026-12-17T09:07Z";
  const existing = fixture({ runs: { "daily-production-sources.yml": [
    { id: 101, event: "workflow_dispatch", status: "completed", conclusion: "success", display_title: "DocenteTuc sime:2026-12-17T09:07Z", created_at: "2026-12-17T09:10:00.000Z" },
  ] } });
  const repeated = await runAutomationScheduler({ now: at("2026-12-17T09:20:00.000Z"), environment: ENV, fetcher: existing.fetcher });
  assert.equal(repeated.status, "complete");
  assert.deepEqual(repeated.dispatched, [{ scheduleId: "sime", cycleId: cycle, action: "complete", attempt: 1, runId: 101 }]);
  assert.equal(existing.posts().length, 0);
  const skippedJob = fixture({ runs: { "daily-production-sources.yml": [
    { id: 102, event: "workflow_dispatch", status: "completed", conclusion: "success", display_title: "DocenteTuc sime:2026-12-17T09:07Z",
      created_at: "2026-12-17T09:10:00.000Z", jobs: [{ name: "sync", conclusion: "success",
        steps: [{ name: "Synchronize one bounded source and close its temporary lease", conclusion: "skipped" }] }] },
  ] } });
  const incomplete = await runAutomationScheduler({ now: at("2026-12-17T09:25:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: skippedJob.fetcher });
  assert.equal(incomplete.dispatched[0].action, "dispatched");
  assert.equal(incomplete.dispatched[0].attempt, 2);
  assert.equal((skippedJob.posts()[0].body as { inputs: Record<string, string> }).inputs.cycle_attempt, "2");

  const failed = fixture({ runs: { "daily-production-sources.yml": [
    { id: 103, event: "workflow_dispatch", status: "completed", conclusion: "failure", display_title: "DocenteTuc sime:2026-12-17T09:07Z", created_at: "2026-12-17T09:10:00.000Z" },
  ] }, record: true, recordAt: "2026-12-17T09:25:00.000Z" });
  const retried = await runAutomationScheduler({ now: at("2026-12-17T09:25:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: failed.fetcher });
  assert.equal(retried.status, "dispatched");
  assert.equal(retried.dispatched[0].attempt, 2);
  assert.equal(failed.posts().length, 1);
  const completed = await runAutomationScheduler({ now: at("2026-12-17T09:30:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: failed.fetcher });
  assert.equal(completed.dispatched[0].action, "complete");
  assert.equal(completed.dispatched[0].attempt, 2);
  assert.equal(failed.posts().length, 1);
});

test("fallos, cancelados y respuestas ambiguas se reconcilian y nunca superan tres intentos", async () => {
  const cycle = "sime:2026-12-17T09:07Z";
  const ambiguousHttp = fixture({ failDispatches: 1, dispatchStatus: 503 });
  const first = await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: ambiguousHttp.fetcher });
  assert.equal(first.status, "failed");
  assert.deepEqual(first.dispatched, [{ scheduleId: "sime", cycleId: cycle, action: "ambiguous", attempt: 1, dispatchWindow: 1, code: "GITHUB_HTTP_503" }]);
  assert.equal(JSON.stringify(first).includes(TOKEN), false);
  const ambiguousNetwork = fixture({ failDispatches: 1, throwOnDispatch: true });
  const network = await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: ambiguousNetwork.fetcher });
  assert.equal(network.dispatched[0].action, "ambiguous");
  assert.equal(network.dispatched[0].code, "GITHUB_NETWORK_ERROR");
  assert.equal(network.dispatched[0].dispatchWindow, 1);
  // La respuesta ambigua pudo haber creado el run: al aparecer, se reconcilia sin nuevo POST.
  const appeared = fixture({ runs: { "daily-production-sources.yml": [
    { id: 201, event: "workflow_dispatch", status: "completed", conclusion: "success", display_title: "DocenteTuc sime:2026-12-17T09:07Z", created_at: "2026-12-17T09:10:00.000Z" },
  ] } });
  const reconciled = await runAutomationScheduler({ now: at("2026-12-17T09:25:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: appeared.fetcher });
  assert.equal(reconciled.dispatched[0].action, "complete");
  assert.equal(appeared.posts().length, 0);
  // Fallos HTTP sin run visible: cada ciclo tiene como máximo 8 solicitudes HTTP
  // (una por ventana de 15 min); reutilizan el intento de ejecución 1 sin multiplicarlo.
  const hiddenFailures = fixture({ failDispatches: 100, dispatchStatus: 503 });
  const allowed = [
    "2026-12-17T09:10:00.000Z", "2026-12-17T09:25:00.000Z", "2026-12-17T09:40:00.000Z", "2026-12-17T09:55:00.000Z",
    "2026-12-17T10:10:00.000Z", "2026-12-17T10:25:00.000Z", "2026-12-17T10:40:00.000Z", "2026-12-17T10:55:00.000Z",
  ];
  const attempts = [];
  for (const iso of allowed) {
    const result = await runAutomationScheduler({ now: at(iso), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: hiddenFailures.fetcher });
    attempts.push(result.dispatched[0]);
  }
  assert.equal(hiddenFailures.posts().length, 8);
  assert.deepEqual(attempts.map(item => item.dispatchWindow), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(attempts.every(item => item.action === "ambiguous" && item.code === "GITHUB_HTTP_503" && item.attempt === 1), true);
  const closed = await runAutomationScheduler({ now: at("2026-12-17T09:15:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: hiddenFailures.fetcher });
  assert.deepEqual(closed.dispatched[0], { scheduleId: "sime", cycleId: cycle, action: "deferred", attempt: 1, code: "AUTOMATION_DISPATCH_WINDOW_CLOSED" });
  assert.equal(hiddenFailures.posts().length, 8);
  const atBoundary = await runAutomationScheduler({ now: at("2026-12-17T11:07:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: hiddenFailures.fetcher });
  assert.equal(atBoundary.status, "failed");
  assert.deepEqual(atBoundary.dispatched[0], { scheduleId: "sime", cycleId: cycle, action: "exhausted", attempt: 1, code: "AUTOMATION_RECOVERY_WINDOW_EXHAUSTED" });
  assert.equal(hiddenFailures.posts().length, 8);
  const afterWindow = await runAutomationScheduler({ now: at("2026-12-17T11:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: hiddenFailures.fetcher });
  assert.equal(afterWindow.status, "idle");
  assert.equal(hiddenFailures.posts().length, 8);
  // Tres intentos visibles fallidos/cancelados quedan agotados y no generan un cuarto POST.
  const exhaustedRuns = fixture({ runs: { "daily-production-sources.yml": [
    { id: 211, event: "workflow_dispatch", status: "completed", conclusion: "failure", display_title: "DocenteTuc sime:2026-12-17T09:07Z", created_at: "2026-12-17T09:10:00.000Z" },
    { id: 212, event: "workflow_dispatch", status: "completed", conclusion: "cancelled", display_title: "DocenteTuc sime:2026-12-17T09:07Z#2", created_at: "2026-12-17T09:20:00.000Z" },
    { id: 213, event: "workflow_dispatch", status: "completed", conclusion: "timed_out", display_title: "DocenteTuc sime:2026-12-17T09:07Z#3", created_at: "2026-12-17T09:30:00.000Z" },
  ] } });
  const exhausted = await runAutomationScheduler({ now: at("2026-12-17T09:40:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: exhaustedRuns.fetcher });
  assert.equal(exhausted.status, "failed");
  assert.deepEqual(exhausted.dispatched[0], { scheduleId: "sime", cycleId: cycle, action: "exhausted", attempt: 3, code: "AUTOMATION_RETRY_EXHAUSTED" });
  assert.equal(exhaustedRuns.posts().length, 0);
});

test("retraso de visibilidad: reintenta dentro de la ventana de recuperación y el guard de workflow deduplica escrituras", async () => {
  const delayed = fixture();
  const first = await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: delayed.fetcher });
  assert.equal(first.dispatched[0].action, "dispatched");
  assert.equal(first.dispatched[0].attempt, 1);
  assert.equal(first.dispatched[0].dispatchWindow, 1);
  const between = await runAutomationScheduler({ now: at("2026-12-17T09:15:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: delayed.fetcher });
  assert.equal(between.dispatched[0].action, "deferred");
  assert.equal(delayed.posts().length, 1);
  const stillHidden = await runAutomationScheduler({ now: at("2026-12-17T09:25:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: delayed.fetcher });
  assert.equal(stillHidden.dispatched[0].action, "dispatched");
  assert.equal(stillHidden.dispatched[0].attempt, 1);
  assert.equal(stillHidden.dispatched[0].dispatchWindow, 2);
  assert.equal(delayed.posts().length, 2);
  const afterWindow = await runAutomationScheduler({ now: at("2026-12-17T11:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: delayed.fetcher });
  assert.equal(afterWindow.status, "idle");
  assert.equal(delayed.posts().length, 2);
  const late = fixture({ runs: { "daily-production-sources.yml": [
    { id: 301, event: "workflow_dispatch", status: "completed", conclusion: "success", display_title: "DocenteTuc sime:2026-12-17T09:07Z", created_at: "2026-12-17T09:10:00.000Z" },
  ] } });
  const complete = await runAutomationScheduler({ now: at("2026-12-17T09:55:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: late.fetcher });
  assert.equal(complete.dispatched[0].action, "complete");
  assert.equal(late.posts().length, 0);
});

test("runs activos, bloqueados y concurrencia entre importadores; una aprobación manual pendiente no bloquea", async () => {
  const cycle = "sime:2026-12-17T09:07Z";
  // Los resultados de cada escenario se validan por acción, intento y runId.
  const fresh = fixture({ runs: { "daily-production-sources.yml": [
    { id: 401, event: "workflow_dispatch", status: "in_progress", display_title: "DocenteTuc sime:2026-12-17T09:07Z", created_at: "2026-12-17T09:10:00.000Z" },
  ] } });
  const waiting = await runAutomationScheduler({ now: at("2026-12-17T09:15:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: fresh.fetcher });
  assert.deepEqual(waiting.dispatched, [{ scheduleId: "sime", cycleId: cycle, action: "wait-active", attempt: 1, runId: 401, code: "AUTOMATION_RUN_ACTIVE" }]);
  assert.equal(fresh.posts().length, 0);
  const stale = fixture({ runs: { "daily-production-sources.yml": [
    { id: 402, event: "workflow_dispatch", status: "in_progress", display_title: "DocenteTuc sime:2026-12-17T09:07Z", created_at: "2026-12-17T09:10:00.000Z" },
  ] } });
  const retry = await runAutomationScheduler({ now: at("2026-12-17T09:40:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: stale.fetcher });
  assert.equal(retry.dispatched[0].action, "dispatched");
  assert.equal(retry.dispatched[0].attempt, 2);
  const blocked = fixture({ runs: { "daily-production-sources.yml": [
    { id: 403, event: "workflow_dispatch", status: "action_required", display_title: "DocenteTuc sime:2026-12-17T09:07Z", created_at: "2026-12-17T09:10:00.000Z" },
  ] } });
  const blockedResult = await runAutomationScheduler({ now: at("2026-12-17T09:25:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: blocked.fetcher });
  assert.deepEqual(blockedResult.dispatched, [{ scheduleId: "sime", cycleId: cycle, action: "blocked", attempt: 1, runId: 403, code: "AUTOMATION_RUN_BLOCKED" }]);
  assert.equal(blocked.posts().length, 0);
  const manualPending = fixture({ runs: { "daily-production-sources.yml": [
    { id: 404, event: "workflow_dispatch", status: "waiting", display_title: "DocenteTuc workflow_dispatch", created_at: "2026-12-17T09:10:00.000Z" },
  ] } });
  const notBlocked = await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: manualPending.fetcher });
  assert.equal(notBlocked.dispatched[0].action, "dispatched");
  assert.equal(manualPending.posts().length, 1);
  const otherCycle = fixture({ runs: { "daily-production-sources.yml": [
    { id: 405, event: "workflow_dispatch", status: "in_progress", display_title: "DocenteTuc sime:2026-12-16T09:07Z", created_at: "2026-12-17T09:08:00.000Z" },
  ] } });
  const busy = await runAutomationScheduler({ now: at("2026-12-17T09:10:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "sime" }, fetcher: otherCycle.fetcher });
  assert.equal(busy.dispatched[0].action, "skip-busy");
  assert.equal(otherCycle.posts().length, 0);
});

test("serializa el grupo diario compartido y permite que Noticias despache en su grupo separado", async () => {
  const f = fixture({ record: true, recordAt: "2026-12-17T11:10:00.000Z" });
  const first = await runAutomationScheduler({ now: at("2026-12-17T11:10:00.000Z"),
    environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "infd,cenet,juntas" }, fetcher: f.fetcher });
  assert.equal(first.status, "dispatched");
  assert.deepEqual(first.dispatched.map(item => [item.scheduleId, item.action]), [
    ["infd", "dispatched"], ["cenet", "skip-busy"], ["juntas", "skip-busy"],
  ]);
  assert.equal(f.posts().length, 1);
  assert.equal((f.posts()[0].body as { inputs: Record<string, string> }).inputs.source, "infd");
  const second = await runAutomationScheduler({ now: at("2026-12-17T11:25:00.000Z"),
    environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "infd,cenet,juntas" }, fetcher: f.fetcher });
  assert.equal(second.dispatched.find(item => item.scheduleId === "infd")?.action, "complete");
  assert.equal(second.dispatched.find(item => item.scheduleId === "cenet")?.action, "dispatched");
  assert.equal(second.dispatched.find(item => item.scheduleId === "juntas")?.action, "skip-busy");
  assert.equal(f.posts().length, 2);
  const newsFixture = fixture({ record: true, recordAt: "2026-12-17T11:50:00.000Z" });
  const news = await runAutomationScheduler({ now: at("2026-12-17T11:50:00.000Z"),
    environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "infd,cenet,juntas,news" }, fetcher: newsFixture.fetcher });
  assert.equal(news.dispatched.find(item => item.scheduleId === "news")?.action, "dispatched");
  assert.equal(news.dispatched.filter(item => ["infd", "cenet", "juntas"].includes(item.scheduleId)).every(item => item.action === "deferred"), true);
  assert.equal(newsFixture.posts().length, 1);
  assert.equal((newsFixture.posts()[0].body as { inputs: Record<string, string> }).inputs.target, "production");
});

test("Juntas no autoaprueba ACK y un fallo completado exige revisión manual", async () => {
  const schedule = AUTOMATION_SCHEDULES.find(item => item.id === "juntas");
  assert.equal(schedule?.failureRequiresReview, true);
  assert.equal(schedule?.inputs.acknowledge_failed_run, "");
  const failed = fixture({ runs: { "juntas-maintenance-production.yml": [
    { id: 501, event: "workflow_dispatch", status: "completed", conclusion: "failure", display_title: "DocenteTuc juntas:2026-12-17T11:07Z", created_at: "2026-12-17T11:10:00.000Z" },
  ] } });
  const result = await runAutomationScheduler({ now: at("2026-12-17T11:25:00.000Z"), environment: { ...ENV, [AUTOMATION_SOURCES_FLAG]: "juntas" }, fetcher: failed.fetcher });
  assert.equal(result.status, "blocked");
  assert.deepEqual(result.dispatched, [{ scheduleId: "juntas", cycleId: "juntas:2026-12-17T11:07Z", action: "manual-review", attempt: 1, runId: 501, code: "PREVIOUS_RUN_REQUIRES_REVIEW" }]);
  assert.equal(failed.posts().length, 0);
});

test("los workflows conservan protecciones, gates por fuente, supresión nativa y guard de ciclo", () => {
  const daily = readFileSync(new URL("../.github/workflows/daily-production-sources.yml", import.meta.url), "utf8");
  const juntas = readFileSync(new URL("../.github/workflows/juntas-maintenance-production.yml", import.meta.url), "utf8");
  const news = readFileSync(new URL("../.github/workflows/news-discovery.yml", import.meta.url), "utf8");
  for (const workflow of [daily, juntas, news]) {
    assert.match(workflow, /run-name: DocenteTuc \$\{\{ inputs\.cycle_id != '' && inputs\.cycle_attempt != '' && inputs\.cycle_attempt != '1' && format\('\{0\}#\{1\}', inputs\.cycle_id, inputs\.cycle_attempt\) \|\| inputs\.cycle_id \|\| github\.event_name \}\}/u);
    assert.match(workflow, /cycle_attempt:\s*\n\s+description: 'Número de intento acotado del ciclo automático \(uso interno\)'\s*\n\s+type: string\s*\n\s+default: '1'/u);
    assert.match(workflow, /cycle_guard/u);
    assert.match(workflow, /actions\/github-script@v7/u);
    assert.match(workflow, /r\.status==='completed'&&r\.conclusion==='success'/u);
    assert.match(workflow, /r\.display_title\.startsWith\(base\+'#'\)/u);
    assert.match(workflow, /core\.setOutput\('skip',prior\?'true':'false'\)/u);
    assert.match(workflow, /AUTOMATION_CLOUD_SCHEDULER_DRY_RUN != 'true'/u);
    assert.match(workflow, /inputs\.cycle_attempt == '1' \|\| inputs\.cycle_attempt == '2' \|\| inputs\.cycle_attempt == '3'/u);
  }
  assert.match(daily, /daily-production-source-writes-\$\{\{ github\.event_name == 'schedule' && 'schedule' \|\| inputs\.cycle_id != '' && 'automation' \|\| 'interactive' \}\}/u);
  assert.match(daily, /queue: max/u);
  assert.match(daily, /inputs\.source == 'sime' && inputs\.confirm_sime_recovery && github\.actor_id == '296786704' && vars\.SIME_PRODUCTION_RECOVERY_ENABLED == 'true'/u);
  assert.match(daily, /contains\(format\(',\{0\},', vars\.AUTOMATION_CLOUD_SCHEDULER_SOURCES\), ',sime,'\)/u);
  assert.match(daily, /!contains\(format\(',\{0\},', vars\.AUTOMATION_CLOUD_SCHEDULER_SOURCES\), ',sime,'\)/u);
  assert.match(daily, /DAILY_SCHEDULED_CYCLE: \$\{\{ inputs\.cycle_id \}\}/u);
  for (const source of ["infd", "cenet"]) assert.ok(daily.includes(`!contains(format(',{0},', vars.AUTOMATION_CLOUD_SCHEDULER_SOURCES), ',${source},')`), source);
  assert.match(daily, /Require completed synchronization evidence/u);
  assert.match(daily, /DAILY_SYNC_INCOMPLETE/u);
  assert.match(daily, /LEDGER_RUNTIME_TRANSITION_REQUIRED/u);
  assert.match(daily, /CeNET_SOURCE_UNAVAILABLE: ciclo coordinado sin sincronizacion verificable/u);
  assert.match(daily, /actions: read/u);
  for (const workflow of [daily, juntas, news]) {
    assert.ok(workflow.includes("vars.AUTOMATION_CLOUD_SCHEDULER_ENABLED != 'true' || vars.AUTOMATION_CLOUD_SCHEDULER_DRY_RUN == 'true' || !contains("), "suspension restores native schedule");
  }
  assert.match(juntas, /Require completed Juntas evidence/u);
  assert.match(juntas, /JUNTAS_SYNC_INCOMPLETE/u);
  assert.match(news, /Require completed News synchronization evidence/u);
  assert.match(news, /NEWS_SYNC_INCOMPLETE/u);
  assert.match(news, /LEDGER_RUNTIME_TRANSITION_REQUIRED/u);
  assert.match(juntas, /environment_name:'juntas-production'/u);
  assert.match(juntas, /SCHEDULE_REQUIRES_UNATTENDED_POLICY_APPROVAL/u);
  assert.match(juntas, /const unattended=context\.eventName==='schedule'\|\|\(context\.eventName==='workflow_dispatch'&&\(process\.env\.CYCLE_ID\|\|''\)!==''\)/u);
  assert.match(juntas, /PREVIOUS_RUN_REQUIRES_REVIEW/u);
  assert.match(juntas, /const prior=history\.workflow_runs\.find\(r=>r\.id!==context\.runId&&r\.status==='completed'\)/u);
  assert.match(juntas, /ACK_FAILED_RUN/u);
  assert.match(juntas, /needs\.preflight\.outputs\.skip != 'true'/u);
  assert.match(news, /daily-public-source-writes-\$\{\{ github\.event_name == 'schedule' && 'schedule' \|\| inputs\.cycle_id != '' && 'automation' \|\| 'interactive' \}\}/u);
  assert.match(news, /environment: \$\{\{ \(github\.event_name == 'schedule' \|\| inputs\.cycle_id != ''\) && 'news-production-daily' \|\| 'news-production' \}\}/u);
  assert.match(news, /inputs\.dry_run == false/u);
});

test("el handler del Worker ejecuta el coordinador solo en */5, aísla errores y permanece pausado en mantenimiento", async () => {
  const originalLog = console.log, originalError = console.error;
  const logs: string[] = [];
  console.log = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  console.error = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  try {
    let calls = 0;
    const handler = createScheduledHandler(async () => Response.json({ ok: true }), async (_controller: unknown, environment: { AUTOMATION_CLOUD_SCHEDULER_ENABLED?: string }) => {
      calls++;
      assert.equal(environment.AUTOMATION_CLOUD_SCHEDULER_ENABLED, "true");
      return { status: "complete", dispatched: [{ scheduleId: "sime", cycleId: "sime:2026-12-17T09:07Z", action: "complete", attempt: 1, runId: 77 }] };
    });
    assert.equal(await handler({ cron: "*/5 * * * *" }, { CRON_SECRET: "x", LEGACY_SYNC_PAUSED: "true", PUSH_DISPATCH_MODE: "worker", AUTOMATION_CLOUD_SCHEDULER_ENABLED: "true" }, { waitUntil() {} } as never), "push");
    assert.equal(calls, 1);
    assert.equal(logs.some(line => line.includes("automation_scheduler_completed") && line.includes('"runId":77')), true);
    assert.equal(await handler({ cron: "1 * * * *" }, { CRON_SECRET: "x", LEGACY_SYNC_PAUSED: "true" }, {} as never), "retention");
    assert.equal(calls, 1);
    assert.equal(await handler({ cron: "*/5 * * * *" }, { CRON_SECRET: "x", DOCENTETUC_MAINTENANCE_MODE: "true" }, {} as never), "maintenance-paused");
    assert.equal(calls, 1);
    const failing = createScheduledHandler(async () => Response.json({ ok: true }), async () => { throw Error("GITHUB_HTTP_503"); });
    assert.equal(await failing({ cron: "*/5 * * * *" }, { CRON_SECRET: "x", LEGACY_SYNC_PAUSED: "true", PUSH_DISPATCH_MODE: "worker" }, {} as never), "push");
    assert.equal(logs.some(line => line.includes("GITHUB_HTTP_503")), true);
    const baseFailure = createScheduledHandler(async () => new Response(null, { status: 503 }), async () => { calls++; return { status: "idle", dispatched: [] }; });
    await assert.rejects(baseFailure({ cron: "*/5 * * * *" }, { CRON_SECRET: "x", LEGACY_SYNC_PAUSED: "true", PUSH_DISPATCH_MODE: "worker" }, {} as never), /SCHEDULED_PUSH_503/);
    assert.equal(calls, 2);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});
