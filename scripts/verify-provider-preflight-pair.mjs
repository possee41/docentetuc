import { readFile } from "node:fs/promises";
import { D1_FREE_LIMITS } from "./check-d1-free-budget.mjs";

const validSha=value=>typeof value==="string"&&/^[a-f0-9]{40}$/.test(value);
const parseDate=value=>Number.isFinite(Date.parse(value||""))?Date.parse(value):NaN;
export function verifyProviderPreflightPair({cloudflare,turso,operationId,candidateSha,runId,repository,ref,now=Date.now(),maxAgeMs=10*60_000,
  expectedD1RunRowsRead}){
  const failures=[];
  if(!/^[A-Za-z0-9:_-]{6,100}$/.test(operationId||"")||!validSha(candidateSha)||!/^\d{1,20}$/.test(String(runId||"")))failures.push("OPERATION_IDENTITY_INVALID");
  for(const [provider,item] of [["cloudflare",cloudflare],["turso",turso]]){
    if(!item||item.provider!==provider) {failures.push(`${provider.toUpperCase()}_ATTESTATION_MISSING`);continue;}
    if(item.operationId!==operationId||item.candidateSha!==candidateSha||String(item.runId)!==String(runId)||item.repository!==repository||item.ref!==ref)
      failures.push(`${provider.toUpperCase()}_ATTESTATION_MISMATCH`);
    const observed=parseDate(item.observedAt),age=now-observed;
    if(!Number.isFinite(observed)||age< -30_000||age>maxAgeMs)failures.push(`${provider.toUpperCase()}_ATTESTATION_STALE`);
    if(item.decision!=="allow")failures.push(`${provider.toUpperCase()}_GUARD_DENIED`);
  }
  if(cloudflare?.safeToStart!==true||cloudflare?.d1BudgetOk!==true||cloudflare?.workersBudgetOk!==true||cloudflare?.storageStatus!=="OK"||
    cloudflare?.d1GapBudgetApplied!==true||!Number.isSafeInteger(cloudflare?.d1UnobservedIntervals)||cloudflare.d1UnobservedIntervals<0||
    !Number.isSafeInteger(cloudflare?.d1TrailingUnobservedIntervals)||cloudflare.d1TrailingUnobservedIntervals<0||
    cloudflare.d1TrailingUnobservedIntervals>cloudflare.d1UnobservedIntervals||
    !Number.isSafeInteger(cloudflare?.d1GapReserveRowsRead)||cloudflare.d1GapReserveRowsRead<0||
     !Number.isSafeInteger(cloudflare?.d1GapReserveRowsWritten)||cloudflare.d1GapReserveRowsWritten<0||
     cloudflare.d1GapReserveRowsRead<cloudflare.d1UnobservedIntervals*Math.ceil(D1_FREE_LIMITS.rowsRead/96)||
     cloudflare.d1GapReserveRowsWritten<cloudflare.d1UnobservedIntervals*Math.ceil(D1_FREE_LIMITS.rowsWritten/96)||
     !Number.isSafeInteger(cloudflare?.runRowsRead)||cloudflare.runRowsRead<=0||
     !Number.isSafeInteger(cloudflare?.readHeadroom)||cloudflare.readHeadroom<=0||
     expectedD1RunRowsRead!==undefined&&(!Number.isSafeInteger(expectedD1RunRowsRead)||expectedD1RunRowsRead<=0||
       cloudflare.runRowsRead!==expectedD1RunRowsRead)||
     !Number.isFinite(cloudflare?.d1MaximumUnobservedGapMs)||cloudflare.d1MaximumUnobservedGapMs<=0||
    cloudflare.d1TrailingUnobservedIntervals*15*60_000>cloudflare.d1MaximumUnobservedGapMs||
    !Number.isFinite(parseDate(cloudflare?.d1QueryCompletedAt))||
    now-parseDate(cloudflare?.d1QueryCompletedAt)>maxAgeMs||now-parseDate(cloudflare?.d1QueryCompletedAt)<-30_000)
     failures.push(expectedD1RunRowsRead!==undefined&&cloudflare?.runRowsRead!==expectedD1RunRowsRead
       ?"CLOUDFLARE_RUN_RESERVATION_INVALID":"CLOUDFLARE_BUDGET_INVALID");
  if(turso?.organization!=="possee41"||turso?.scope!=="organization"||turso?.organizationBudgetEnforced!==true||
    turso?.freePlanConfirmed!==true||!(["free","starter"].includes(String(turso?.plan||"").toLowerCase()))||turso?.overages!==false||
    !Array.isArray(turso?.metrics)||turso.metrics.length!==4||turso.metrics.some(metric=>
      !Number.isFinite(Number(metric.projectedPercent??metric.percent))||Number(metric.projectedPercent??metric.percent)>=Number(turso.maxPercent||75)))
    failures.push("TURSO_BUDGET_INVALID");
  return {ok:failures.length===0,operationId,candidateSha,runId:String(runId),repository,ref,checkedAt:new Date(now).toISOString(),failures};
}

if(process.argv[1]?.endsWith("verify-provider-preflight-pair.mjs")){
  const arg=key=>{const index=process.argv.indexOf(key);return index<0?"":process.argv[index+1]||"";};
  try{
    const [cloudflare,turso]=await Promise.all([arg("--cloudflare"),arg("--turso")].map(async path=>JSON.parse(await readFile(path,"utf8"))));
    const result=verifyProviderPreflightPair({cloudflare,turso,operationId:process.env.OPERATION_ID,candidateSha:process.env.CANDIDATE_SHA,
      runId:process.env.GITHUB_RUN_ID,repository:process.env.GITHUB_REPOSITORY,ref:process.env.GITHUB_REF,
      expectedD1RunRowsRead:process.env.EXPECTED_D1_RUN_ROWS_READ===undefined?undefined:Number(process.env.EXPECTED_D1_RUN_ROWS_READ)});
    console.log(JSON.stringify(result));if(!result.ok)process.exitCode=1;
  }catch(error){console.error(/^[A-Z0-9_:-]{1,100}$/.test(error?.message||"")?error.message:"PREFLIGHT_PAIR_INVALID");process.exitCode=2;}
}
