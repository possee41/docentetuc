import type { Publication } from "./types.ts";
import { officialMetadata } from "./official-publication.ts";

// Backward-compatible cursor pagination, mirroring PADRON_PAGE_QUERY.
export const COMUNICADO_PAGE_QUERY = `SELECT * FROM publications
  WHERE source='Padrones y Comunicados' AND kind='junta' AND id>?
    AND category='Comunicados'
  ORDER BY id LIMIT 201`;

// Compatibility alias for callers that use the plural module/constant name.
export const COMUNICADOS_PAGE_QUERY = COMUNICADO_PAGE_QUERY;

export const COMUNICADO_PAGE_SIZE = 20;

export type ComunicadoPageOptions = {
  cursor?: string;
  range?: "7" | "30" | "all";
  junta?: string;
  q?: string;
};

// Real server-side pagination used by /api/boards/comunicados.
export function buildComunicadoPageQuery(options: ComunicadoPageOptions = {}) {
  const range = options.range === "7" || options.range === "30" ? options.range : "all";
  const junta = (options.junta || "todas").trim();
  const q = (options.q || "").trim();
  const cursor = options.cursor || "";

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

  const sql = `SELECT * FROM publications WHERE ${conditions.join(" AND ")} ORDER BY COALESCE(source_published_at, '') DESC, id DESC LIMIT ${COMUNICADO_PAGE_SIZE + 1}`;
  return { sql, params };
}

export function comunicadoDocuments(items: Publication[]) {
  return items.filter((item) => item.kind === "junta" && item.category === "Comunicados");
}

export const comunicadosDocuments = comunicadoDocuments;
export const comunicadoDocument = comunicadoDocuments;
export const comunicadosDocument = comunicadoDocuments;
