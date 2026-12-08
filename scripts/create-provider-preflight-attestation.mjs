import { readFile, writeFile } from "node:fs/promises";
import { tursoUsageAllowsPreflight } from "./turso-plan.mjs";

const arg = key => { const index=process.argv.indexOf(key); return index<0?"":process.argv[index+1]||""; };
const provider=arg("--provider"), operationId=process.env.OPERATION_ID||"", candidateSha=process.env.CANDIDATE_SHA||"", reportPath=arg("--report"), output=arg("--output");
if(!["cloudflare","turso"].includes(provider)||!reportPath||!output||!/^[A-Za-z0-9:_-]{6,100}$/.test(operationId)||!/^[a-f0-9]{40}$/.test(candidateSha))
  throw new Error("PREFLIGHT_ATTESTATION_ARGUMENTS_INVALID");
if(process.env.GITHUB_SHA&&process.env.GITHUB_SHA!==candidateSha)throw new Error("PREFLIGHT_CANDIDATE_SHA_MISMATCH");
const report=JSON.parse(await readFile(reportPath,"utf8"));
const generatedAt=provider==="cloudflare"?report.generatedAt:report.checkedAt;
if(!Number.isFinite(Date.parse(generatedAt||"")))throw new Error("PREFLIGHT_REPORT_TIMESTAMP_INVALID");
const common={provider,operationId,candidateSha,runId:process.env.GITHUB_RUN_ID||"",runAttempt:Number(process.env.GITHUB_RUN_ATTEMPT||0),
  repository:process.env.GITHUB_REPOSITORY||"",ref:process.env.GITHUB_REF||"",observedAt:new Date(generatedAt).toISOString()};
let attestation;
if(provider==="cloudflare"){
  const priorUsageReservationPrepared=process.env.REQUIRE_CLOUDFLARE_PRIOR_RESERVATION!=="true"||
    process.env.CLOUDFLARE_PRIOR_RESERVATION_SETUP==="success";
  attestation={...common,decision:report.safeToStart===true&&priorUsageReservationPrepared?"allow":"deny",
    safeToStart:report.safeToStart===true,priorUsageReservationPrepared,
    d1Reason:report.d1?.reason||null,d1BudgetOk:report.d1?.ok===true,
    d1LatestActivityAt:report.d1?.latestActivityAt||null,d1ActivityAgeMs:report.d1?.activityAgeMs??null,
    d1UnobservedIntervals:report.d1?.unobservedIntervals??null,
    d1TrailingUnobservedIntervals:report.d1?.trailingUnobservedIntervals??null,d1GapBudgetApplied:report.d1?.gapBudgetApplied===true,
    d1GapReserveRowsRead:report.d1?.gapReserveRowsRead??null,d1GapReserveRowsWritten:report.d1?.gapReserveRowsWritten??null,
    d1PriorRowsRead:report.d1?.policy?.priorRowsRead??null,d1PriorRowsWritten:report.d1?.policy?.priorRowsWritten??null,
    d1MaximumUnobservedGapMs:report.limits?.policy?.d1?.maxUnobservedGapMs??null,
    d1QueryCompletedAt:report.d1?.queryCompletedAt||null, d1Day:report.utcDayStart?.slice(0,10),
    readHeadroom:report.d1?.readHeadroom, writeHeadroom:report.d1?.writeHeadroom,
    runRowsRead:report.d1?.policy?.runRowsRead, runRowsWritten:report.d1?.policy?.runRowsWritten,
    workersBudgetOk:report.workers?.budget?.ok===true,storageStatus:report.d1?.storage?.status||null,sourceSha:report.sourceSha||process.env.GITHUB_SHA||""};
}else{
  const requireMigrationReservation=process.env.REQUIRE_TURSO_MIGRATION_RESERVATION==="true";
  const maxRows=Number(process.env.D1_TURSO_MAX_ROWS),maxBytes=Number(process.env.D1_TURSO_MAX_BYTES);
  const safeReserve=(value,multiplier,add)=> {
    const amount=value*multiplier+add;
    return Number.isSafeInteger(value)&&value>0&&Number.isSafeInteger(amount)?amount:null;
  };
  const expectedReservation={
    rows_read:safeReserve(maxRows,4,1000),
    rows_written:safeReserve(maxRows,2,1000),
    storage_bytes:safeReserve(maxBytes,4,1_000_000),
    bytes_synced:safeReserve(maxBytes,4,1_000_000),
  };
  const migrationReservationPrepared=!requireMigrationReservation||
    process.env.TURSO_MIGRATION_RESERVATION_SETUP==="success";
  const migrationReservationCovered=!requireMigrationReservation||
    Object.entries(expectedReservation).every(([name,minimum])=>minimum!==null&&
      report.metrics?.some(metric=>metric.name===name&&Number.isSafeInteger(metric.reserved)&&metric.reserved>=minimum));
  const allowed=tursoUsageAllowsPreflight(report)&&migrationReservationPrepared&&migrationReservationCovered;
  attestation={...common,decision:allowed?"allow":"deny",organization:report.organization||"",scope:report.scope||"unavailable",
    organizationBudgetEnforced:report.organizationBudgetEnforced===true,plan:report.subscription?.plan||"unknown",
    freePlanConfirmed:report.subscription?.freePlanConfirmed===true,overages:report.subscription?.overages??null,maxPercent:report.maxPercent??null,
    migrationReservationPrepared,migrationReservationCovered,
    metrics:allowed?report.metrics.map(({name,used,reserved,projectedUsed,limit,remaining,percent,projectedPercent})=>
      ({name,used,reserved:reserved??0,projectedUsed:projectedUsed??used,limit,remaining,percent,projectedPercent:projectedPercent??percent})):[]};
}
await writeFile(output,`${JSON.stringify(attestation,null,2)}\n`,{mode:0o600});
console.log(JSON.stringify({provider,decision:attestation.decision,runId:attestation.runId,credentialValueIncluded:false}));
