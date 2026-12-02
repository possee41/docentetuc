import { getD1 } from "@/db";
import { listPublicNews, publicNewsDetail } from "@/lib/public-news";
import { getPublicReadDatabase } from "@/lib/turso-public-catalog";
import type { PublicAppSettings } from "@/lib/public-app";
import { env } from "cloudflare:workers";

export const dynamic = "force-dynamic";

// Public, read-only editorial data. No account, installation or Admin tables are queried.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const db = getPublicReadDatabase(getD1, env as PublicAppSettings, "news");
  try {
    if (params.has("id")) {
      const detail = await publicNewsDetail(db as never, params.get("id") || "");
      return detail ? Response.json(detail, { headers: { "Cache-Control": "no-store" } })
        : Response.json({ error: "Noticia no disponible." }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(await listPublicNews(db as never, params), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof RangeError) return Response.json({ error: error.message }, { status: 400 });
    console.error("[api/news] GET failed", error);
    return Response.json({ error: "No pudimos cargar las noticias." }, { status: 503 });
  }
}
