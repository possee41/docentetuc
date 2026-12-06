import { checkTursoFreeResourceBudget } from "../workers/turso-resource-budget.mjs";
import { configuredDatabaseBackend } from "./private-auth-settings.ts";

export async function checkScheduledTursoBudget(env, task, check = checkTursoFreeResourceBudget) {
  let privateTurso, publicTurso;
  try {
    privateTurso = configuredDatabaseBackend(env) === "turso";
    publicTurso = configuredDatabaseBackend({ AUTH_DATABASE_BACKEND: env.PUBLIC_APP_BACKEND }) === "turso";
  } catch { return { ok: false, reason: "DATABASE_UNAVAILABLE" }; }
  if (task === "retention" && !privateTurso) return { ok: true, skipped: "private-backend-not-turso" };
  if (task === "push" && !privateTurso && !publicTurso) return { ok: true, skipped: "turso-not-used" };
  if (task !== "retention" && task !== "push") return { ok: false, reason: "SCHEDULED_TASK_INVALID" };
  const result = await check(env);
  if (result.ok) return { ok: true };
  return { ok: false, reason: "reason" in result ? result.reason : "TURSO_RESOURCE_BUDGET_BLOCKED" };
}

export function scheduledBudgetUnavailableResponse() {
  return Response.json({ error: "Proceso pausado por el control de recursos." }, {
    status: 503, headers: { "Cache-Control": "no-store" },
  });
}
