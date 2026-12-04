import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createClient } from "@libsql/client";
import { createD1Rest } from "./d1-rest.mjs";
import { forwardNewsWindow } from "../workers/turso-catalog-transfer.mjs";
import { verifyProviderPreflightPair } from "./verify-provider-preflight-pair.mjs";
import { priorD1Usage } from "./news-d1-usage-ledger.mjs";
import { compareNewsRows, countNewsSourceOrphans, newsReconcileBudgets, NEWS_OUTBOX_WATERMARK_QUERY } from "./news-reconcile-policy.mjs";

const env=process.env, pageSize=100, maxRows=50_000, maxD1WindowReads=300;
const definitions={news_item:{table:"news_items",key:"id",columns:"id origin_publication_id status editorial_title editorial_summary editorial_body topic relevance featured valid_from valid_until published_at replaced_by_news_id hero_image_url hero_image_alt hero_image_credit hero_image_source_url hero_image_rights_note hero_image_rights_url created_at updated_at".split(" ")},
  news_source:{table:"news_sources",key:"id",columns:"id news_item_id publication_id source_name source_title url normalized_url source_type is_primary position source_published_at created_at".split(" ")}};
const fail=code=>{throw new Error(code)};
if(env.GITHUB_REPOSITORY!=="possee41/docentetuc"||env.GITHUB_REF!=="refs/heads/candidate/turso-stage7-consolidated-20261202"||
  !/^[a-f0-9]{40}$/.test(env.CANDIDATE_SHA||"")||env.GITHUB_SHA!==env.CANDIDATE_SHA||
  env.TURSO_NEWS_CANARY_REVIEWED_SHA!==env.CANDIDATE_SHA||env.NEWS_RECONCILE_APPROVED!=="true")fail("NEWS_RECONCILE_NOT_AUTHORIZED");
if(!env.CLOUDFLARE_PREFLIGHT_REPORT||!env.TURSO_PREFLIGHT_REPORT)fail("NEWS_RECONCILE_PREFLIGHT_REQUIRED");
const [cloudflare,turso]=await Promise.all([env.CLOUDFLARE_PREFLIGHT_REPORT,env.TURSO_PREFLIGHT_REPORT].map(async path=>JSON.parse(await readFile(path,"utf8"))));
const operationId=env.NEWS_RECONCILE_OPERATION_ID||"";
if(operationId!=="news-catalog-reconcile-v1")fail("NEWS_RECONCILE_INPUT_INVALID");
const pair=verifyProviderPreflightPair({cloudflare,turso,operationId,candidateSha:env.CANDIDATE_SHA,
  runId:env.GITHUB_RUN_ID,repository:env.GITHUB_REPOSITORY,ref:env.GITHUB_REF});
if(!pair.ok)fail("NEWS_RECONCILE_PREFLIGHT_DENIED");
const day=new Date().toISOString().slice(0,10);
if(cloudflare.d1Day!==day||env.GITHUB_RUN_ATTEMPT!=="1")fail("NEWS_RECONCILE_DAY_INVALID");
const previous=priorD1Usage({runId:env.GITHUB_RUN_ID,day});
if(previous.rowsRead>=cloudflare.readHeadroom||previous.rowsWritten>=cloudflare.writeHeadroom)fail("NEWS_RECONCILE_CUMULATIVE_BUDGET");
const budgets=newsReconcileBudgets(cloudflare,turso,previous);
for(const key of ["D1_READ_TOKEN","D1_ACCOUNT_ID","D1_DATABASE_ID","TURSO_DATABASE_URL","TURSO_READ_AUTH_TOKEN"])
  if(!env[key])fail("NEWS_RECONCILE_CONFIGURATION_MISSING");

const d1=createD1Rest({accountId:env.D1_ACCOUNT_ID,databaseId:env.D1_DATABASE_ID,token:env.D1_READ_TOKEN,maxRequests:1000,
  checkBudget:metrics=>{if(metrics.rowsRead>budgets.d1Reads||metrics.rowsWritten!==0||
    !verifyProviderPreflightPair({cloudflare,turso,operationId,candidateSha:env.CANDIDATE_SHA,runId:env.GITHUB_RUN_ID,
      repository:env.GITHUB_REPOSITORY,ref:env.GITHUB_REF}).ok)fail("NEWS_RECONCILE_D1_BUDGET");}});
const remote=createClient({url:env.TURSO_DATABASE_URL,authToken:env.TURSO_READ_AUTH_TOKEN});
const d1ScanLimit=budgets.d1Reads-4;
const sha=row=>createHash("sha256").update(JSON.stringify(row)).digest("hex");

const report={schemaVersion:1,operationId,candidateSha:env.CANDIDATE_SHA,readOnly:true,
  d1:{requests:0,rowsRead:0,rowsWritten:0},turso:{queries:0,rowsRead:0},catalogs:{}};
try{
  const outboxQuery=NEWS_OUTBOX_WATERMARK_QUERY;
  const outboxStart=await d1.prepare(outboxQuery).bind().first();
  if(!outboxStart||outboxStart.pending!==null)fail("NEWS_RECONCILE_OUTBOX_NOT_DRAINED");
  const rows={},sourceParentIds=[];
  for(const [entity,definition] of Object.entries(definitions)){
    const d1Rows=new Map();let cursor="",done=false;
    while(!done){
      if(d1.metrics().rowsRead+maxD1WindowReads>d1ScanLimit)fail("NEWS_RECONCILE_D1_BUDGET");
      const query=forwardNewsWindow(entity,cursor,pageSize),page=await d1.prepare(query.sql).bind(...query.args).all();
      for(const result of page.results){
        cursor="rowid:"+result.scan_position;
        if(result.id!==null){const row=Object.fromEntries(definition.columns.map(column=>[column,result[column]??null]));d1Rows.set(String(row[definition.key]),sha(row));}
      }
      if(page.results.length<pageSize)done=true;
      if(d1Rows.size>maxRows)fail("NEWS_RECONCILE_ROW_LIMIT");
    }
    const tursoRows=new Map();let after="";
    while(true){
      if(report.turso.rowsRead+pageSize>budgets.tursoReads)fail("NEWS_RECONCILE_TURSO_BUDGET");
      const result=await remote.execute({sql:`SELECT ${definition.columns.join(",")} FROM ${definition.table} WHERE id>? ORDER BY id LIMIT ?`,args:[after,pageSize]});
      if(!Number.isSafeInteger(result.rowsRead)||result.rowsRead<0)fail("NEWS_RECONCILE_TURSO_METRICS_MISSING");
      report.turso.queries++;report.turso.rowsRead+=result.rowsRead;
      if(report.turso.rowsRead>budgets.tursoReads)fail("NEWS_RECONCILE_TURSO_BUDGET");
      for(const row of result.rows){after=String(row[definition.key]);tursoRows.set(after,sha(Object.fromEntries(definition.columns.map(column=>[column,row[column]??null]))));
        if(entity==="news_source")sourceParentIds.push(String(row.news_item_id));}
      if(result.rows.length<pageSize)break;
      if(tursoRows.size>maxRows)fail("NEWS_RECONCILE_ROW_LIMIT");
    }
    const {missing,extra,contentHashMismatches}=compareNewsRows(d1Rows,tursoRows);
    rows[entity]=new Set(tursoRows.keys());
    report.catalogs[entity]={d1Count:d1Rows.size,tursoCount:tursoRows.size,missing:missing.length,extra:extra.length,contentHashMismatches:contentHashMismatches.length,
      d1SetSha256:sha([...d1Rows.keys()].sort()),tursoSetSha256:sha([...tursoRows.keys()].sort()),d1ContentSha256:sha([...d1Rows].sort(([a],[b])=>a.localeCompare(b))),
      tursoContentSha256:sha([...tursoRows].sort(([a],[b])=>a.localeCompare(b)))};
  }
  report.orphans={d1:0,turso:countNewsSourceOrphans(sourceParentIds,rows.news_item)};
  const outboxEnd=await d1.prepare(outboxQuery).bind().first();
  report.consistency={outboxWatermarkStart:Number(outboxStart.watermark),outboxWatermarkEnd:Number(outboxEnd?.watermark),
    pendingAtStart:false,pendingAtEnd:outboxEnd?.pending!==null,stable:!!outboxEnd&&outboxEnd.pending===null&&
      Number(outboxStart.watermark)===Number(outboxEnd.watermark)};
  report.d1={...d1.metrics()};
  report.match=report.consistency.stable&&Object.values(report.catalogs).every(item=>item.missing===0&&item.extra===0&&item.contentHashMismatches===0)&&report.orphans.turso===0;
  report.reportContainsEditorialContent=false;
  console.log(JSON.stringify(report));
  await writeFile("news-reconciliation-report.json",JSON.stringify(report,null,2));
}finally{report.d1={...d1.metrics()};remote.close();await writeFile("d1-receipt.json",JSON.stringify({runId:env.GITHUB_RUN_ID,day,complete:true,...d1.metrics()}));}
