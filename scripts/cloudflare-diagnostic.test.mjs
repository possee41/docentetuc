import test from "node:test";
import assert from "node:assert/strict";
import { createCloudflareUsageReport } from "./cloudflare-resource-analytics-report.mjs";
import { priorD1Usage } from "./news-d1-usage-ledger.mjs";
import { join } from "node:path";
import { writeFileSync } from "node:fs";

const now = Date.parse("2026-12-04T00:14:00Z");
const group = {sum:{rowsRead:15,rowsWritten:3},dimensions:{databaseId:"prod",datetimeFifteenMinutes:"2026-12-04T00:00:00Z"}};
for (const [label, data, expected] of [
  ["empty", [], "ANALYTICS_NO_DATA"], ["missing field", undefined, "ANALYTICS_INVALID"],
  ["missing rows", [{...group,sum:{rowsRead:2}}], "ANALYTICS_INVALID"], ["available",[group],undefined],
  ["delayed",[group],"ANALYTICS_GAP_TOO_LARGE"]
]) test("independent account diagnostics with "+label, async () => {
  const clock = label === "delayed" ? now + 7*3600000 : now;
  const report = await createCloudflareUsageReport({token:"synthetic", now:clock, diagnostic:true, fetcher:async (_url,init) => {
    const {query,variables} = JSON.parse(init.body);
    assert.equal(init.method,"POST");
    assert.match(query,/^\s*query\b/);
    assert.doesNotMatch(query,/\bmutation\b/i);
    let root;
    if (query.includes("workersInvocationsAdaptive")) root = {workersInvocationsAdaptive:[{dimensions:{datetime:new Date(clock).toISOString(),scriptName:"fixture"},sum:{requests:1,errors:0,subrequests:0}}]};
    else if (query.includes("d1StorageAdaptiveGroups")) root = {d1StorageAdaptiveGroups:[{dimensions:{databaseId:"prod",date:"2026-12-04"},max:{databaseSizeBytes:100}}]};
    else if (query.includes("durableObjects")) root = {durableObjectsInvocationsAdaptiveGroups:[],durableObjectsPeriodicGroups:[]};
    else root = {d1AnalyticsAdaptiveGroups:variables.until ? data : []};
    return Response.json({data:{viewer:{accounts:[root]}}});
  }});
  assert.equal(report.d1.reason,expected);
  assert.equal(report.safeToStart,!expected);
  assert.equal(report.d1.storage.totalBytes,100);
  assert.equal(report.workers.usage.requests,1);
  assert.equal(report.diagnostics.accountDay.totals,null);
  if (label === "empty") assert.equal(report.d1.rowsRead,null);
});

test("successful prior transfers charge actual physical rows and missing receipts block", () => {
  const day="2026-12-04", runs=[1,2,3].map(id=>({id,created_at:day+"T01:00:00Z",updated_at:day+"T02:00:00Z",status:"completed",run_attempt:1}));
  let lost=false;
  const gh=args=>{
    if (args[0]==="run") {
      if(lost) throw Error("receipt missing");
      writeFileSync(join(args.at(-1),"d1-receipt.json"),JSON.stringify({day,runId:args[2],complete:true,rowsRead:700,rowsWritten:20}));
      return "";
    }
    return JSON.stringify(args[1].includes("/jobs?") ? {total_count:1,jobs:[{name:"transfer-page",steps:[{name:"Copy one resumable public News page",conclusion:"success"}]}]} : {total_count:3,workflow_runs:runs});
  };
  assert.deepEqual(priorD1Usage({day,runId:"3",gh}),{rowsRead:1400,rowsWritten:40,tursoRowsReserved:0,
    tursoRowsReadReserved:0,tursoStorageBytesReserved:0,tursoBytesSyncedReserved:0});
  lost=true;
  assert.throws(()=>priorD1Usage({day,runId:"3",gh}),/D1_OPERATION_COST_UNKNOWN/);
});

test("cancelled rerun with no copy step does not block prior D1 usage", () => {
  const day="2026-12-04", runs=[
    {id:2,created_at:day+"T01:00:00Z",updated_at:day+"T02:00:00Z",status:"completed",run_attempt:2},
    {id:3,created_at:day+"T01:00:00Z",updated_at:day+"T02:00:00Z",status:"completed",run_attempt:1},
  ];
  const gh=args=>JSON.stringify(args[1].includes("/runs?")
    ? {total_count:2,workflow_runs:runs}
    : {total_count:1,jobs:[{name:"transfer-page",conclusion:"cancelled",steps:[]}]});
  assert.deepEqual(priorD1Usage({day,runId:"3",gh}),{rowsRead:0,rowsWritten:0,tursoRowsReserved:0,
    tursoRowsReadReserved:0,tursoStorageBytesReserved:0,tursoBytesSyncedReserved:0});
});

test("cancelled copy step remains cost-unknown and blocks", () => {
  const day="2026-12-04", runs=[
    {id:2,created_at:day+"T01:00:00Z",updated_at:day+"T02:00:00Z",status:"completed",run_attempt:1},
    {id:3,created_at:day+"T01:00:00Z",updated_at:day+"T02:00:00Z",status:"completed",run_attempt:1},
  ];
  const gh=args=>JSON.stringify(args[1].includes("/runs?")
    ? {total_count:2,workflow_runs:runs}
    : {total_count:1,jobs:[{name:"transfer-page",conclusion:"cancelled",steps:[
      {name:"Copy one resumable public News page",conclusion:"cancelled"},
    ]}]});
  assert.throws(()=>priorD1Usage({day,runId:"3",gh}),/D1_OPERATION_COST_UNKNOWN/);
});
