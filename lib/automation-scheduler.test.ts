import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  AUTOMATION_REPOSITORY, AUTOMATION_SCHEDULER_FLAG, AUTOMATION_SCHEDULES, cycleArtDate, cycleIdForSlot,
  dueSchedules, nominalCycleForSchedule, parseCycleId, runAutomationScheduler, runNameForCycle,
} from "../scripts/automation-scheduler.mjs";
import { createScheduledHandler } from "../scripts/scheduled-task.mjs";

const TOKEN = "test_token_1234567890abcdef";
const ENV = { [AUTOMATION_SCHEDULER_FLAG]: "true", CRON_SECRET: "synthetic-cron-secret", GITHUB_AUTOMATION_TOKEN: TOKEN };

type FixtureOptions = { defaultBranch?: string; runs?: Record<string, Record<string, unknown>[]>; record?: boolean; dispatchStatus?: number; failDispatches?: number };
function fixture({ defaultBranch = AUTOMATION_REPOSITORY.defaultBranch, runs = {}, record = false, dispatchStatus = 204, failDispatches = 0 }: FixtureOptions = {}) {
  const calls: { method: string; url: string; auth: string | null; body: unknown }[] = [];
  const state: Record<string, Record<string, unknown>[]> = Object.fromEntries(Object.entries(runs).map(([key, value]) => [key, [...value]]));
  let failures = failDispatches;
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), method = init?.method || "GET", headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url, auth: headers.get("authorization"), body });
    if (url === `https://api.github.com/repos/${AUTOMATION_REPOSITORY.owner}/${AUTOMATION_REPOSITORY.name}`) return Response.json({ default_branch: defaultBranch });
    const runsMatch = url.match(/\/actions\/workflows\/([^/]+)\/runs\?per_page=30$/);
    if (runsMatch) return Response.json({ workflow_runs: state[decodeURIComponent(runsMatch[1])] || [] });
    const dispatchMatch = url.match(/\/actions\/workflows\/([^/]+)\/dispatches$/);
    if (dispatchMatch) {
      if (failures > 0) { failures--; return Response.json({ message: `secret ${TOKEN}` }, { status: dispatchStatus }); }
      if (record) (state[decodeURIComponent(dispatchMatch[1])] ||= []).push({ event: "workflow_dispatch", status: "completed", display_title: runNameForCycle(body.inputs.cycle_id) });
      return new Response(null, { status: 204 });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  return { calls, fetcher, state, posts: () => calls.filter(call => call.method === "POST") };
}

test("horarios nominales, ciclos UTC y guardas ART quedan identificados sin ambigüedad", () => {
  assert.deepEqual(AUTOMATION_SCHEDULES.map(item => [item.id, item.workflow, [...item.slotsUtc]]), [
    ["sime", "daily-production-sources.yml", ["09:07"]],
    ["infd", "daily-production-sources.yml", ["10:07"]],
    ["cenet", "daily-production-sources.yml", ["10:37"]],
    ["juntas", "juntas-maintenance-production.yml", ["11:07"]],
    ["news", "news-discovery.yml", ["11:47", "23:47"]],
  ]);
  const slot = new Date("2026-12-17T09:07:00.000Z");
  const cycle = cycleIdForSlot("sime", slot);
  assert.equal(cycle, "sime:2026-12-17T09:07Z");
  assert.equal(runNameForCycle(cycle), "DocenteTuc sime:2026-12-17T09:07Z");
  assert.deepEqual(parseCycleId(cycle, "sime"), { scheduleId: "sime", slotAt: slot.toISOString(), cycleId: cycle });
  assert.equal(parseCycleId(cycle, "news"), null);
  assert.equal(parseCycleId("sime:2026-12-17T09:08Z", "sime"), null);
  assert.equal(cycleArtDate(cycle), "2026-12-17");
  const recovered = nominalCycleForSchedule("sime", new Date("2026-12-17T15:30:00.000Z"));
  assert.equal(recovered.cycleId, "sime:2026-12-17T09:07Z");
  assert.equal(recovered.artDate, "2026-12-17");
  assert.throws(() => cycleIdForSlot("sime", new Date("2026-12-17T09:08:00.000Z")), /AUTOMATION_SLOT_INVALID/);
});

test("la ventana de recuperación despacha una vez por ciclo y no adelanta horarios futuros", () => {
  assert.deepEqual(dueSchedules(new Date("2026-12-17T09:04:00.000Z")), []);
  const due = dueSchedules(new Date("2026-12-17T09:10:00.000Z"));
  assert.deepEqual(due.map(item => [item.scheduleId, item.cycleId, item.ageMinutes]), [["sime", "sime:2026-12-17T09:07Z", 3]]);
  assert.equal(dueSchedules(new Date("2026-12-17T11:08:00.000Z")).some(item => item.scheduleId === "sime"), false);
  assert.throws(() => dueSchedules(new Date(), 1), /AUTOMATION_RECOVERY_INVALID/);
});

test("el coordinador está desactivado por defecto y respeta mantenimiento sin tocar GitHub", async () => {
  const f = fixture();
  assert.equal((await runAutomationScheduler({ now: new Date("2026-12-17T09:10:00.000Z"), environment: {}, fetcher: f.fetcher })).status, "disabled");
  assert.equal((await runAutomationScheduler({ now: new Date("2026-12-17T09:10:00.000Z"), environment: { ...ENV, DOCENTETUC_MAINTENANCE_MODE: "true" }, fetcher: f.fetcher })).status, "maintenance-paused");
  assert.equal((await runAutomationScheduler({ now: new Date("2026-12-17T09:10:00.000Z"), environment: { [AUTOMATION_SCHEDULER_FLAG]: "true", CRON_SECRET: "x" }, fetcher: f.fetcher })).status, "credential-missing");
  assert.equal(f.calls.length, 0);
});

test("despacha el ciclo SIME con SHA/inputs fijos, rama por defecto y sin exponer el token", async () => {
  const f = fixture();
  const result = await runAutomationScheduler({ now: new Date("2026-12-17T09:10:00.000Z"), environment: ENV, fetcher: f.fetcher });
  assert.equal(result.status, "dispatched");
  assert.deepEqual(result.dispatched, [{ scheduleId: "sime", cycleId: "sime:2026-12-17T09:07Z", action: "dispatched" }]);
  assert.equal(JSON.stringify(result).includes(TOKEN), false);
  assert.equal(f.calls.every(call => !call.url.includes(TOKEN)), true);
  assert.equal(f.calls.every(call => call.auth === `Bearer ${TOKEN}`), true);
  assert.equal(f.calls.some(call => call.method === "POST"), true);
  const post = f.posts()[0];
  assert.equal(post.url.endsWith("/actions/workflows/daily-production-sources.yml/dispatches"), true);
  assert.deepEqual(post.body, { ref: AUTOMATION_REPOSITORY.defaultBranch,
    inputs: { source: "sime", confirm_sime_recovery: "false", cycle_id: "sime:2026-12-17T09:07Z" } });
  assert.equal(f.calls.some(call => call.url.includes("news-discovery.yml") || call.url.includes("juntas-maintenance-production.yml")), true);
});

test("no redispara un ciclo existente ni uno bloqueado por ejecución activa del mismo grupo", async () => {
  const existing = fixture({ runs: { "daily-production-sources.yml": [
    { event: "workflow_dispatch", status: "completed", display_title: "DocenteTuc sime:2026-12-17T09:07Z" },
  ] } });
  const repeated = await runAutomationScheduler({ now: new Date("2026-12-17T09:15:00.000Z"), environment: ENV, fetcher: existing.fetcher });
  assert.equal(repeated.status, "idle");
  assert.deepEqual(repeated.dispatched, [{ scheduleId: "sime", cycleId: "sime:2026-12-17T09:07Z", action: "skip-existing" }]);
  assert.equal(existing.posts().length, 0);
  const busy = fixture({ runs: { "juntas-maintenance-production.yml": [
    { event: "schedule", status: "queued", display_title: "DocenteTuc schedule", id: 77 },
  ] } });
  const skipped = await runAutomationScheduler({ now: new Date("2026-12-17T09:10:00.000Z"), environment: ENV, fetcher: busy.fetcher });
  assert.deepEqual(skipped.dispatched, [{ scheduleId: "sime", cycleId: "sime:2026-12-17T09:07Z", action: "skip-busy" }]);
  assert.equal(busy.posts().length, 0);
});

test("un fallo transitorio se reintenta en el siguiente tick sin duplicar y falla cerrado si cambia la rama", async () => {
  const first = fixture({ dispatchStatus: 503, failDispatches: 1 });
  const failed = await runAutomationScheduler({ now: new Date("2026-12-17T09:10:00.000Z"), environment: ENV, fetcher: first.fetcher });
  assert.equal(failed.status, "partial");
  assert.deepEqual(failed.dispatched, [{ scheduleId: "sime", cycleId: "sime:2026-12-17T09:07Z", action: "failed", code: "GITHUB_HTTP_503" }]);
  assert.equal(JSON.stringify(failed).includes(TOKEN), false);
  const second = fixture({ record: true });
  const recovered = await runAutomationScheduler({ now: new Date("2026-12-17T09:15:00.000Z"), environment: ENV, fetcher: second.fetcher });
  assert.equal(recovered.dispatched[0].action, "dispatched");
  const third = await runAutomationScheduler({ now: new Date("2026-12-17T09:20:00.000Z"), environment: ENV, fetcher: second.fetcher });
  assert.equal(third.dispatched[0].action, "skip-existing");
  assert.equal(second.posts().length, 1);
  const wrongBranch = fixture({ defaultBranch: "main" });
  const rejected = await runAutomationScheduler({ now: new Date("2026-12-17T09:10:00.000Z"), environment: ENV, fetcher: wrongBranch.fetcher });
  assert.deepEqual(rejected, { status: "failed", code: "AUTOMATION_DEFAULT_BRANCH_MISMATCH", dispatched: [] });
  assert.equal(wrongBranch.posts().length, 0);
});

test("la recuperación de varios ciclos vencidos serializa el grupo y recupera los omitidos en ticks siguientes", async () => {
  const f = fixture({ record: true });
  const first = await runAutomationScheduler({ now: new Date("2026-12-17T11:10:00.000Z"), environment: ENV, fetcher: f.fetcher });
  assert.deepEqual(first.dispatched.map(item => [item.scheduleId, item.action]), [["infd", "dispatched"], ["cenet", "skip-busy"], ["juntas", "skip-busy"]]);
  assert.equal(f.posts().length, 1);
  const second = await runAutomationScheduler({ now: new Date("2026-12-17T11:15:00.000Z"), environment: ENV, fetcher: f.fetcher });
  assert.deepEqual(second.dispatched.map(item => [item.scheduleId, item.action]), [["infd", "skip-existing"], ["cenet", "dispatched"], ["juntas", "skip-busy"]]);
  assert.equal(f.posts().length, 2);
});

test("los workflows conservan protecciones manuales, agregan ciclo automático con gate explícito y separan concurrencia", () => {
  const daily = readFileSync(new URL("../.github/workflows/daily-production-sources.yml", import.meta.url), "utf8");
  const juntas = readFileSync(new URL("../.github/workflows/juntas-maintenance-production.yml", import.meta.url), "utf8");
  const news = readFileSync(new URL("../.github/workflows/news-discovery.yml", import.meta.url), "utf8");
  for (const workflow of [daily, juntas, news]) {
    assert.match(workflow, /run-name: DocenteTuc \$\{\{ inputs\.cycle_id \|\| github\.event_name \}\}/u);
    assert.match(workflow, /cycle_id:\s*\n\s+description: 'Identificador del ciclo automático/u);
  }
  // SIME conserva la recuperación manual (owner + recovery flag + confirmación) y
  // el ciclo automático exige el gate nuevo, owner y el flag diario.
  assert.match(daily, /inputs\.source == 'sime' && inputs\.confirm_sime_recovery && github\.actor_id == '296786704' && vars\.SIME_PRODUCTION_RECOVERY_ENABLED == 'true'/u);
  assert.match(daily, /inputs\.source == 'sime' && inputs\.cycle_id != '' && github\.actor_id == '296786704' && vars\.AUTOMATION_CLOUD_SCHEDULER_ENABLED == 'true' && vars\.DAILY_PRODUCTION_SIME_ENABLED == 'true'/u);
  assert.match(daily, /DAILY_SCHEDULED_CYCLE: \$\{\{ inputs\.cycle_id \}\}/u);
  assert.match(daily, /group: daily-production-source-writes-\$\{\{ github\.event_name == 'schedule' && 'schedule' \|\| inputs\.cycle_id != '' && 'automation' \|\| 'interactive' \}\}/u);
  for (const cron of ["7 9 * * *", "7 10 * * *", "37 10 * * *"]) assert.match(daily, new RegExp(`- cron: '${cron.replace(/[*]/g, "\\*")}'`));
  // Juntas conserva entorno, protección de rama y revisión de corrida previa.
  assert.match(juntas, /environment_name:'juntas-production'/u);
  assert.match(juntas, /SCHEDULE_REQUIRES_UNATTENDED_POLICY_APPROVAL/u);
  assert.match(juntas, /PREVIOUS_RUN_REQUIRES_REVIEW/u);
  assert.match(juntas, /inputs\.cycle_id == '' \|\| github\.actor_id == '296786704' && vars\.AUTOMATION_CLOUD_SCHEDULER_ENABLED == 'true' && vars\.JUNTAS_DAILY_ENABLED == 'true'/u);
  // Noticias conserva el entorno manual revisado y usa el entorno diario sin revisores
  // solo para schedule o ciclo automático; el grupo de concurrencia separa manual.
  assert.match(news, /inputs\.cycle_id == '' \|\| \(github\.actor_id == '296786704' && vars\.AUTOMATION_CLOUD_SCHEDULER_ENABLED == 'true' && inputs\.dry_run == false\)/u);
  assert.match(news, /environment: \$\{\{ \(github\.event_name == 'schedule' \|\| inputs\.cycle_id != ''\) && 'news-production-daily' \|\| 'news-production' \}\}/u);
  assert.match(news, /group: daily-public-source-writes-\$\{\{ github\.event_name == 'schedule' && 'schedule' \|\| inputs\.cycle_id != '' && 'automation' \|\| 'interactive' \}\}/u);
  assert.match(news, /queue: max/u);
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
      return { status: "idle", dispatched: [] };
    });
    assert.equal(await handler({ cron: "*/5 * * * *" }, { CRON_SECRET: "x", LEGACY_SYNC_PAUSED: "true", PUSH_DISPATCH_MODE: "worker", AUTOMATION_CLOUD_SCHEDULER_ENABLED: "true" }, { waitUntil() {} } as never), "push");
    assert.equal(calls, 1);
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
