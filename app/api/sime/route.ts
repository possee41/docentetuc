import { getD1 } from "@/db";
import { parseSimeCatalogFilters, simeCatalogPage } from "@/lib/sime-catalog";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams, cursor = params.get("cursor") || "";
  try {
    const filters = parseSimeCatalogFilters(params);
    if (cursor && !/^sime:\d+$/.test(cursor)) throw new Error("Cursor inválido.");
    return Response.json(await simeCatalogPage(getD1(), filters, cursor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && ["Filtros inválidos.", "Cursor inválido."].includes(error.message)) return Response.json({ error: "Consulta inválida." }, { status: 400 });
    console.error("[api/sime] GET failed", error);
    return Response.json({ error: "No pudimos consultar SIME." }, { status: 503 });
  }
}
