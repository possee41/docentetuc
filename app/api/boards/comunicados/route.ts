import { getD1 } from "@/db";
import type { Publication } from "@/lib/types";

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

  const conditions = ["source='Padrones y Comunicados'", "kind='junta'", "category='Comunicados'"];
  const params: (string | number)[] = [];

  if (junta && junta !== "todas") {
    conditions.push("(junta = ? OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(metadata) THEN COALESCE(json_extract(metadata, '$.official.portalPlacements'), '[]') ELSE '[]' END) WHERE json_extract(value, '$.junta') = ?))");
    params.push(junta, junta);
  }

  if (range === "7" || range === "30") {
    const days = range === "7" ? 7 : 30;
    conditions.push("source_published_at IS NOT NULL AND datetime(source_published_at) >= datetime('now', ?)");
    params.push(`-${days} days`);
  }

  if (q) {
    conditions.push("(LOWER(COALESCE(title, '')) LIKE ? OR LOWER(COALESCE(summary, '')) LIKE ? OR LOWER(COALESCE(junta, '')) LIKE ?)");
    const term = `%${q.toLowerCase()}%`;
    params.push(term, term, term);
  }

  let cursorPublished = "";
  let cursorId = "";
  if (cursor) {
    if (cursor.includes("|")) {
      const parts = cursor.split("|");
      cursorPublished = parts[0] || "";
      cursorId = parts.slice(1).join("|") || "";
    } else {
      cursorId = cursor;
    }
    conditions.push("(COALESCE(source_published_at, '') < ? OR (COALESCE(source_published_at, '') = ? AND id < ?))");
    params.push(cursorPublished, cursorPublished, cursorId);
  }

  const sql = `SELECT * FROM publications WHERE ${conditions.join(" AND ")} ORDER BY COALESCE(source_published_at, '') DESC, id DESC LIMIT 21`;

  try {
    const rows = await getD1().prepare(sql).bind(...params).all<Publication>();
    const items = rows.results.slice(0, 20);
    const last = items[items.length - 1];
    const nextCursor = rows.results.length > 20 && last ? `${last.source_published_at || ""}|${last.id}` : null;
    return Response.json({ items, nextCursor });
  } catch (error) {
    console.error("[api/boards/comunicados] GET failed", error);
    return Response.json({ error: "No pudimos consultar los comunicados." }, { status: 503 });
  }
}
