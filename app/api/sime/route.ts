import { getD1 } from "@/db";
import { parseSimeCatalogFilters, simeCatalogPage } from "@/lib/sime-catalog";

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
    return Response.json(await simeCatalogPage(getD1(), filters, cursor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[api/sime] GET failed", error);
    return Response.json({ error: "No pudimos consultar SIME." }, { status: 503 });
  }
}
