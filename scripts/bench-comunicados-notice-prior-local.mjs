// Isolated Workerd D1 benchmark for the production noticePrior predicates.
// Synthetic rows only; this script never contacts production or external sources.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Miniflare } = require("../node_modules/.pnpm/miniflare@4.20260515.0/node_modules/miniflare");

const source = "Padrones y Comunicados";
const roots = [
  ["com-primaria", 240], ["com-secundaria", 80], ["com-tecnica", 117],
  ["com-superior", 34], ["com-superior-nivel", 117],
  ["com-superior-artistica", 62], ["com-superior-especial", 143],
];
const sourceRows = 5_539;
const noticeRows = roots.reduce((sum, [, count]) => sum + count, 0);
const oldSql = `SELECT id,CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.official.noticeKey') END AS notice_key,
  CASE WHEN json_valid(metadata) AND json_extract(metadata,'$.official.bodyHash') IS NOT NULL THEN '' ELSE summary END AS summary,
  source_published_at FROM publications WHERE source=?1 AND id LIKE 'notice:' || ?2 || ':%'
  ORDER BY source_published_at DESC,id LIMIT 1000`;
const newSql = `SELECT id,CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.official.noticeKey') END AS notice_key,
  CASE WHEN json_valid(metadata) AND json_extract(metadata,'$.official.bodyHash') IS NOT NULL THEN '' ELSE summary END AS summary,
  source_published_at FROM publications WHERE source=?1 AND id >= 'notice:' || ?2 || ':' AND id < 'notice:' || ?2 || ';'
  ORDER BY source_published_at DESC,id LIMIT 1000`;

if (noticeRows >= sourceRows) throw Error("BENCHMARK_CARDINALITY_INVALID");
const mf = new Miniflare({ modules: true, script: "export default {fetch(){return new Response('isolated')}}", d1Databases: ["DB"] });
try {
  const db = await mf.getD1Database("DB");
  await db.prepare(`CREATE TABLE publications (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, external_id TEXT NOT NULL,
    summary TEXT NOT NULL, metadata TEXT NOT NULL, source_published_at TEXT
  )`).run();
  await db.prepare("CREATE INDEX idx_publications_source_external ON publications(source,external_id)").run();
  await db.prepare("CREATE INDEX idx_publications_source_id ON publications(source,id)").run();
  const insert = db.prepare("INSERT INTO publications(id,source,external_id,summary,metadata,source_published_at) VALUES(?,?,?,?,?,?)");
  const statements = [];
  let external = 0;
  for (const [root, count] of roots) for (let index = 0; index < count; index++) {
    const key = `legacy-${root}-${String(index).padStart(4, "0")}`;
    const metadata = JSON.stringify({ official: { noticeKey: key, bodyHash: `hash-${key}` } });
    statements.push(insert.bind(`notice:${root}:${String(index).padStart(5, "0")}`, source, key,
      `Aviso histórico ${key}`, metadata, `2026-11-${String((index % 28) + 1).padStart(2, "0")}T12:00:00Z`));
  }
  while (noticeRows + external < sourceRows) {
    const id = `drive:historical-${String(external).padStart(6, "0")}`;
    statements.push(insert.bind(id, source, id, "Registro de otra categoría", "{}", null));
    external++;
  }
  for (let offset = 0; offset < statements.length; offset += 100) await db.batch(statements.slice(offset, offset + 100));

  const rows = [];
  for (const [root, expectedMatches] of roots) {
    const oldResult = await db.prepare(oldSql).bind(source, root).all();
    const newResult = await db.prepare(newSql).bind(source, root).all();
    if (oldResult.results.length !== expectedMatches || newResult.results.length !== expectedMatches) {
      throw Error("BENCHMARK_RESULT_MISMATCH");
    }
    if (JSON.stringify(oldResult.results) !== JSON.stringify(newResult.results)) throw Error("BENCHMARK_CONTENT_MISMATCH");
    rows.push({ root, notices: expectedMatches,
      beforeRowsRead: Number(oldResult.meta.rows_read), afterRowsRead: Number(newResult.meta.rows_read),
      beforeRowsWritten: Number(oldResult.meta.rows_written), afterRowsWritten: Number(newResult.meta.rows_written) });
  }
  const before = rows.reduce((sum, row) => sum + row.beforeRowsRead, 0);
  const after = rows.reduce((sum, row) => sum + row.afterRowsRead, 0);
  const oldPlan = await db.prepare(`EXPLAIN QUERY PLAN ${oldSql}`).bind(source, "com-primaria").all();
  const newPlan = await db.prepare(`EXPLAIN QUERY PLAN ${newSql}`).bind(source, "com-primaria").all();
  console.log(JSON.stringify({ engine: "Workerd D1 isolated", sourceRows, noticeRows, roots: rows,
    beforeSevenRootsRowsRead: before, afterSevenRootsRowsRead: after,
    reductionPercent: Number(((1 - after / before) * 100).toFixed(2)),
    oldQueryPlan: oldPlan.results.map(row => row.detail), newQueryPlan: newPlan.results.map(row => row.detail),
    equivalentResults: true, writes: 0 }, null, 2));
} finally { await mf.dispose(); }
