import { env } from "cloudflare:workers";
import { getD1, getPrivateD1 } from "@/db";
import { dispatchPushNotifications } from "@/lib/push";
import { configuredDatabaseBackend } from "@/lib/private-auth-settings";
import { getPublicReadDatabase } from "@/lib/turso-public-catalog";
import type { PublicAppSettings } from "@/lib/public-app";
import { checkScheduledTursoBudget, scheduledBudgetUnavailableResponse } from "@/lib/turso-scheduled-budget.mjs";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!env.CRON_SECRET || request.headers.get("x-docentetuc-cron") !== env.CRON_SECRET) return Response.json({ error: "No autorizado." }, { status: 401 });
  if (env.PUSH_DISPATCH_MODE && env.PUSH_DISPATCH_MODE !== "worker") return Response.json({ error: "Despacho Worker desactivado." }, { status: 409 });
  // A private D1 backend would silently write to the retired database. The
  // automatic dispatch only runs against the explicit Turso backend.
  if (configuredDatabaseBackend(env as unknown as { AUTH_DATABASE_BACKEND?: string }) !== "turso") return Response.json({ error: "Base privada no configurada." }, { status: 503 });
  try {
    const budget = await checkScheduledTursoBudget(env as unknown as Record<string, string | undefined>, "push");
    if (!budget.ok) {
      console.error("push_dispatch_budget_blocked", budget.reason);
      return scheduledBudgetUnavailableResponse();
    }
    const delivery = await dispatchPushNotifications(getPrivateD1(), env, new Date(), undefined,
      getPublicReadDatabase(getD1, env as PublicAppSettings));
    return Response.json({ ok: true, delivery });
  } catch (error) {
    console.error("push_dispatch_failed", error);
    return Response.json({ error: "Falló el procesamiento de alertas." }, { status: 500 });
  }
}
