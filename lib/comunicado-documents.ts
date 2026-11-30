import type { Publication } from "./types.ts";
import { officialMetadata } from "./official-publication.ts";

// Dedicated cursor pagination for Comunicados, mirroring PADRON_PAGE_QUERY.
// D1 reads 200 rows per page instead of the whole publications table in one request.
export const COMUNICADO_PAGE_QUERY = `SELECT * FROM publications
  WHERE source='Padrones y Comunicados' AND kind='junta' AND id>?
    AND category='Comunicados'
  ORDER BY id LIMIT 201`;

// Compatibility alias for callers that use the plural module/constant name.
export const COMUNICADOS_PAGE_QUERY = COMUNICADO_PAGE_QUERY;

export function comunicadoDocuments(items: Publication[]) {
  return items.filter((item) => item.kind === "junta" && item.category === "Comunicados");
}

export const comunicadosDocuments = comunicadoDocuments;
export const comunicadoDocument = comunicadoDocuments;
export const comunicadosDocument = comunicadoDocuments;
