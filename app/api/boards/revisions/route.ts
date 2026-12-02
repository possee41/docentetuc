import { getD1 } from "@/db/d1";
import { boardRevisions } from "@/lib/juntas-public-api";
import { getPublicReadDatabase } from "@/lib/turso-public-catalog";
import type { PublicAppSettings } from "@/lib/public-app";
import { env } from "cloudflare:workers";

export const dynamic = "force-dynamic";

export const GET = (request: Request) => boardRevisions(request, () => getPublicReadDatabase(getD1, env as PublicAppSettings));
