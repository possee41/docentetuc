import { getD1 } from "@/db";
import type { Publication } from "@/lib/types";
import { buildComunicadoPageQuery, COMUNICADO_PAGE_SIZE } from "@/lib/comunicado-documents";
import { getPublicReadDatabase } from "@/lib/turso-public-catalog";
import type { PublicAppSettings } from "@/lib/public-app";
import { env } from "cloudflare:workers";

export const dynamic = "force-dynamic";

const VALID_RANGES = new Set(["7", "30", "all"]);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const cursor = url.searchParams.get("cursor") || "";
  const range = VALID_RANGES.has(url.searchParams.get("range") || "") ? (url.searchParams.get("range") as string) : "all";
  const junta = url.searchParams.get("junta") || "todas";
  const q = (url.searchParams.get("q") || "").trim();
  if (cursor.length > 512) return Response.json({ error: "Cursor inválido." }, { status: 400 });
  if (junta.length > 80 || q.length > 120) return Response.json({ error: "Filtro inválido." }, { status: 400 });

  const { sql, params } = buildComunicadoPageQuery({ cursor, range: range as "7" | "30" | "all", junta, q });

  try {
    const rows = await getPublicReadDatabase(getD1, env as PublicAppSettings).prepare(sql).bind(...params).all<Publication>();
    const items = rows.results.slice(0, COMUNICADO_PAGE_SIZE);
    const last = items[items.length - 1];
    const nextCursor = rows.results.length > COMUNICADO_PAGE_SIZE && last ? `${last.source_published_at || ""}|${last.id}` : null;
    return Response.json({ items, nextCursor });
  } catch (error) {
    console.error("[api/boards/comunicados] GET failed", error);
    return Response.json({ error: "No pudimos consultar los comunicados." }, { status: 503 });
  }
}
