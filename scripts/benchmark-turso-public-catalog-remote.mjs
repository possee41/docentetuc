import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { writeFile } from "node:fs/promises";
import { PUBLIC_COLUMNS } from "../lib/public-app-columns.ts";
import { publicationSearchQuery, searchCursor } from "../lib/publication-search.ts";
import { boardPage, boardRevisions, padronesPage } from "../lib/juntas-public-api.ts";
import { buildComunicadoPageQuery } from "../lib/comunicado-documents.ts";
import { listPublicNews, publicNewsDetail } from "../lib/public-news.ts";

const databaseUrl = process.env.TURSO_DATABASE_URL;
const writeToken = process.env.TURSO_INIT_AUTH_TOKEN;
const readToken = process.env.TURSO_READ_AUTH_TOKEN;
const count = Number(process.env.TURSO_BENCHMARK_ROWS || 10_000);
if (!databaseUrl || !writeToken || !readToken) throw new Error("TURSO_TEST_CREDENTIALS_REQUIRED");
if (!Number.isSafeInteger(count) || count < 1_000 || count > 10_000) throw new Error("ROWS_MUST_BE_1000_TO_10000");

const network = { requests: 0, requestBytes: 0, responseBytes: 0 };
const nativeFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  network.requests++;
  const body = init?.body;
  if (body instanceof ReadableStream) {
    const [outgoing, measuring] = body.tee();
    init = { ...init, body: outgoing };
    network.requestBytes += (await new Response(measuring).arrayBuffer()).byteLength;
  } else if (typeof body === "string") network.requestBytes += Buffer.byteLength(body);
  else if (body instanceof ArrayBuffer) network.requestBytes += body.byteLength;
  else if (ArrayBuffer.isView(body)) network.requestBytes += body.byteLength;
  const response = await nativeFetch(input, init);
  network.responseBytes += (await response.clone().arrayBuffer()).byteLength;
  return response;
};

const { createClient } = await import("@libsql/client");
const writeClient = createClient({ url: databaseUrl, authToken: writeToken });
const readClient = createClient({ url: databaseUrl, authToken: readToken });
const runId = `stage3-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
const pubPrefix = `${runId}:pub:`;
const newsPrefix = `${runId}:news:`;
const rowsByKind = { vacante: 0, capacitacion: 0, junta: 0, informacion: 0 };
const sourceFor = { vacante: "SIME", capacitacion: "INFoD / AulaS-TIC", junta: "Padrones y Comunicados", informacion: "Información oficial" };
const results = [];
let tx;
let seedCommitted = false;
let cleanupComplete = false;

const measure = async (name, fn, repetitions = 5) => {
  const values = [], rowCounts = [];
  for (let i = 0; i < repetitions; i++) {
    const start = performance.now();
    const output = await fn(i);
    values.push(performance.now() - start);
    rowCounts.push(output?.rows ?? output?.items ?? 0);
  }
  values.sort((a,b)=>a-b);
  results.push({ name, repetitions, p50_ms: Number(values[Math.floor(values.length/2)].toFixed(2)),
    p95_ms: Number(values[Math.min(values.length-1,Math.floor(values.length*.95))].toFixed(2)),
    max_ms: Number(values.at(-1).toFixed(2)), sampleRows: rowCounts });
};
const d1Shape = {
  prepare(sql) {
    let args = [];
    return { bind(...values) { args = values; return this; },
      async all() { const result = await readClient.execute({ sql, args }); return { results: result.rows }; },
      async first() { const result = await readClient.execute({ sql, args }); return result.rows[0] ?? null; } };
  },
};

try {
  tx = await writeClient.transaction("write");
  const publicationSql = `INSERT INTO publications (${PUBLIC_COLUMNS.join(",")}) VALUES (${PUBLIC_COLUMNS.map(()=>"?").join(",")})`;
  const publicationStatements = [];
  for (let index = 1; index <= count; index++) {
    const kind = ["vacante","capacitacion","junta","informacion"][index % 4];
    rowsByKind[kind]++;
    const juntaCategory = kind === "junta" ? ["Llamados abiertos","Padrones","Comunicados"][index % 3] : "";
    const id = kind === "junta" && juntaCategory === "Padrones" ? `padrones:${runId}:${index}` : `${pubPrefix}${kind}:${String(index).padStart(6,"0")}`;
    const title = kind === "capacitacion" ? `Capacitación docente sintética ${index}`
      : kind === "junta" && juntaCategory === "Padrones" ? `Padrón docente sintética ${index}`
      : kind === "junta" && juntaCategory === "Comunicados" ? `Comunicado docente sintética ${index}`
      : `${kind} pública docente sintética ${index}`;
    const row = {
      id, source: sourceFor[kind], external_id: `${runId}:${index}`, kind,
      category: kind === "junta" ? juntaCategory : kind,
      title, summary: "Catálogo público sintético de validación.", level: "Secundario", area: "Docencia", junta: "Tucumán",
      location: "San Miguel de Tucumán", shift: "Mañana", character: "Interino", circuit: "UNKNOWN",
      source_circuit_raw: "", circuit_inference_source: "unknown", starts_at: null, ends_at: "2027-12-31",
      status: "vigente", official_url: `https://example.invalid/${runId}/${index}`,
      metadata: kind === "capacitacion" ? JSON.stringify({ registrationOpensAt:"2026-12-05T12:00:00.000Z", registrationHasTime:true, trainingId:`${runId}:${index}` })
        : kind === "junta" && juntaCategory === "Padrones" ? JSON.stringify({ official:{entity:"padron"} })
        : kind === "junta" && juntaCategory === "Llamados abiertos" ? JSON.stringify({ official:{version:1,entity:"opportunity",topics:["LLAMADO_ABIERTO"],procedure:"direct",junta:"Tucumán",codes:[],scope:{school:null,role:null,subject:null,hours:null,shift:null,character:null,circuit:null},sources:[],facts:{},relatedIds:[],issues:[]} }) : "{}",
      content_hash: `hash-${runId}-${index}`, source_updated_at: null, first_seen_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      last_seen_at: new Date().toISOString(), last_changed_at: new Date().toISOString(), source_published_at: new Date().toISOString(),
      registration_open_at: "2026-12-05T12:00:00.000Z", registration_close_at: "2026-12-20T23:59:00.000Z",
      expires_at: "2027-12-31", source_status: "AVAILABLE", normalized_status: "AVAILABLE", removed_at: null, circuit_confidence: 0,
    };
    publicationStatements.push({ sql: publicationSql, args: PUBLIC_COLUMNS.map(column => row[column] ?? null) });
  }
  for (let offset=0; offset<publicationStatements.length; offset+=100) await tx.batch(publicationStatements.slice(offset,offset+100));

  const padronResult = await tx.execute({ sql:"SELECT id FROM publications WHERE id LIKE ? AND category='Padrones' LIMIT 1", args:[`padrones:${runId}:%`] });
  const revisionTarget = String(padronResult.rows[0]?.id || "");
  assert.ok(revisionTarget, "SYNTHETIC_PADRON_NOT_FOUND");
  await tx.execute({ sql:`INSERT INTO juntas_document_revisions (revision_id,publication_id,content_hash,recorded_at,snapshot_json,projection_hash)
    VALUES (?,?,?,?,?,?)`, args:[9000000000000 + Date.now(), revisionTarget, `rev-${runId}`, new Date().toISOString(), JSON.stringify({ id:revisionTarget,source:"Padrones y Comunicados",kind:"junta",category:"Padrones",title:"Padrón sintético",official_url:"https://example.invalid/padron",metadata:"{}",content_hash:`rev-${runId}`,status:"vigente",normalized_status:"AVAILABLE" }), ""] });
  const newsCount = Math.min(100, Math.floor(count / 100));
  const newsStatements = [], sourceStatements = [];
  const newsSql = `INSERT INTO news_items (id,status,editorial_title,editorial_summary,editorial_body,topic,relevance,featured,published_at,created_at,updated_at)
    VALUES (?,'published',?,?,?,'Educación','informativa',1,?,?,?)`;
  const sourceSql = `INSERT INTO news_sources (id,news_item_id,source_name,source_title,url,normalized_url,source_type,is_primary,position,created_at)
    VALUES (?,?,?,'Origen sintético',?,?, 'official',1,0,?)`;
  for (let i=1;i<=newsCount;i++) {
    const id = `${newsPrefix}${i}`;
    newsStatements.push({ sql:newsSql, args:[id,`Noticia sintética ${i}`,"Resumen público sintético","Contenido de validación",new Date().toISOString(),new Date().toISOString(),new Date().toISOString()] });
    sourceStatements.push({ sql:sourceSql, args:[`${id}:source`,id,"Fuente sintética",`https://example.invalid/${id}`,`https://example.invalid/${id}`,new Date().toISOString()] });
  }
  if (newsStatements.length) await tx.batch(newsStatements);
  if (sourceStatements.length) await tx.batch(sourceStatements);
  await tx.commit();
  tx = undefined;
  seedCommitted = true;

  await measure("search_capacitaciones", async () => {
    const query = publicationSearchQuery("capacitación docente", undefined, 20, "capacitacion");
    const result = await readClient.execute({ sql:query.sql, args:query.params });
    return { rows:result.rows.length };
  });
  await measure("search_cursor_page_2", async () => {
    const first = publicationSearchQuery("docente", undefined, 20, "all");
    const one = await readClient.execute({ sql:first.sql, args:first.params });
    const last = one.rows[Math.min(19,one.rows.length-1)];
    const next = publicationSearchQuery("docente", searchCursor(last), 20, "all");
    const page = await readClient.execute({ sql:next.sql, args:next.params });
    assert.ok(page.rows.length > 0);
    return { rows:page.rows.length };
  }, 3);
  await measure("publication_detail", async i => {
    const result = await readClient.execute({ sql:"SELECT * FROM publications WHERE id=? AND kind IN ('vacante','capacitacion','junta','informacion')", args:[`${pubPrefix}capacitacion:${String(1 + (i % Math.max(1,Math.floor(count/4)-1))*4).padStart(6,"0")}`] });
    return { rows:result.rows.length };
  });
  await measure("board_llamados", async () => {
    const response = await boardPage(new Request("https://example.invalid/api/boards?view=llamados"), () => d1Shape);
    assert.equal(response.status,200);
    const body = await response.json();
    assert.ok(body.items.length > 0, "SYNTHETIC_OPEN_CALLS_NOT_RETURNED");
    return { rows:body.items.length };
  });
  await measure("board_comunicados_filtered", async () => {
    const query = buildComunicadoPageQuery({ cursor:"", range:"all", junta:"todas", q:"sintética" });
    const result = await readClient.execute({ sql:query.sql, args:query.params });
    return { rows:result.rows.length };
  });
  await measure("padrones_and_coverage", async () => {
    const response = await padronesPage(new Request("https://example.invalid/api/boards/padrones"), () => d1Shape);
    assert.equal(response.status,200);
    const body = await response.json();
    return { rows:body.items.length };
  });
  await measure("padron_revision_detail", async () => {
    const response = await boardRevisions(new Request(`https://example.invalid/api/boards/revisions?id=${encodeURIComponent(revisionTarget)}`), () => d1Shape);
    assert.equal(response.status,200);
    const body = await response.json();
    return { rows:body.items.length };
  }, 3);
  await measure("news_list_and_detail", async i => {
    const listing = await listPublicNews(d1Shape, new URLSearchParams());
    const detail = await publicNewsDetail(d1Shape, `${newsPrefix}${(i % Math.max(1,newsCount))+1}`);
    assert.ok(detail);
    return { rows:listing.items.length + (detail ? 1 : 0) };
  }, 3);
  const trainingRows = await readClient.execute({ sql:"SELECT id FROM publications WHERE id LIKE ? AND kind='capacitacion' ORDER BY id", args:[`${pubPrefix}%`] });
  assert.equal(trainingRows.rows.length, rowsByKind.capacitacion);

  const cleanup = await writeClient.transaction("write");
  try {
    await cleanup.batch([
      { sql:"DELETE FROM juntas_document_revisions WHERE publication_id LIKE ?", args:[`padrones:${runId}:%`] },
      { sql:"DELETE FROM news_sources WHERE news_item_id LIKE ?", args:[`${newsPrefix}%`] },
      { sql:"DELETE FROM news_items WHERE id LIKE ?", args:[`${newsPrefix}%`] },
      { sql:"DELETE FROM publications WHERE id LIKE ?", args:[`${pubPrefix}%`] },
      { sql:"DELETE FROM publications WHERE id LIKE ?", args:[`padrones:${runId}:%`] },
    ], "write");
    await cleanup.commit();
    cleanupComplete = true;
  } catch (error) { await cleanup.rollback().catch(()=>{}); throw error; }

  const report = {
    generatedAt:new Date().toISOString(), database:"docentetuc-public-test", mode:"synthetic rows committed for read tests then deleted by unique run prefix",
    syntheticRows:count, kinds:rowsByKind, syntheticNews:newsCount,
    queryMeasurements:results,
    clientTransport:{ httpRequests:network.requests, requestBytes:null, requestBytesNote:"outgoing request payload is not exposed by the libSQL transport wrapper", responseBytes:network.responseBytes },
    billableUsage:"Not available from libSQL client; check Turso organization usage dashboard after run",
    cpu:"Not exposed by the SQL client; require Turso dashboard metrics",
    cleanup:cleanupComplete ? "complete" : "pending",
    syntheticIdPrefix:runId,
  };
  const reportPath = new URL("../turso-stage3-remote-report.json", import.meta.url);
  await writeFile(reportPath, `${JSON.stringify(report,null,2)}\n`, { mode:0o600 });
  console.log(JSON.stringify(report));
} finally {
  if (tx) await tx.rollback().catch(()=>{});
  if (seedCommitted && !cleanupComplete) {
    const cleanup = await writeClient.transaction("write").catch(()=>null);
    if (cleanup) {
      await cleanup.batch([
        { sql:"DELETE FROM juntas_document_revisions WHERE publication_id LIKE ?", args:[`padrones:${runId}:%`] },
        { sql:"DELETE FROM news_sources WHERE news_item_id LIKE ?", args:[`${newsPrefix}%`] },
        { sql:"DELETE FROM news_items WHERE id LIKE ?", args:[`${newsPrefix}%`] },
        { sql:"DELETE FROM publications WHERE id LIKE ?", args:[`${pubPrefix}%`] },
        { sql:"DELETE FROM publications WHERE id LIKE ?", args:[`padrones:${runId}:%`] },
      ], "write").then(()=>cleanup.commit()).catch(()=>cleanup.rollback().catch(()=>{}));
    }
  }
  readClient.close();
  writeClient.close();
}
