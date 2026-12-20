import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { publicationSearchQuery } from "../lib/publication-search.ts";
import { boardPageQuery } from "../lib/board-page.ts";
import { buildComunicadoPageQuery } from "../lib/comunicado-documents.ts";
import { listPublicNews, publicNewsDetail } from "../lib/public-news.ts";

const count = Number(process.argv[2] || 10_000);
if (!Number.isSafeInteger(count) || count < 441 || count > 50_000) throw new Error("ROWS_MUST_BE_441_TO_50000");
const db = new DatabaseSync(":memory:");
db.exec(readFileSync(new URL("../turso/migrations/0001_public_catalog.sql", import.meta.url), "utf8"));
db.exec(readFileSync(new URL("../turso/migrations/0002_full_public_catalog.sql", import.meta.url), "utf8"));
const insert = db.prepare(`INSERT INTO publications (id,source,external_id,kind,category,title,summary,level,area,junta,location,shift,character,circuit,
  source_circuit_raw,circuit_inference_source,starts_at,ends_at,status,official_url,metadata,content_hash,source_updated_at,first_seen_at,updated_at,last_seen_at,
  last_changed_at,source_published_at,registration_open_at,registration_close_at,expires_at,source_status,normalized_status,circuit_confidence)
  VALUES (${Array(34).fill("?").join(",")})`);
const sourceByKind = {
  vacante: ["SIME", "FDCI"], capacitacion: ["INFoD / AulaS-TIC", "CeNET / INET", "FDCI"],
  junta: ["Padrones y Comunicados"], informacion: ["Información oficial"],
};
const kinds = ["vacante", "capacitacion", "junta", "informacion"];
const kindsCount = { vacante: 0, capacitacion: 0, junta: 0, informacion: 0 };
const now = new Date().toISOString();
const cpuStart = process.cpuUsage(), insertStart = performance.now();
const tx = db.prepare("BEGIN"); tx.run();
for (let index = 1; index <= count; index++) {
  const kind = kinds[index % kinds.length], sourceList = sourceByKind[kind], source = sourceList[index % sourceList.length];
  kindsCount[kind]++;
  const id = `${source.replace(/[^A-Za-z0-9]/g, "")}:${String(index).padStart(7, "0")}`;
  const title = kind === "capacitacion" ? `Capacitación docente sintética ${index}` : `${kind} pública sintética ${index}`;
  const metadata = kind === "capacitacion" ? JSON.stringify({ registrationOpensAt: "2026-12-05T12:00:00.000Z", registrationHasTime: true, trainingId: `training-${index}` }) : "{}";
  insert.run(id, source, String(index), kind, kind === "junta" ? "Comunicados" : kind, title, "Catálogo público sintético de validación.",
    "Secundario", "Docencia", "Tucumán", "San Miguel de Tucumán", "Mañana", "Interino", "UNKNOWN", "", "unknown", null,
    "2027-12-31", "vigente", `https://example.invalid/${index}`, metadata, `hash-${index}`, null, now, now, now, now,
    now, "2026-12-05T12:00:00.000Z", "2026-12-20T23:59:00.000Z", "2027-12-31", "AVAILABLE", "AVAILABLE", 0);
}
db.exec("COMMIT");

const communityDb = {
  prepare(sql) {
    let args = [];
    return { bind(...values) { args = values; return this; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
      async first() { return db.prepare(sql).get(...args) ?? null; } };
  },
};
const samples = [];
const measured = async (name, action, repetitions = 30) => {
  const ms = [];
  for (let i = 0; i < repetitions; i++) { const start = performance.now(); await action(i); ms.push(performance.now() - start); }
  ms.sort((a,b)=>a-b);
  samples.push({ name, repetitions, p50_ms: Number(ms[Math.floor(ms.length*.5)].toFixed(3)),
    p95_ms: Number(ms[Math.floor(ms.length*.95)].toFixed(3)), max_ms: Number(ms.at(-1).toFixed(3)) });
};
await measured("search_capacitacion", async () => {
  const query = publicationSearchQuery("capacitación docente", undefined, 20, "capacitacion");
  db.prepare(query.sql).all(...query.params);
});
await measured("search_sime", async () => {
  const query = publicationSearchQuery("pública", undefined, 20, "vacante");
  db.prepare(query.sql).all(...query.params);
});
await measured("board_llamados", async () => {
  const query = boardPageQuery("llamados", "todas", "current", "");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Tucuman", year:"numeric",month:"2-digit",day:"2-digit" }).format(new Date());
  db.prepare(query.sql).all("", today, today, ...query.binds);
});
await measured("comunicados", async () => {
  const query = buildComunicadoPageQuery({ cursor:"", range:"all", junta:"todas", q:"" });
  db.prepare(query.sql).all(...query.params);
});
await measured("training_detail", async i => {
  db.prepare("SELECT * FROM publications WHERE id=? AND kind='capacitacion'").get(`CeNETINET:${String(3 + (i % Math.max(1, Math.floor(count/4)))*4).padStart(7,"0")}`);
});
const newsId = "news:synthetic";
db.prepare(`INSERT INTO news_items (id,status,editorial_title,editorial_summary,topic,relevance,featured,published_at,created_at,updated_at)
 VALUES (?,'published','Noticia sintética','Resumen sintético','Educación','informativa',1,?,?,?)`).run(newsId, now, now, now);
db.prepare(`INSERT INTO news_sources (id,news_item_id,source_name,source_title,url,normalized_url,source_type,is_primary,position,created_at)
 VALUES ('source:synthetic',?,'Fuente sintética','Origen','https://example.invalid/source','https://example.invalid/source','official',1,0,?)`).run(newsId, now);
const newsParams = new URLSearchParams();
await measured("news_list_and_detail", async () => {
  await listPublicNews(communityDb, newsParams);
  await publicNewsDetail(communityDb, newsId);
}, 10);
const cpu = process.cpuUsage(cpuStart), elapsed = Number((performance.now() - insertStart).toFixed(1));
const approxBytes = Number(db.prepare("SELECT sum(length(json_object('id',id,'title',title,'summary',summary,'metadata',metadata,'official_url',official_url))) AS n FROM publications").get().n);
console.log(JSON.stringify({ engine:"SQLite in-memory / Node (synthetic, local)", rows:count, kinds:kindsCount,
  approximate_publication_json_bytes:approxBytes, insert_and_query_elapsed_ms:elapsed,
  cpu_user_ms:Number((cpu.user/1000).toFixed(1)), cpu_system_ms:Number((cpu.system/1000).toFixed(1)), queries:samples,
  excluded_measurements:["Turso billable rows","remote latency","Turso CPU","network transfer","concurrent user load"] }, null, 2));
db.close();
