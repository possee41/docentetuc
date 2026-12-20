export const NEWS_OUTBOX_WATERMARK_QUERY = "SELECT COALESCE((SELECT seq FROM sqlite_sequence WHERE name='turso_public_catalog_outbox'),0) AS watermark,(SELECT id FROM turso_public_catalog_outbox WHERE entity_type IN ('news_item','news_source') ORDER BY entity_type,id LIMIT 1) AS pending";

export function newsReconcileBudgets(cloudflare, turso, previous, { maxD1Reads = 50_000, maxTursoReads = 100_000 } = {}) {
  const d1Run = Number(cloudflare?.runRowsRead), d1Headroom = Number(cloudflare?.readHeadroom);
  const tursoReads = turso?.metrics?.find(metric => metric.name === "rows_read");
  const tursoLimit = Number(tursoReads?.limit), tursoUsed = Number(tursoReads?.used), maxPercent = Number(turso?.maxPercent);
  const d1WriteHeadroom = Number(cloudflare?.writeHeadroom);
  if (![d1Run, d1Headroom, d1WriteHeadroom, previous?.rowsRead, previous?.rowsWritten, previous?.tursoRowsReserved, tursoLimit, tursoUsed, maxPercent].every(Number.isSafeInteger) ||
      d1Run < 1 || d1Headroom < 1 || previous.rowsRead < 0 || previous.rowsWritten < 0 || previous.tursoRowsReserved < 0 ||
      tursoLimit < 1 || tursoUsed < 0 || maxPercent <= 0 || maxPercent >= 100) throw Error("NEWS_RECONCILE_BUDGET_INVALID");
  const d1Reads = Math.min(maxD1Reads, d1Run, d1Headroom - previous.rowsRead);
  const tursoReadsRemaining = Math.floor(tursoLimit * maxPercent / 100) - tursoUsed - previous.tursoRowsReserved;
  const allowedTursoReads = Math.min(maxTursoReads, tursoReadsRemaining);
  if (d1Reads < 1 || previous.rowsWritten > d1WriteHeadroom || allowedTursoReads < 1)
    throw Error("NEWS_RECONCILE_BUDGET_EXHAUSTED");
  return { d1Reads, tursoReads: allowedTursoReads };
}

export function countNewsSourceOrphans(sources, newsIds) {
  return sources.reduce((count, source) => count + (newsIds.has(String(source.news_item_id)) ? 0 : 1), 0);
}

export function compareNewsRows(d1Rows, tursoRows) {
  const missing = [...d1Rows.keys()].filter(id => !tursoRows.has(id));
  const extra = [...tursoRows.keys()].filter(id => !d1Rows.has(id));
  const changed = [...d1Rows.keys()].filter(id => tursoRows.has(id) && d1Rows.get(id) !== tursoRows.get(id));
  return { missing, extra, contentHashMismatches: changed };
}
