import { env } from "cloudflare:workers";
import { authorizedAdmin, adminResponseHeaders } from "@/lib/admin-route";
import { adminAIStatus, adminConfiguration, adminDashboard, adminNotificationStatus, adminPublications, adminSyncStatus, adminUsers } from "@/lib/admin-data";
import { communityErrorResponse } from "@/lib/community";
import { getD1 } from "@/db";
import { getPublicReadDatabase } from "@/lib/turso-public-catalog";
import type { PublicAppSettings } from "@/lib/public-app";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { database } = await authorizedAdmin(request);
    const url = new URL(request.url), section = url.searchParams.get("section") || "dashboard";
    const catalogDatabase = section === "dashboard" || section === "publications" || section === "sync"
      ? getPublicReadDatabase(getD1, env as PublicAppSettings) as unknown as typeof database : database;
    const result = section === "dashboard" ? await adminDashboard(database, catalogDatabase)
      : section === "users" ? await adminUsers(database, url.searchParams.get("q") || "")
      : section === "publications" ? await adminPublications(catalogDatabase, url.searchParams)
      : section === "sync" ? await adminSyncStatus(catalogDatabase)
      : section === "ai" ? await adminAIStatus(database, env as unknown as Record<string, string | undefined>)
      : section === "notifications" ? await adminNotificationStatus(database, env as unknown as Record<string, string | undefined>)
      : section === "config" ? adminConfiguration(env as unknown as Record<string, string | undefined>, true)
      : null;
    if (!result) return Response.json({ error: "Sección desconocida." }, { status: 404, headers: adminResponseHeaders });
    return Response.json(result, { headers: adminResponseHeaders });
  } catch (error) { return communityErrorResponse(error); }
}
