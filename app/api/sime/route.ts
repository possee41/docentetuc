import { getD1 } from "@/db";
import { parseSimeCatalogFilters, simeCatalogPage } from "@/lib/sime-catalog";
import { getPublicReadDatabase } from "@/lib/turso-public-catalog";
import type { PublicAppSettings } from "@/lib/public-app";
import { env } from "cloudflare:workers";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const cursor = params.get("cursor") || "";
  let filters: ReturnType<typeof parseSimeCatalogFilters>;
  try {
    filters = parseSimeCatalogFilters(params);
    if (cursor && !/^sime:\d+$/.test(cursor)) throw new Error("Cursor inválido.");
  } catch { return Response.json({ error: "Consulta inválida." }, { status: 400 }); }
  try {
    const cacheDisabled = (env as PublicAppSettings).PUBLIC_APP_CACHE_ENABLED === "false";
    const cache = cacheDisabled ? undefined : (globalThis.caches as unknown as { default?: Cache } | undefined)?.default;
    const cacheKey = new Request(request.url, { method: "GET" });
    const cached = cache ? await cache.match(cacheKey) : undefined;
    if (cached) return cached;

    const database = getPublicReadDatabase(getD1, env as PublicAppSettings);
    const response = Response.json(await simeCatalogPage(database, filters, cursor), {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=120" },
    });
    if (cache) await cache.put(cacheKey, response.clone());
    return response;
  } catch (error) {
    console.error("[api/sime] GET failed", error);
    return Response.json({ error: "No pudimos consultar SIME." }, { status: 503 });
  }
}
