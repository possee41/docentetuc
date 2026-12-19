import { env } from "cloudflare:workers";
import { authorizedAdmin, adminResponseHeaders } from "@/lib/admin-route";
import { adminConfiguration, adminDashboard, adminPublications, adminSyncStatus, adminUsers } from "@/lib/admin-data";
import {
  adminAISection, adminAndroid, adminConsoleOverview, adminInfrastructure, adminMonetization, adminNotifications,
  adminOpportunities, adminSecurity, adminSources, adminTrainings, adminUsersDirectory,
} from "@/lib/admin-console";
import { adminGrowthStats } from "@/lib/admin-growth";
import { adminIncidents } from "@/lib/admin-operations";
import { adminAutomations } from "@/lib/automation-control";
import { communityErrorResponse } from "@/lib/community";
import { getD1 } from "@/db";
import { getPublicReadDatabase } from "@/lib/turso-public-catalog";
import type { PublicAppSettings } from "@/lib/public-app";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { database } = await authorizedAdmin(request);
    const url = new URL(request.url), section = url.searchParams.get("section") || "dashboard";
    const settings = env as unknown as Record<string, string | undefined>;
    const needsCatalog = ["dashboard", "publications", "sync", "overview", "opportunities", "trainings", "sources", "ai", "infrastructure", "incidents"].includes(section);
    const catalogDatabase = needsCatalog
      ? getPublicReadDatabase(getD1, env as PublicAppSettings, section === "incidents" ? "news" : undefined) as unknown as typeof database : database;
    const result = section === "dashboard" ? await adminDashboard(database, catalogDatabase)
      : section === "overview" ? await adminConsoleOverview(database, catalogDatabase, settings)
      : section === "incidents" ? await adminIncidents(database, catalogDatabase, settings)
      : section === "growth" ? await adminGrowthStats(database, settings)
      : section === "automations" ? await adminAutomations(database, catalogDatabase, settings)
      : section === "users" ? await adminUsers(database, url.searchParams.get("q") || "")
      : section === "directory" ? await adminUsersDirectory(database, url.searchParams.get("q") || "")
      : section === "opportunities" ? await adminOpportunities(catalogDatabase, url.searchParams)
      : section === "trainings" ? await adminTrainings(database, catalogDatabase, url.searchParams)
      : section === "sources" ? await adminSources(database, catalogDatabase, settings)
      : section === "publications" ? await adminPublications(catalogDatabase, url.searchParams)
      : section === "sync" ? await adminSyncStatus(catalogDatabase)
      : section === "ai" ? await adminAISection(database, catalogDatabase, settings)
      : section === "notifications" ? await adminNotifications(database, settings)
      : section === "android" ? adminAndroid()
      : section === "monetization" ? adminMonetization()
      : section === "infrastructure" ? await adminInfrastructure(database, catalogDatabase, settings)
      : section === "security" ? await adminSecurity(database, settings)
      : section === "config" ? adminConfiguration(settings, true)
      : null;
    if (!result) return Response.json({ error: "Sección desconocida." }, { status: 404, headers: adminResponseHeaders });
    return Response.json(result, { headers: adminResponseHeaders });
  } catch (error) { return communityErrorResponse(error); }
}
