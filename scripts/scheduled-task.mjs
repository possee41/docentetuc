// Each expression produces a separate scheduled invocation and resource budget.
export const SCHEDULED_TASKS = Object.freeze({
  "1 * * * *": ["retention", "/api/community/retention"],
  "2-57/5 * * * *": ["push", "/api/push/dispatch"],
});

/** @param {((controller: unknown, environment: Record<string, unknown>, context: unknown) => Promise<unknown> | unknown) | null} [automationScheduler] */
export function createScheduledHandler(applicationFetch, automationScheduler = null) {
  return async (controller, environment, context) => {
    let result, failure;
    try {
      result = await runScheduledTask(controller.cron, environment.CRON_SECRET,
        (request) => applicationFetch(request, environment, context),
        environment.LEGACY_SYNC_PAUSED === "true", environment.PUSH_DISPATCH_MODE,
        environment.DOCENTETUC_MAINTENANCE_MODE === "true");
    } catch (error) { failure = error; }
    if (automationScheduler && controller.cron === "*/5 * * * *" && result !== "maintenance-paused") {
      try {
        const summary = await automationScheduler(controller, environment, context);
        console.log("automation_scheduler_completed", JSON.stringify({
          status: summary?.status || "unknown",
          dispatched: (Array.isArray(summary?.dispatched) ? summary.dispatched : []).map((item) => ({
            scheduleId: item.scheduleId, cycleId: item.cycleId, action: item.action,
            ...(Number.isInteger(item.attempt) ? { attempt: item.attempt } : {}),
            ...(Number.isInteger(item.dispatchWindow) ? { dispatchWindow: item.dispatchWindow } : {}),
            ...(Number.isInteger(item.runId) ? { runId: item.runId } : {}),
            ...(item.code ? { code: item.code } : {}),
          })),
        }));
      } catch (error) {
        console.error("automation_scheduler_failed", /^[A-Z0-9_]{2,60}$/.test(error?.message || "") ? error.message : "AUTOMATION_SCHEDULER_FAILED");
      }
    }
    if (failure) throw failure;
    return result;
  };
}

export async function runScheduledTask(cron, secret, fetcher, legacyPaused = false, pushMode = "worker", maintenanceMode = false) {
  if (maintenanceMode) return "maintenance-paused";
  if (!secret) throw new Error("CRON_SECRET_NOT_CONFIGURED");
  if (!["worker", "external", "disabled"].includes(pushMode)) throw new Error("PUSH_DISPATCH_MODE_INVALID");
  // A previously scheduled hourly trigger may arrive during propagation.
  // Never let it restart the retired Worker catalog sweep.
  if (cron === "0 * * * *") return "sync-retired";
  // An old trigger can arrive while Cloudflare propagates the new schedule.
  // During the cutover pause, keep push running; hourly retention can wait.
  const task = SCHEDULED_TASKS[cron] ??
    (legacyPaused && cron === "*/5 * * * *" ? SCHEDULED_TASKS["2-57/5 * * * *"] : null);
  if (!task) throw new Error("UNKNOWN_CRON_TRIGGER");
  const [name, path] = task;
  if (name === "push" && pushMode !== "worker") return `push-${pushMode}`;
  const started = performance.now();
  const response = await fetcher(new Request(`https://docentetuc.internal${path}`, {
    method: "POST", headers: { "x-docentetuc-cron": secret },
  }));
  if (!response.ok) throw new Error(`SCHEDULED_${name.toUpperCase()}_${response.status}`);
  // Wall time is diagnostic only; Cloudflare CPU usage must be measured separately.
  console.log("scheduled_task_completed", JSON.stringify({ task: name,
    transition: cron === "*/5 * * * *", wallMs: Math.round(performance.now() - started) }));
  return name;
}
