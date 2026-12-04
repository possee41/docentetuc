import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createClient } from "@libsql/client";
import { createD1Rest } from "./d1-rest.mjs";
import { forwardNewsWindow } from "../workers/turso-catalog-transfer.mjs";
import { verifyProviderPreflightPair } from "./verify-provider-preflight-pair.mjs";
import { priorD1Usage } from "./news-d1-usage-ledger.mjs";
import { compareNewsRows, countNewsSourceOrphans, newsReconcileBudgets, NEWS_OUTBOX_WATERMARK_QUERY } from "./news-reconcile-policy.mjs";

export const NEWS_RECONCILE_DEFINITIONS={news_item:{table:"news_items",key:"id",columns:"id origin_publication_id status editorial_title editorial_summary editorial_body topic relevance featured valid_from valid_until published_at replaced_by_news_id hero_image_url hero_image_alt hero_image_credit hero_image_source_url hero_image_rights_note hero_image_rights_url created_at updated_at".split(" ")},
  news_source:{table:"news_sources",key:"id",columns:"id news_item_id publication_id source_name source_title url normalized_url source_type is_primary position source_published_at created_at".split(" ")}};

const fail=code=>{throw new Error(code)};
const safeCode=error=>/^[A-Z0-9_:-]{1,100}$/.test(error?.message||"")?error.message:"NEWS_RECONCILE_FAILED";

export async function reconcileNewsTurso({env=process.env,createD1=createD1Rest,createTurso=createClient,
  verifyPair=verifyProviderPreflightPair,loadReport=async path=>JSON.parse(await readFile(path,"utf8")),
  writeOutput=async(path,value)=>writeFile(path,JSON.stringify(value,null,2)),priorUsage=priorD1Usage,
  emit=()=>{},now=()=>new Date()}={}){
  const pageSize=100,maxRows=50_000,maxD1WindowReads=300,operationId=env.NEWS_RECONCILE_OPERATION_ID||"",day=now().toISOString().slice(0,10);
  const report={schemaVersion:1,operationId,candidateSha:env.CANDIDATE_SHA,readOnly:true,
    d1:{requests:0,rowsRead:0,rowsWritten:0},
    turso:{queries:0,rowsReturned:0,rowsRead:null,rowsReadAvailable:false,readReservation:0},catalogs:{}};
  let d1,remote,reconciliationComplete=false,failureCode=null;
  try{
    if(env.GITHUB_REPOSITORY!=="possee41/docentetuc"||env.GITHUB_REF!=="refs/heads/candidate/turso-stage7-consolidated-20261202"||
      !/^[a-f0-9]{40}$/.test(env.CANDIDATE_SHA||"")||env.GITHUB_SHA!==env.CANDIDATE_SHA||
      env.TURSO_NEWS_CANARY_REVIEWED_SHA!==env.CANDIDATE_SHA||env.NEWS_RECONCILE_APPROVED!=="true")fail("NEWS_RECONCILE_NOT_AUTHORIZED");
    if(!env.CLOUDFLARE_PREFLIGHT_REPORT||!env.TURSO_PREFLIGHT_REPORT)fail("NEWS_RECONCILE_PREFLIGHT_REQUIRED");
    const [cloudflare,turso]=await Promise.all([env.CLOUDFLARE_PREFLIGHT_REPORT,env.TURSO_PREFLIGHT_REPORT].map(loadReport));
    if(operationId!=="news-catalog-reconcile-v1")fail("NEWS_RECONCILE_INPUT_INVALID");
    const identity={operationId,candidateSha:env.CANDIDATE_SHA,runId:env.GITHUB_RUN_ID,repository:env.GITHUB_REPOSITORY,ref:env.GITHUB_REF};
    if(!verifyPair({cloudflare,turso,...identity}).ok)fail("NEWS_RECONCILE_PREFLIGHT_DENIED");
    if(cloudflare.d1Day!==day||env.GITHUB_RUN_ATTEMPT!=="1")fail("NEWS_RECONCILE_DAY_INVALID");
    const previous=priorUsage({runId:env.GITHUB_RUN_ID,day});
    if(previous.rowsRead>=cloudflare.readHeadroom||previous.rowsWritten>=cloudflare.writeHeadroom)fail("NEWS_RECONCILE_CUMULATIVE_BUDGET");
    const budgets=newsReconcileBudgets(cloudflare,turso,previous);
    for(const key of ["D1_READ_TOKEN","D1_ACCOUNT_ID","D1_DATABASE_ID","TURSO_DATABASE_URL","TURSO_READ_AUTH_TOKEN"])
      if(!env[key])fail("NEWS_RECONCILE_CONFIGURATION_MISSING");
    const checkPairedBudget=()=>{if(!verifyPair({cloudflare,turso,...identity}).ok)fail("NEWS_RECONCILE_PREFLIGHT_EXPIRED");};
    const d1ScanLimit=budgets.d1Reads-4,sha=row=>createHash("sha256").update(JSON.stringify(row)).digest("hex");
    d1=createD1({accountId:env.D1_ACCOUNT_ID,databaseId:env.D1_DATABASE_ID,token:env.D1_READ_TOKEN,maxRequests:1000,
      checkBudget:metrics=>{if(metrics.rowsRead>budgets.d1Reads||metrics.rowsWritten!==0)fail("NEWS_RECONCILE_D1_BUDGET");checkPairedBudget();}});
    remote=createTurso({url:env.TURSO_DATABASE_URL,authToken:env.TURSO_READ_AUTH_TOKEN});
    const outboxStart=await d1.prepare(NEWS_OUTBOX_WATERMARK_QUERY).bind().first();
    if(!outboxStart||outboxStart.pending!==null)fail("NEWS_RECONCILE_OUTBOX_NOT_DRAINED");
    const rows={},sourceParents=[];
    for(const [entity,definition] of Object.entries(NEWS_RECONCILE_DEFINITIONS)){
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
        if(report.turso.readReservation+pageSize>budgets.tursoReads)fail("NEWS_RECONCILE_TURSO_BUDGET");
        report.turso.readReservation+=pageSize;
        const result=await remote.execute({sql:`SELECT ${definition.columns.join(",")} FROM ${definition.table} WHERE id>? ORDER BY id LIMIT ?`,args:[after,pageSize]});
        if(!Array.isArray(result?.rows)||result.rows.length>pageSize)fail("NEWS_RECONCILE_TURSO_RESPONSE_INVALID");
        report.turso.queries++;report.turso.rowsReturned+=result.rows.length;
        for(const row of result.rows){
          after=String(row[definition.key]);
          tursoRows.set(after,sha(Object.fromEntries(definition.columns.map(column=>[column,row[column]??null]))));
          if(entity==="news_source")sourceParents.push({news_item_id:String(row.news_item_id)});
        }
        if(result.rows.length<pageSize)break;
        if(tursoRows.size>maxRows)fail("NEWS_RECONCILE_ROW_LIMIT");
      }
      const {missing,extra,contentHashMismatches}=compareNewsRows(d1Rows,tursoRows);
      rows[entity]=new Set(tursoRows.keys());
      report.catalogs[entity]={d1Count:d1Rows.size,tursoCount:tursoRows.size,missing:missing.length,extra:extra.length,contentHashMismatches:contentHashMismatches.length,
        d1SetSha256:sha([...d1Rows.keys()].sort()),tursoSetSha256:sha([...tursoRows.keys()].sort()),d1ContentSha256:sha([...d1Rows].sort(([a],[b])=>a.localeCompare(b))),
        tursoContentSha256:sha([...tursoRows].sort(([a],[b])=>a.localeCompare(b)))};
    }
    report.orphans={d1:0,turso:countNewsSourceOrphans(sourceParents,rows.news_item)};
    const outboxEnd=await d1.prepare(NEWS_OUTBOX_WATERMARK_QUERY).bind().first();
    report.consistency={outboxWatermarkStart:Number(outboxStart.watermark),outboxWatermarkEnd:Number(outboxEnd?.watermark),
      pendingAtStart:false,pendingAtEnd:outboxEnd?.pending!==null,stable:!!outboxEnd&&outboxEnd.pending===null&&Number(outboxStart.watermark)===Number(outboxEnd.watermark)};
    report.d1={...d1.metrics()};
    report.match=report.consistency.stable&&Object.values(report.catalogs).every(item=>item.missing===0&&item.extra===0&&item.contentHashMismatches===0)&&report.orphans.turso===0;
    report.reportContainsEditorialContent=false;
    await writeOutput("news-reconciliation-report.json",report);
    emit(JSON.stringify(report));
    reconciliationComplete=true;
    return report;
  }catch(error){failureCode=safeCode(error);throw error;}
  finally{
    const d1Metrics=d1?.metrics()||{requests:0,rowsRead:0,rowsWritten:0};
    report.d1={...d1Metrics};
    try{remote?.close();}catch{}
    const meteringComplete=d1?d1.metricsAreComplete():true;
    await writeOutput("d1-receipt.json",{runId:env.GITHUB_RUN_ID||"unknown",day,complete:meteringComplete,
      outcome:reconciliationComplete?"complete":"failed",
      ...(failureCode?{failureCode}:{}),tursoRowsReadAvailable:false,tursoReadReservation:report.turso.readReservation,...d1Metrics});
  }
}
