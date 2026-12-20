import { authorizedAdmin, adminResponseHeaders } from "@/lib/admin-route";
import { getD1 } from "@/db";
import { isSameOriginMutation } from "@/lib/auth-identity";
import { communityErrorResponse } from "@/lib/community";
import { jsonObject } from "@/lib/community-route";
import { getPublicReadDatabase } from "@/lib/turso-public-catalog";
import type { PublicAppSettings } from "@/lib/public-app";
import { env } from "cloudflare:workers";
import { listNewsAdmin, mutateNewsAdmin, newsAdminDetail, searchNewsOrigins, listNewsSources, getNewsAutomation, setNewsAutomation, publishEligibleCandidates } from "@/lib/news-admin";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { database } = await authorizedAdmin(request);
    const params = new URL(request.url).searchParams;
    if (params.has("automation")) return Response.json(await getNewsAutomation(database), { headers: adminResponseHeaders });
    if (params.has("sources")) return Response.json(await listNewsSources(database), { headers: adminResponseHeaders });
    const publicDatabase = getPublicReadDatabase(getD1, env as PublicAppSettings, "news");
    const result = params.has("id") ? await newsAdminDetail(database, params.get("id") || "", publicDatabase as never)
      : params.has("publicationQuery") ? await searchNewsOrigins(database, params.get("publicationQuery") || "", publicDatabase as never)
      : await listNewsAdmin(database, params, publicDatabase as never);
    return Response.json(result, { headers: adminResponseHeaders });
  } catch (error) { return communityErrorResponse(error); }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) return Response.json({ error: "Solicitud no válida." }, { status: 403, headers: adminResponseHeaders });
  try {
    const body = await jsonObject(request);
    const { account, database } = await authorizedAdmin(request);
    if (body.action === "automation")
      return Response.json({ automation: await setNewsAutomation(database, account.accountId, body.enabled) },
        { headers: adminResponseHeaders });
    if (body.action === "publish_eligible_candidates")
      return Response.json(await publishEligibleCandidates(database, account.accountId), { headers: adminResponseHeaders });
    const publicDatabase = getPublicReadDatabase(getD1, env as PublicAppSettings, "news");
    return Response.json(await mutateNewsAdmin(database, account.accountId, body, publicDatabase as never), { headers: adminResponseHeaders });
  } catch (error) { return communityErrorResponse(error); }
}
