// Local, opt-in coordinator that reuses the existing 5-minute Cloudflare Cron
// Trigger to dispatch GitHub Actions at their nominal UTC slots. It never
// changes workflow permissions, environments, crons, or manual recovery paths.
export const AUTOMATION_SCHEDULER_FLAG = "AUTOMATION_CLOUD_SCHEDULER_ENABLED";
export const AUTOMATION_REPOSITORY = Object.freeze({
  owner: "possee41",
  name: "docentetuc",
  defaultBranch: "fix/navigation-community-1.1",
});
export const AUTOMATION_SCHEDULES = Object.freeze([
  Object.freeze({
    id: "sime", workflow: "daily-production-sources.yml", slotsUtc: ["09:07"],
    inputs: Object.freeze({ source: "sime", confirm_sime_recovery: "false" }),
    concurrencyGroup: "daily-production-source-writes",
  }),
  Object.freeze({
    id: "infd", workflow: "daily-production-sources.yml", slotsUtc: ["10:07"],
    inputs: Object.freeze({ source: "infd", confirm_sime_recovery: "false" }),
    concurrencyGroup: "daily-production-source-writes",
  }),
  Object.freeze({
    id: "cenet", workflow: "daily-production-sources.yml", slotsUtc: ["10:37"],
    inputs: Object.freeze({ source: "cenet", confirm_sime_recovery: "false" }),
    concurrencyGroup: "daily-production-source-writes",
  }),
  Object.freeze({
    id: "juntas", workflow: "juntas-maintenance-production.yml", slotsUtc: ["11:07"],
    inputs: Object.freeze({ acknowledge_failed_run: "" }),
    concurrencyGroup: "daily-production-source-writes",
  }),
  Object.freeze({
    id: "news", workflow: "news-discovery.yml", slotsUtc: ["11:47", "23:47"],
    inputs: Object.freeze({ target: "production", dry_run: "false" }),
    concurrencyGroup: "daily-public-source-writes",
  }),
]);
export const DEFAULT_RECOVERY_MINUTES = 120;
export const MAX_RECOVERY_MINUTES = 240;
export const RUN_TITLE_PREFIX = "DocenteTuc ";
const SCHEDULE_BY_ID = new Map(AUTOMATION_SCHEDULES.map((item) => [item.id, item]));
const ACTIVE_RUN_STATUSES = new Set(["queued", "in_progress", "waiting", "requested", "pending", "action_required"]);
const CYCLE_TIMEZONE = "America/Argentina/Tucuman";

function scheduleOf(scheduleId) {
  const schedule = typeof scheduleId === "string" ? SCHEDULE_BY_ID.get(scheduleId) : null;
  if (!schedule) throw Error("AUTOMATION_SCHEDULE_INVALID");
  return schedule;
}
function dateOrThrow(value) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw Error("AUTOMATION_SCHEDULER_TIME_INVALID");
  return new Date(value.getTime());
}
function safeErrorCode(error) {
  const code = typeof error?.message === "string" ? error.message : "";
  return /^[A-Z0-9_]{2,60}$/.test(code) ? code : "AUTOMATION_SCHEDULER_FAILED";
}
function validToken(token) {
  return typeof token === "string" && token.length >= 20 && token.length <= 600 && /^[A-Za-z0-9_.-]+$/.test(token);
}
function slotsInRange(schedule, startMs, endMs) {
  const slots = [];
  const first = new Date(startMs);
  const cursor = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate()));
  const last = new Date(endMs);
  const limit = Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate() + 1);
  for (; cursor.getTime() <= limit; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    for (const slot of schedule.slotsUtc) {
      const [hour, minute] = slot.split(":").map(Number);
      const at = new Date(cursor); at.setUTCHours(hour, minute, 0, 0);
      if (at.getTime() >= startMs && at.getTime() <= endMs) slots.push(at);
    }
  }
  return slots.sort((a, b) => a.getTime() - b.getTime());
}

export function cycleIdForSlot(scheduleId, slotDate) {
  const schedule = scheduleOf(scheduleId);
  const slot = dateOrThrow(slotDate);
  if (slot.getUTCSeconds() !== 0 || slot.getUTCMilliseconds() !== 0) throw Error("AUTOMATION_SLOT_INVALID");
  const time = `${String(slot.getUTCHours()).padStart(2, "0")}:${String(slot.getUTCMinutes()).padStart(2, "0")}`;
  if (!schedule.slotsUtc.includes(time)) throw Error("AUTOMATION_SLOT_INVALID");
  return `${schedule.id}:${slot.toISOString().slice(0, 16)}Z`;
}
export function runNameForCycle(cycleId) {
  return `${RUN_TITLE_PREFIX}${cycleId}`;
}
export function parseCycleId(value, scheduleId) {
  if (typeof value !== "string" || value.length > 80) return null;
  const schedule = scheduleOf(scheduleId);
  const match = value.match(/^([a-z]+):(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})Z$/);
  if (!match || match[1] !== schedule.id) return null;
  const [, id, year, month, day, hour, minute] = match;
  const slot = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)));
  if (!Number.isFinite(slot.getTime()) || slot.toISOString().slice(0, 16) !== `${year}-${month}-${day}T${hour}:${minute}`) return null;
  if (!schedule.slotsUtc.includes(`${hour}:${minute}`)) return null;
  return { scheduleId: id, slotAt: slot.toISOString(), cycleId: value };
}
export function cycleArtDate(cycleId) {
  const match = typeof cycleId === "string" ? cycleId.match(/^([a-z]+):(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})Z$/) : null;
  if (!match || !SCHEDULE_BY_ID.has(match[1]) || !parseCycleId(cycleId, match[1])) throw Error("AUTOMATION_CYCLE_INVALID");
  const instant = new Date(`${match[2]}:00Z`);
  return new Intl.DateTimeFormat("en-CA", { timeZone: CYCLE_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
}
export function nominalCycleForSchedule(scheduleId, now, maxAgeHours = 36) {
  const schedule = scheduleOf(scheduleId);
  const current = dateOrThrow(now);
  if (!Number.isFinite(maxAgeHours) || maxAgeHours < 1 || maxAgeHours > 48) throw Error("AUTOMATION_RECOVERY_INVALID");
  const slots = slotsInRange(schedule, current.getTime() - maxAgeHours * 3_600_000, current.getTime());
  const slot = slots.at(-1);
  if (!slot || current.getTime() - slot.getTime() > maxAgeHours * 3_600_000) throw Error("AUTOMATION_SLOT_NOT_FOUND");
  return { cycleId: cycleIdForSlot(schedule.id, slot), slotAt: slot.toISOString(), artDate: cycleArtDate(cycleIdForSlot(schedule.id, slot)) };
}
export function dueSchedules(now, recoveryMinutes = DEFAULT_RECOVERY_MINUTES) {
  const current = dateOrThrow(now);
  if (!Number.isFinite(recoveryMinutes) || recoveryMinutes < 5 || recoveryMinutes > MAX_RECOVERY_MINUTES) throw Error("AUTOMATION_RECOVERY_INVALID");
  const start = current.getTime() - recoveryMinutes * 60_000;
  const due = [];
  for (const schedule of AUTOMATION_SCHEDULES) {
    const slots = slotsInRange(schedule, start, current.getTime());
    const slot = slots.at(-1);
    if (!slot) continue;
    const cycleId = cycleIdForSlot(schedule.id, slot);
    due.push({ scheduleId: schedule.id, workflow: schedule.workflow, inputs: { ...schedule.inputs }, concurrencyGroup: schedule.concurrencyGroup,
      cycleId, slotAt: slot.toISOString(), ageMinutes: Math.round((current.getTime() - slot.getTime()) / 60_000) });
  }
  return due;
}

async function githubRequest(fetcher, token, route, init = {}) {
  const response = await fetcher(`https://api.github.com/repos/${AUTOMATION_REPOSITORY.owner}/${AUTOMATION_REPOSITORY.name}${route}`, {
    method: init.method || "GET", redirect: "manual",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "DocenteTuc-automation-scheduler",
      ...(init.body ? { "Content-Type": "application/json" } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) { const error = Error(`GITHUB_HTTP_${response.status}`); error.status = response.status; throw error; }
  return response;
}
function publicResult(result) {
  return { scheduleId: result.scheduleId, cycleId: result.cycleId, action: result.action,
    ...(result.code ? { code: result.code } : {}) };
}

export async function runAutomationScheduler({ now = new Date(), environment = {}, fetcher = fetch, recoveryMinutes = DEFAULT_RECOVERY_MINUTES, dryRun = false } = {}) {
  const when = dateOrThrow(now);
  if (environment?.DOCENTETUC_MAINTENANCE_MODE === "true") return { status: "maintenance-paused", dispatched: [] };
  if (environment?.[AUTOMATION_SCHEDULER_FLAG] !== "true") return { status: "disabled", dispatched: [] };
  if (typeof environment?.CRON_SECRET !== "string" || !environment.CRON_SECRET) return { status: "credential-missing", dispatched: [] };
  const token = typeof environment?.GITHUB_AUTOMATION_TOKEN === "string" ? environment.GITHUB_AUTOMATION_TOKEN.trim() : "";
  if (!validToken(token)) return { status: "credential-missing", dispatched: [] };
  const due = dueSchedules(when, recoveryMinutes);
  if (!due.length) return { status: "idle", dispatched: [] };
  if (typeof fetcher !== "function") return { status: "failed", code: "AUTOMATION_FETCH_INVALID", dispatched: [] };
  const results = [];
  try {
    const repoResponse = await githubRequest(fetcher, token, "");
    const repo = await repoResponse.json();
    if (!repo || repo.default_branch !== AUTOMATION_REPOSITORY.defaultBranch) throw Error("AUTOMATION_DEFAULT_BRANCH_MISMATCH");
    const neededWorkflows = new Set();
    for (const item of due) for (const schedule of AUTOMATION_SCHEDULES)
      if (schedule.concurrencyGroup === item.concurrencyGroup) neededWorkflows.add(schedule.workflow);
    const runsByWorkflow = new Map();
    for (const workflow of [...neededWorkflows].sort()) {
      const response = await githubRequest(fetcher, token, `/actions/workflows/${encodeURIComponent(workflow)}/runs?per_page=30`);
      const data = await response.json();
      if (!data || !Array.isArray(data.workflow_runs)) throw Error("GITHUB_RESPONSE_INVALID");
      runsByWorkflow.set(workflow, data.workflow_runs);
    }
    const virtualBusy = new Set();
    for (const cycle of due) {
      const runs = runsByWorkflow.get(cycle.workflow) || [];
      const existing = runs.find((run) => run.event === "workflow_dispatch" && run.display_title === runNameForCycle(cycle.cycleId));
      if (existing) { results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "skip-existing" }); continue; }
      const groupWorkflows = [...new Set(AUTOMATION_SCHEDULES.filter((schedule) => schedule.concurrencyGroup === cycle.concurrencyGroup).map((schedule) => schedule.workflow))];
      const busy = groupWorkflows.some((workflow) => virtualBusy.has(workflow) ||
        (runsByWorkflow.get(workflow) || []).some((run) => ACTIVE_RUN_STATUSES.has(String(run.status || "").toLowerCase())));
      if (busy) { results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "skip-busy" }); continue; }
      if (dryRun) { results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "would-dispatch" }); continue; }
      try {
        const response = await githubRequest(fetcher, token, `/actions/workflows/${encodeURIComponent(cycle.workflow)}/dispatches`, {
          method: "POST", body: { ref: repo.default_branch, inputs: { ...cycle.inputs, cycle_id: cycle.cycleId } },
        });
        await response.body?.cancel?.();
        virtualBusy.add(cycle.workflow);
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "dispatched" });
      } catch (error) {
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "failed", code: safeErrorCode(error) });
      }
    }
  } catch (error) {
    return { status: "failed", code: safeErrorCode(error), dispatched: results.map(publicResult) };
  }
  const failed = results.some((item) => item.action === "failed");
  return { status: failed ? "partial" : results.some((item) => item.action === "dispatched" || item.action === "would-dispatch") ? "dispatched" : "idle",
    dispatched: results.map(publicResult) };
}
