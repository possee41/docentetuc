import test from "node:test";
import assert from "node:assert/strict";
import { NEWS_RECONCILE_DEFINITIONS, reconcileNewsTurso } from "./news-reconciliation.mjs";
import { NEWS_OUTBOX_WATERMARK_QUERY } from "./news-reconcile-policy.mjs";

const today="2026-12-04",sha="a".repeat(40);
const definitions=NEWS_RECONCILE_DEFINITIONS;
function makeRow(entity,id,parent="news:1"){
  const row=Object.fromEntries(definitions[entity].columns.map(column=>[column,null]));
  row.id=id;
  if(entity==="news_item")Object.assign(row,{status:"published",editorial_title:"Synthetic",published_at:today});
  else Object.assign(row,{news_item_id:parent,source_name:"Source",url:"https://example.invalid"});
  return row;
}
const baseD1={news_item:[makeRow("news_item","news:1")],news_source:[makeRow("news_source","source:1")]};
const baseTurso=structuredClone(baseD1);

function harness({d1Rows=baseD1,tursoRows=baseTurso,outbox=[{watermark:1,pending:null},{watermark:1,pending:null}],
  failD1=false,failTurso=false,mutateTursoResult=()=>({}),failVerify=false}={}){
  const receipts=new Map(),reports=new Map(),calls={d1:0,turso:0,closed:false};
  const cloudflare={d1Day:today,runRowsRead:20_000,readHeadroom:100_000,writeHeadroom:10_000};
  const turso={maxPercent:75,metrics:[{name:"rows_read",used:100,limit:500_000_000}]};
  const env={GITHUB_REPOSITORY:"possee41/docentetuc",GITHUB_REF:"refs/heads/candidate/turso-stage7-consolidated-20261202",
    CANDIDATE_SHA:sha,GITHUB_SHA:sha,TURSO_NEWS_CANARY_REVIEWED_SHA:sha,NEWS_RECONCILE_APPROVED:"true",
    CLOUDFLARE_PREFLIGHT_REPORT:"cf",TURSO_PREFLIGHT_REPORT:"tr",NEWS_RECONCILE_OPERATION_ID:"news-catalog-reconcile-v1",
    GITHUB_RUN_ID:"47200000000",GITHUB_RUN_ATTEMPT:"1",D1_READ_TOKEN:"synthetic-read-token",D1_ACCOUNT_ID:"a".repeat(32),
    D1_DATABASE_ID:"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",TURSO_DATABASE_URL:"libsql://synthetic.invalid",TURSO_READ_AUTH_TOKEN:"synthetic"};
  const metrics={requests:0,rowsRead:0,rowsWritten:0};let meteredRequests=0;
  const d1={
    prepare(sql){return{bind(){return this;},
      async first(){calls.d1++;metrics.requests++;if(failD1)throw Error("D1_QUERY_FAILED");metrics.rowsRead++;meteredRequests++;return outbox[Math.min(calls.d1-1,outbox.length-1)];},
      async all(){calls.d1++;metrics.requests++;if(failD1)throw Error("D1_QUERY_FAILED");metrics.rowsRead+=sql.includes("news_sources NOT INDEXED")?300:200;meteredRequests++;
        const entity=sql.includes("news_sources NOT INDEXED")?"news_source":"news_item";
        return{results:d1Rows[entity].map((row,index)=>({scan_position:String(index+1),...row}))};}};},
    metrics:()=>({...metrics}),metricsAreComplete:()=>meteredRequests===metrics.requests};
  const createD1=options=>{const check=()=>options.checkBudget(metrics);return{
    prepare(sql){const statement=d1.prepare(sql);const original=statement.first;statement.first=async()=>{check();const r=await original();check();return r;};
      const all=statement.all;statement.all=async()=>{check();const r=await all();check();return r;};return statement;},metrics:d1.metrics,metricsAreComplete:d1.metricsAreComplete};};
  const remote={async execute({sql,args}){calls.turso++;if(failTurso)throw Error("synthetic transport details");
      const entity=sql.includes("FROM news_items")?"news_item":"news_source",after=String(args[0]||""),limit=args[1];
      const rows=tursoRows[entity].filter(row=>String(row.id)>after).sort((a,b)=>String(a.id).localeCompare(String(b.id))).slice(0,limit);
      return{rows,...mutateTursoResult({rows,entity,calls})};},close(){calls.closed=true;}};
  const dependencies={env,createD1,createTurso:()=>remote,verifyPair:()=>({ok:!failVerify}),
    loadReport:async name=>name==="cf"?cloudflare:turso,priorUsage:()=>({rowsRead:0,rowsWritten:0,tursoRowsReserved:0}),
    writeOutput:async(name,value)=>{(name==="d1-receipt.json"?receipts:reports).set(name,structuredClone(value));},emit:()=>{},now:()=>new Date(`${today}T15:00:00Z`)};
  return{dependencies,receipts,reports,calls};
}

test("reconciliación integrada valida noticias y fuentes con el cliente libSQL sin rowsRead",async()=>{
  const h=harness(),report=await reconcileNewsTurso(h.dependencies);
  assert.equal(report.match,true);
  assert.deepEqual(report.orphans,{d1:0,turso:0});
  assert.equal(report.turso.rowsReadAvailable,false);
  assert.equal(report.turso.rowsRead,null);
  assert.equal(report.turso.rowsReturned,2);
  assert.equal(report.reportContainsEditorialContent,false);
  assert.equal(h.receipts.get("d1-receipt.json").complete,true);
  assert.equal(h.receipts.get("d1-receipt.json").outcome,"complete");
  assert.equal(h.calls.closed,true);
});

test("la conciliación marca un evento concurrente aunque la cola vuelva a vaciarse",async()=>{
  const h=harness({outbox:[{watermark:8,pending:null},{watermark:9,pending:null}]});
  const report=await reconcileNewsTurso(h.dependencies);
  assert.equal(report.consistency.stable,false);
  assert.equal(report.match,false);
});

test("detecta fuente huérfana en Turso y reporta excedente sin su contenido",async()=>{
  const tursoRows=structuredClone(baseTurso);tursoRows.news_source.push(makeRow("news_source","source:orphan","news:missing"));
  const h=harness({tursoRows}),report=await reconcileNewsTurso(h.dependencies);
  assert.equal(report.orphans.turso,1);
  assert.equal(report.catalogs.news_source.extra,1);
  assert.equal(JSON.stringify(report).includes("https://example.invalid"),false);
});

test("el transporte Turso fallido conserva el recibo D1 medido y sanitiza el error",async()=>{
  const h=harness({failTurso:true});
  await assert.rejects(reconcileNewsTurso(h.dependencies),/synthetic transport details/);
  const receipt=h.receipts.get("d1-receipt.json");
  assert.equal(receipt.complete,true);
  assert.equal(receipt.tursoReadReservation,100);
  assert.equal(receipt.outcome,"failed");
  assert.equal(receipt.failureCode,"NEWS_RECONCILE_FAILED");
});

test("D1 sin metadatos verificables deja recibo incompleto",async()=>{
  const h=harness({failD1:true});
  await assert.rejects(reconcileNewsTurso(h.dependencies),/D1_QUERY_FAILED/);
  const receipt=h.receipts.get("d1-receipt.json");
  assert.equal(receipt.complete,false);
  assert.equal(receipt.failureCode,"D1_QUERY_FAILED");
  assert.equal(receipt.rowsRead,0);
});

test("un rechazo previo a abrir D1 deja recibo válido de consumo cero",async()=>{
  const h=harness();h.dependencies.env.NEWS_RECONCILE_APPROVED="false";
  await assert.rejects(reconcileNewsTurso(h.dependencies),/NEWS_RECONCILE_NOT_AUTHORIZED/);
  const receipt=h.receipts.get("d1-receipt.json");
  assert.equal(receipt.complete,true);
  assert.equal(receipt.requests,0);
  assert.equal(receipt.rowsRead,0);
});

test("la consulta del outbox toma secuencia durable y filtra solo eventos de Noticias",()=>{
  assert.match(NEWS_OUTBOX_WATERMARK_QUERY,/sqlite_sequence/);
  assert.match(NEWS_OUTBOX_WATERMARK_QUERY,/entity_type IN \('news_item','news_source'\)/);
});
