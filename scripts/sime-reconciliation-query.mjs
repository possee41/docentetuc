import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export const SIME_RECONCILE_QUERY_MAX_IDS = 50;

/**
 * Produce read-only, exact-key reconciliation queries. This module never
 * executes SQL; every statement is restricted to <= 50 official SIME IDs and
 * forces the existing (source, external_id) index.
 */
export function buildSimeReconciliationQueries(ids) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== "string" || !/^sime:\d+$/.test(id))) {
    throw new Error("SIME_RECONCILE_IDS_INVALID");
  }
  if (new Set(ids).size !== ids.length) throw new Error("SIME_RECONCILE_IDS_DUPLICATED");

  const columns = "id,external_id,kind,category,title,summary,level,area,junta,location,shift,character,starts_at,ends_at,status,official_url,metadata,content_hash,normalized_status,removed_at";
  const result = [];
  for (let offset = 0; offset < ids.length; offset += SIME_RECONCILE_QUERY_MAX_IDS) {
    const batch = ids.slice(offset, offset + SIME_RECONCILE_QUERY_MAX_IDS);
    const externalIds = batch.map(id => id.slice("sime:".length));
    const literals = externalIds.map(value => `'${value}'`).join(",");
    result.push({
      count: batch.length,
      ids: batch,
      sql: `SELECT ${columns} FROM publications INDEXED BY idx_publications_source_external WHERE source='SIME' AND external_id IN (${literals});`,
    });
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const file = process.argv[2];
    if (!file) throw new Error("SIME_RECONCILE_INPUT_REQUIRED");
    const ids = JSON.parse(await readFile(file, "utf8"));
    process.stdout.write(`${JSON.stringify(buildSimeReconciliationQueries(ids), null, 2)}\n`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "SIME_RECONCILE_INPUT_INVALID");
    process.exitCode = 1;
  }
}
