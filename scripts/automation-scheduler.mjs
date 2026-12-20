// Local, opt-in coordinator that reuses the existing 5-minute Cloudflare Cron
// Trigger to dispatch GitHub Actions at their nominal UTC slots. It never
// changes workflow permissions, environments, crons, or manual recovery paths.
export const AUTOMATION_SCHEDULER_FLAG = "AUTOMATION_CLOUD_SCHEDULER_ENABLED";
export const AUTOMATION_SOURCES_FLAG = "AUTOMATION_CLOUD_SCHEDULER_SOURCES";
export const AUTOMATION_DRY_RUN_FLAG = "AUTOMATION_CLOUD_SCHEDULER_DRY_RUN";
export const AUTOMATION_REPOSITORY = Object.freeze({
  owner: "possee41",
  name: "docentetuc",
  defaultBranch: "fix/navigation-community-1.1",
});
export const AUTOMATION_SCHEDULES = Object.freeze([
  Object.freeze({
    id: "sime", workflow: "daily-production-sources.yml", slotsUtc: ["09:07"],
    inputs: Object.freeze({ source: "sime", confirm_sime_recovery: "false" }),
    concurrencyGroup: "daily-production-source-writes", requiredJob: "sync",
    requiredSteps: Object.freeze(["Synchronize one bounded source and close its temporary lease", "Require completed synchronization evidence"]),
  }),
  Object.freeze({
    id: "infd", workflow: "daily-production-sources.yml", slotsUtc: ["10:07"],
    inputs: Object.freeze({ source: "infd", confirm_sime_recovery: "false" }),
    concurrencyGroup: "daily-production-source-writes", requiredJob: "sync",
    requiredSteps: Object.freeze(["Synchronize one bounded source and close its temporary lease", "Require completed synchronization evidence"]),
  }),
  Object.freeze({
    id: "cenet", workflow: "daily-production-sources.yml", slotsUtc: ["10:37"],
    inputs: Object.freeze({ source: "cenet", confirm_sime_recovery: "false" }),
    concurrencyGroup: "daily-production-source-writes", requiredJob: "sync",
    requiredSteps: Object.freeze(["Synchronize one bounded source and close its temporary lease", "Require completed synchronization evidence"]),
  }),
  Object.freeze({
    id: "juntas", workflow: "juntas-maintenance-production.yml", slotsUtc: ["11:07"],
    inputs: Object.freeze({ acknowledge_failed_run: "" }),
    concurrencyGroup: "daily-production-source-writes", requiredJob: "maintain", failureRequiresReview: true,
    requiredSteps: Object.freeze(["One bounded collection with ACK and mandatory close", "Require completed Juntas evidence", "Independent idempotent closure, including failures"]),
  }),
  Object.freeze({
    id: "news", workflow: "news-discovery.yml", slotsUtc: ["11:47", "23:47"],
    inputs: Object.freeze({ target: "production", dry_run: "false" }),
    concurrencyGroup: "daily-public-source-writes", requiredJob: "production",
    requiredSteps: Object.freeze(["Collect feeds in Node and persist at most five candidates", "Require completed News synchronization evidence"]),
  }),
]);
export const DEFAULT_RECOVERY_MINUTES = 120;
export const MAX_RECOVERY_MINUTES = 240;
export const MAX_CYCLE_ATTEMPTS = 3;
export const ACTIVE_RUN_TIMEOUT_MINUTES = 20;
export const DISPATCH_REQUEST_INTERVAL_MINUTES = 15;
export const DISPATCH_WINDOW_MINUTES = 5;
export const MAX_DISPATCH_REQUESTS_PER_CYCLE = 8;
export const RUN_TITLE_PREFIX = "DocenteTuc ";
const SCHEDULE_BY_ID = new Map(AUTOMATION_SCHEDULES.map((item) => [item.id, item]));
const ACTIVE_RUN_STATUSES = new Set(["queued", "in_progress", "waiting", "requested", "pending", "action_required"]);
const BLOCKED_RUN_STATUSES = new Set(["action_required", "waiting"]);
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
export function runNameForCycle(cycleId, attempt = 1) {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > MAX_CYCLE_ATTEMPTS) throw Error("AUTOMATION_ATTEMPT_INVALID");
  return `${RUN_TITLE_PREFIX}${cycleId}${attempt === 1 ? "" : `#${attempt}`}`;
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
/**
 * Independently bounds HTTP dispatch requests per cycle. A cycle has at most
 * MAX_DISPATCH_REQUESTS_PER_CYCLE windows; each 5-minute window contains one
 * 5-minute Cloudflare tick and allows at most one POST. Execution attempt
 * numbers (cycle_attempt 1..3) only increment for visible runs and are kept
 * separate from this transport-level budget.
 */
export function dispatchRequestWindow(slotAt, now) {
  const slot = slotAt instanceof Date ? dateOrThrow(slotAt) : new Date(slotAt);
  if (!Number.isFinite(slot.getTime())) throw Error("AUTOMATION_SCHEDULER_TIME_INVALID");
  const current = dateOrThrow(now);
  const elapsed = current.getTime() - slot.getTime();
  if (elapsed < 0) return { eligible: false, window: 0, exhausted: false, offsetMs: 0 };
  const intervalMs = DISPATCH_REQUEST_INTERVAL_MINUTES * 60_000;
  const index = Math.floor(elapsed / intervalMs);
  const offset = elapsed - index * intervalMs;
  if (index >= MAX_DISPATCH_REQUESTS_PER_CYCLE) return { eligible: false, window: index + 1, exhausted: true, offsetMs: offset };
  return { eligible: offset < DISPATCH_WINDOW_MINUTES * 60_000, window: index + 1, exhausted: false, offsetMs: offset };
}
/** @param {Date} now @param {number} [recoveryMinutes] @param {Set<string>|null} [allowedScheduleIds] */
export function dueSchedules(now, recoveryMinutes = DEFAULT_RECOVERY_MINUTES, allowedScheduleIds = null) {
  const current = dateOrThrow(now);
  if (!Number.isFinite(recoveryMinutes) || recoveryMinutes < 5 || recoveryMinutes > MAX_RECOVERY_MINUTES) throw Error("AUTOMATION_RECOVERY_INVALID");
  const start = current.getTime() - recoveryMinutes * 60_000;
  const due = [];
  for (const schedule of AUTOMATION_SCHEDULES) {
    if (allowedScheduleIds && !allowedScheduleIds.has(schedule.id)) continue;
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
  let response;
  try {
    response = await fetcher(`https://api.github.com/repos/${AUTOMATION_REPOSITORY.owner}/${AUTOMATION_REPOSITORY.name}${route}`, {
      method: init.method || "GET", redirect: "manual",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "DocenteTuc-automation-scheduler",
        ...(init.body ? { "Content-Type": "application/json" } : {}) },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const wrapped = Error(/^(TimeoutError|AbortError)$/.test(error?.name || "") ? "GITHUB_TIMEOUT" : "GITHUB_NETWORK_ERROR");
    wrapped.ambiguous = true;
    throw wrapped;
  }
  if (!response.ok) { const error = Error(`GITHUB_HTTP_${response.status}`); error.status = response.status; throw error; }
  return response;
}
function publicResult(result) {
  return { scheduleId: result.scheduleId, cycleId: result.cycleId, action: result.action,
    ...(Number.isInteger(result.attempt) ? { attempt: result.attempt } : {}),
    ...(Number.isInteger(result.dispatchWindow) ? { dispatchWindow: result.dispatchWindow } : {}),
    ...(Number.isInteger(result.runId) ? { runId: result.runId } : {}),
    ...(result.code ? { code: result.code } : {}) };
}
function parseAllowlist(environment) {
  const raw = environment?.[AUTOMATION_SOURCES_FLAG];
  if (raw === undefined || raw === "") return { empty: true, ids: new Set() };
  if (typeof raw !== "string") return { invalid: true, ids: new Set() };
  const tokens = raw.split(",");
  // Cloudflare y GitHub comparan la lista literal en minúsculas y sin espacios.
  // Cualquier variante no canónica falla cerrado en lugar de despachar a un gate que la omitiría.
  if (!tokens.length || new Set(tokens).size !== tokens.length ||
      tokens.some((item) => item !== item.trim() || item !== item.toLowerCase() || !SCHEDULE_BY_ID.has(item)))
    return { invalid: true, ids: new Set() };
  return { empty: false, ids: new Set(tokens) };
}
function attemptsForCycle(cycleId, runs) {
  const base = runNameForCycle(cycleId, 1);
  const found = [];
  for (const run of runs) {
    if (run.event !== "workflow_dispatch") continue;
    const title = typeof run.display_title === "string" ? run.display_title : "";
    let attempt = 0;
    if (title === base) attempt = 1;
    else if (title.startsWith(`${base}#`)) {
      const suffix = title.slice(base.length + 1);
      if (/^[1-9]\d?$/.test(suffix)) attempt = Number(suffix);
    }
    if (attempt >= 1 && attempt <= MAX_CYCLE_ATTEMPTS) found.push({ run, attempt });
  }
  return found;
}
function attemptNumberFromTitle(cycleId, title) {
  if (typeof title !== "string") return 0;
  const base = runNameForCycle(cycleId, 1);
  if (title === base) return 1;
  if (!title.startsWith(`${base}#`)) return 0;
  const suffix = title.slice(base.length + 1);
  if (!/^[1-9]\d?$/.test(suffix)) return 0;
  const attempt = Number(suffix);
  return attempt <= MAX_CYCLE_ATTEMPTS ? attempt : 0;
}
function isAutomationCycleRun(run) {
  if (run?.event !== "workflow_dispatch" || typeof run.display_title !== "string") return false;
  const match = run.display_title.match(/^DocenteTuc ([a-z]+):\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z(?:#[1-9]\d?)?$/);
  return Boolean(match && SCHEDULE_BY_ID.has(match[1]));
}
function runAgeMinutes(run, now) {
  const stamps = [run.run_started_at, run.created_at, run.updated_at].map((value) => Date.parse(value || "")).filter(Number.isFinite);
  if (!stamps.length) return 0;
  return Math.max(0, (now.getTime() - Math.max(...stamps)) / 60_000);
}
async function verifyRunSuccess(fetcher, token, run, schedule) {
  if (!Number.isInteger(run?.id) || !schedule.requiredJob) return false;
  const response = await githubRequest(fetcher, token, `/actions/runs/${run.id}/jobs?per_page=100`);
  const data = await response.json();
  if (!data || !Array.isArray(data.jobs)) throw Error("GITHUB_RESPONSE_INVALID");
  const requiredSteps = Array.isArray(schedule.requiredSteps) ? schedule.requiredSteps : [];
  return data.jobs.some((job) =>
    job.name === schedule.requiredJob && job.conclusion === "success" &&
    Array.isArray(job.steps) && requiredSteps.length > 0 &&
    requiredSteps.every((stepName) => job.steps.some((step) => step.name === stepName && step.conclusion === "success")));
}

export async function runAutomationScheduler({ now = new Date(), environment = {}, fetcher = fetch, recoveryMinutes = DEFAULT_RECOVERY_MINUTES, dryRun = false } = {}) {
  const when = dateOrThrow(now);
  if (environment?.DOCENTETUC_MAINTENANCE_MODE === "true") return { status: "maintenance-paused", dispatched: [] };
  if (environment?.[AUTOMATION_SCHEDULER_FLAG] !== "true") return { status: "disabled", dispatched: [] };
  if (typeof environment?.CRON_SECRET !== "string" || !environment.CRON_SECRET) return { status: "credential-missing", dispatched: [] };
  const token = typeof environment?.GITHUB_AUTOMATION_TOKEN === "string" ? environment.GITHUB_AUTOMATION_TOKEN.trim() : "";
  if (!validToken(token)) return { status: "credential-missing", dispatched: [] };
  const allowlist = parseAllowlist(environment);
  if (allowlist.invalid) return { status: "failed", code: "AUTOMATION_SOURCES_INVALID", dispatched: [] };
  if (allowlist.empty) return { status: "disabled", code: "AUTOMATION_SOURCES_EMPTY", dispatched: [] };
  const due = dueSchedules(when, recoveryMinutes, allowlist.ids);
  if (!due.length) return { status: "idle", dispatched: [] };
  if (typeof fetcher !== "function") return { status: "failed", code: "AUTOMATION_FETCH_INVALID", dispatched: [] };
  const isDryRun = dryRun || environment?.[AUTOMATION_DRY_RUN_FLAG] === "true";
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
      const response = await githubRequest(fetcher, token, `/actions/workflows/${encodeURIComponent(workflow)}/runs?per_page=50`);
      const data = await response.json();
      if (!data || !Array.isArray(data.workflow_runs)) throw Error("GITHUB_RESPONSE_INVALID");
      runsByWorkflow.set(workflow, data.workflow_runs);
    }
    const virtualBusyGroups = new Set();
    for (const cycle of due) {
      const schedule = scheduleOf(cycle.scheduleId);
      const runs = runsByWorkflow.get(cycle.workflow) || [];
      const cycleRuns = attemptsForCycle(cycle.cycleId, runs);
      const verifiedSuccess = [];
      for (const candidate of cycleRuns) {
        const run = candidate.run;
        if (String(run.status || "").toLowerCase() !== "completed" || run.conclusion !== "success") continue;
        if (await verifyRunSuccess(fetcher, token, run, schedule)) verifiedSuccess.push({ run, attempt: candidate.attempt });
      }
      if (verifiedSuccess.length) {
        const best = verifiedSuccess.sort((a, b) => b.attempt - a.attempt)[0];
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "complete", attempt: best.attempt, runId: best.run.id });
        continue;
      }
      const activeRuns = cycleRuns.filter(({ run }) => ACTIVE_RUN_STATUSES.has(String(run.status || "").toLowerCase()));
      const blockedActive = activeRuns.find(({ run }) => BLOCKED_RUN_STATUSES.has(String(run.status || "").toLowerCase()));
      if (blockedActive) {
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "blocked", attempt: blockedActive.attempt,
          runId: blockedActive.run.id, code: "AUTOMATION_RUN_BLOCKED" });
        continue;
      }
      const freshActive = activeRuns.find(({ run }) => runAgeMinutes(run, when) <= ACTIVE_RUN_TIMEOUT_MINUTES);
      if (freshActive) {
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "wait-active", attempt: freshActive.attempt,
          runId: freshActive.run.id, code: "AUTOMATION_RUN_ACTIVE" });
        continue;
      }
      // Juntas preserves its mandatory PREVIOUS_RUN_REQUIRES_REVIEW control:
      // a completed failed/cancelled cycle is surfaced for review and is never
      // automatically acknowledged with a fabricated acknowledge_failed_run.
      const failedCandidates = cycleRuns.filter(({ run }) => String(run.status || "").toLowerCase() === "completed");
      if (schedule.failureRequiresReview && failedCandidates.length) {
        const failed = failedCandidates.sort((a, b) => b.attempt - a.attempt)[0];
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "manual-review", attempt: failed.attempt,
          runId: failed.run.id, code: "PREVIOUS_RUN_REQUIRES_REVIEW" });
        continue;
      }
      const observedMaxAttempt = cycleRuns.reduce((max, item) => Math.max(max, item.attempt), 0);
      const nextAttempt = observedMaxAttempt + 1;
      const groupWorkflows = [...new Set(AUTOMATION_SCHEDULES.filter((item) => item.concurrencyGroup === cycle.concurrencyGroup).map((item) => item.workflow))];
      const activeOtherCycle = groupWorkflows.some((workflow) => (runsByWorkflow.get(workflow) || []).some((run) => {
        if (!ACTIVE_RUN_STATUSES.has(String(run.status || "").toLowerCase()) || !isAutomationCycleRun(run)) return false;
        if (attemptNumberFromTitle(cycle.cycleId, run.display_title) > 0) return false;
        return runAgeMinutes(run, when) <= ACTIVE_RUN_TIMEOUT_MINUTES;
      }));
      if (virtualBusyGroups.has(cycle.concurrencyGroup) || activeOtherCycle) {
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "skip-busy", attempt: nextAttempt, code: "AUTOMATION_GROUP_BUSY" });
        continue;
      }
      if (nextAttempt > MAX_CYCLE_ATTEMPTS) {
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "exhausted", attempt: observedMaxAttempt, code: "AUTOMATION_RETRY_EXHAUSTED" });
        continue;
      }
      const window = dispatchRequestWindow(cycle.slotAt, when);
      if (window.exhausted) {
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "exhausted", attempt: nextAttempt, code: "AUTOMATION_RECOVERY_WINDOW_EXHAUSTED" });
        continue;
      }
      if (!window.eligible) {
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "deferred", attempt: nextAttempt, code: "AUTOMATION_DISPATCH_WINDOW_CLOSED" });
        continue;
      }
      if (isDryRun) {
        virtualBusyGroups.add(cycle.concurrencyGroup);
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "would-dispatch", attempt: nextAttempt, dispatchWindow: window.window });
        continue;
      }
      try {
        const response = await githubRequest(fetcher, token, `/actions/workflows/${encodeURIComponent(cycle.workflow)}/dispatches`, {
          method: "POST", body: { ref: repo.default_branch, inputs: { ...cycle.inputs, cycle_id: cycle.cycleId, cycle_attempt: String(nextAttempt) } },
        });
        await response.body?.cancel?.();
        virtualBusyGroups.add(cycle.concurrencyGroup);
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: "dispatched", attempt: nextAttempt, dispatchWindow: window.window });
      } catch (error) {
        const ambiguous = !Number.isFinite(error?.status) || error.status >= 500 || error.status === 408;
        results.push({ scheduleId: cycle.scheduleId, cycleId: cycle.cycleId, action: ambiguous ? "ambiguous" : "failed",
          attempt: nextAttempt, dispatchWindow: window.window, code: safeErrorCode(error) });
      }
    }
  } catch (error) {
    return { status: "failed", code: safeErrorCode(error), dispatched: results.map(publicResult) };
  }
  const publicResults = results.map(publicResult);
  const hasFailure = results.some((item) => ["failed", "ambiguous", "exhausted"].includes(item.action));
  const hasDispatched = results.some((item) => item.action === "dispatched");
  const hasWould = results.some((item) => item.action === "would-dispatch");
  const hasBlocked = results.some((item) => ["blocked", "manual-review"].includes(item.action));
  const hasComplete = results.some((item) => item.action === "complete");
  const hasWaiting = results.some((item) => ["wait-active", "skip-busy"].includes(item.action));
  let status;
  if (hasFailure) status = hasDispatched || hasWould || hasComplete ? "partial" : "failed";
  else if (hasDispatched) status = "dispatched";
  else if (hasWould) status = "dry-run";
  else if (hasBlocked) status = "blocked";
  else if (hasWaiting) status = "waiting";
  else if (hasComplete) status = "complete";
  else status = "idle";
  return { status, dispatched: publicResults };
}
