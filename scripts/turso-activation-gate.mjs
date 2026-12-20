import { configuredDatabaseBackend } from "../lib/private-auth-settings.ts";

const PUBLIC_READS = ["/api/public-app", "/api/news", "/api/search", "/api/boards", "/api/sime", "/api/notices"];
const blocked = (code) => Response.json({ error: code }, {
  status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "60" },
});

export function tursoActivationResponse(request, environment) {
  const path = new URL(request.url).pathname;
  if (environment.DOCENTETUC_MAINTENANCE_MODE === "true" && path.startsWith("/api/")) return blocked("MAINTENANCE_MODE");
  let backend;
  try { backend = configuredDatabaseBackend(environment); } catch { return blocked("DATABASE_UNAVAILABLE"); }
  if (backend !== "turso" || environment.TURSO_PRODUCTION_ENABLED === "true") return null;
  const publicRead = request.method === "GET" &&
    PUBLIC_READS.some(prefix => path === prefix || path.startsWith(prefix + "/"));
  return publicRead ? null : blocked("TURSO_ACTIVATION_CLOSED");
}

export function tursoScheduledActivationClosed(environment) {
  if (environment.DOCENTETUC_MAINTENANCE_MODE === "true") return true;
  try { return configuredDatabaseBackend(environment) === "turso" && environment.TURSO_PRODUCTION_ENABLED !== "true"; }
  catch { return true; }
}
