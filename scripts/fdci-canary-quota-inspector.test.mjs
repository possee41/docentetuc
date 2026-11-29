import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFdciCanaryQuotaInspector, evaluateFdciQuota, FDCI_CANARY_BUDGET as B,
  FDCI_QUOTA_LIMITS as L, FDCI_QUOTA_TARGET as T, observabilityQuotaPolicy } from './fdci-canary-quota-inspector.mjs';

const instant = new Date('2026-11-28T12:00:00.000Z');
const account = value => ({ data:{ viewer:{ accounts:[value] } }, errors:[] });
const responses = () => [
  account({ workersInvocationsAdaptive:[
    {sum:{requests:800,errors:0,subrequests:4},quantiles:{cpuTimeP50:2,cpuTimeP99:8},dimensions:{scriptName:T.worker,datetime:'2026-11-28T11:50:00.000Z',status:'success'}},
    {sum:{requests:20,errors:1,subrequests:0},quantiles:{cpuTimeP50:1,cpuTimeP99:4},dimensions:{scriptName:'other-worker',datetime:'2026-11-28T11:40:00.000Z',status:'success'}},
  ]}),
  account({ d1AnalyticsAdaptiveGroups:[{sum:{rowsRead:1000,rowsWritten:500,readQueries:10,writeQueries:2},dimensions:{databaseId:T.d1Id,date:'2026-11-28'}}]}),
  account({ d1StorageAdaptiveGroups:[{max:{databaseSizeBytes:1_000_000},dimensions:{databaseId:T.d1Id,date:'2026-11-28'}}]}),
  account({ durableObjectsInvocationsAdaptiveGroups:[{sum:{requests:300}}]}),
  account({ durableObjectsPeriodicGroups:[{sum:{cpuTime:5000}}]}),
  account({ durableObjectsStorageGroups:[{max:{storedBytes:4096}}]}),
];
async function withEvidence(fn) { const dir=await mkdtemp(join(tmpdir(),'fdci-quota-'));try{await fn(dir);}finally{await rm(dir,{recursive:true,force:true});} }
function fakeTransport(values, {status=200, partialAt=-1, emptyAt=-1}={}) {
  const calls=[]; let index=0;
  const fetchImpl=async(url,init)=>{
    calls.push({url:String(url),init});
    assert.equal(String(url),'https://api.cloudflare.com/client/v4/graphql');
    assert.equal(init.method,'POST');assert.equal(init.redirect,'manual');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer test-token-never-store');
    let body=values[index++];
    if(index-1===partialAt) body={...body,errors:[{message:'partial result'}]};
    if(index-1===emptyAt) body={data:{viewer:{accounts:null}},errors:[]};
    return new Response(JSON.stringify(body),{status});
  };
  return {fetchImpl,calls};
}

test('queries the documented GraphQL datasets since UTC midnight and returns account/Canary scopes without claiming completeness',async()=>withEvidence(async evidenceDir=>{
  const values=responses();values[0].echo='test-token-never-store';
  const {fetchImpl,calls}=fakeTransport(values);
  const result=await createFdciCanaryQuotaInspector({token:'test-token-never-store',fetchImpl,evidenceDir,clock:()=>instant}).inspect();
  assert.equal(result.timestamp,instant.toISOString());assert.equal(result.periodStartUtc,'2026-11-28T00:00:00.000Z');
  assert.equal(result.periodEndUtc,instant.toISOString());assert.equal(result.status,'INDETERMINADO');
  assert.equal(result.observed.workersRequests,820);assert.equal(result.observed.workerCpuP99MaxBucketRaw,8);
  assert.equal(result.observed.d1RowsRead,1000);assert.equal(result.observed.d1RowsWritten,500);
  assert.equal(result.observed.d1StorageBytes,1_000_000);assert.equal(result.observed.doRequests,300);
  assert.equal(result.observed.canary.workerRequests,800);assert.equal(result.observed.canary.d1RowsRead,1000);
  assert.equal(result.observed.canary.do,null);assert.equal(result.workerCpuInvocationLimitComparison,'INDETERMINADO');
  assert.ok(result.missing.includes('doDurationGbSeconds'));assert.ok(result.missing.includes('doSqliteRowsRead'));
  assert.ok(result.missing.includes('observabilityEvents'));assert.equal(result.observability.status,'manual-required');
  assert.deepEqual({unit:result.observability.unit,field:result.observability.field,limit:result.observability.limit},
    {unit:'events',field:'observabilityEventsRemaining',limit:200_000});
  assert.equal(result.budget.estimatedTotal.publicMeasurementGets,2);assert.equal(result.budget.restorationReserve.workerRequests,5);
  assert.equal(calls.length,6);assert.ok(calls[0].init.body.includes('2026-11-28T00:00:00.000Z'));
  assert.ok(calls[1].init.body.includes('rowsRead rowsWritten'));
  const files=await readdir(evidenceDir);assert.equal(files.length,6);
  const archived=(await Promise.all(files.map(file=>readFile(join(evidenceDir,file),'utf8')))).join('');
  assert.equal(archived.includes('test-token-never-store'),false);assert.equal(archived.includes('authorization'),false);
  assert.equal(result.metrics.doSqliteRowsRead.limit,L.durableObjects.sqliteRowsReadPerUtcDay);
  assert.equal(result.metrics.observabilityEvents.status,'INDETERMINADO');
}));

test('returns INDETERMINADO rather than treating absent datasets or zero-result responses as zero usage',async()=>withEvidence(async evidenceDir=>{
  const {fetchImpl}=fakeTransport([account({workersInvocationsAdaptive:[]}),...responses().slice(1)]);
  const result=await createFdciCanaryQuotaInspector({token:'test-token-never-store',fetchImpl,evidenceDir,clock:()=>instant}).inspect();
  assert.equal(result.status,'INDETERMINADO');assert.equal(result.observed.workersRequests,null);
  assert.ok(result.missing.includes('workers'));
}));

test('rejects HTTP auth failures, GraphQL errors and partial account data',async()=>withEvidence(async evidenceDir=>{
  for (const scenario of [{status:401},{status:403},{partialAt:2},{emptyAt:0}]) {
    const {fetchImpl}=fakeTransport(responses(),scenario);
    await assert.rejects(createFdciCanaryQuotaInspector({token:'test-token-never-store',fetchImpl,evidenceDir,clock:()=>instant}).inspect());
  }
}));

test('selects the event and byte allowances on the exact UTC tariff transition',async()=>{
  const before=evaluateFdciQuota({observed:{},now:new Date('2026-11-30T23:59:59.000Z')});
  const after=evaluateFdciQuota({observed:{},now:new Date('2026-12-01T00:00:00.000Z')});
  assert.equal(before.periodStartUtc,'2026-11-30T00:00:00.000Z');
  assert.deepEqual(observabilityQuotaPolicy(new Date('2026-11-30T00:00:00.000Z')),
    {unit:'events',field:'observabilityEventsRemaining',metric:'observabilityEvents',limit:200_000,
      planned:B.estimatedTotal.workerRequests,safetyReserve:40_000,minimumRemaining:40_026,startsAt:'2026-12-01T00:00:00.000Z'});
  assert.equal(before.requiredManual.some(value=>value.includes('200000')),true);
  assert.equal(before.requiredManual.some(value=>value.includes('500000000')),false);
  assert.equal(before.observability.field,'observabilityEventsRemaining');
  assert.equal(after.periodStartUtc,'2026-12-01T00:00:00.000Z');
  assert.equal(after.observability.field,'observabilityBytesRemaining');
  assert.equal(after.requiredManual.some(value=>value.includes('500000000')),true);
  assert.deepEqual(observabilityQuotaPolicy(new Date('2026-12-01T00:00:00.000Z')),
    {unit:'bytes',field:'observabilityBytesRemaining',metric:'observabilityIngestionBytes',limit:500_000_000,
      planned:0,safetyReserve:100_000_000,minimumRemaining:100_000_000,startsAt:'2026-12-01T00:00:00.000Z'});
  await withEvidence(async evidenceDir=>{
    const {fetchImpl}=fakeTransport(responses());
    const report=await createFdciCanaryQuotaInspector({token:'test-token-never-store',fetchImpl,evidenceDir,
      clock:()=>new Date('2026-12-01T00:00:00.000Z')}).inspect();
    assert.equal(report.observability.status,'manual-required');
    assert.equal(report.observability.unit,'bytes');
  });
});

test('distinguishes sufficient quota margin, inadequate headroom and restoration-reserve shortfall',()=>{
  const observed={workersRequests:100,d1RowsRead:1000,d1RowsWritten:500,doRequests:200,
    doDurationGbSeconds:100,d1StorageBytes:1_000_000,doStorageBytes:2_000_000,
    restorationD1RowsRead:100,restorationD1RowsWritten:152,plannedDoDurationGbSeconds:100,
    restorationDoDurationGbSeconds:10,plannedD1StorageBytes:0,restorationD1StorageBytes:0,
    plannedDoStorageBytes:0,restorationDoStorageBytes:0};
  const sufficient=evaluateFdciQuota({observed,freshness:'verified',now:instant});
  assert.equal(sufficient.metrics.d1RowsRead.status,'APTO');assert.equal(sufficient.metrics.doRequests.status,'APTO');
  const quotaShort=evaluateFdciQuota({observed:{...observed,d1RowsWritten:99_000},freshness:'verified',now:instant});
  assert.equal(quotaShort.metrics.d1RowsWritten.status,'NO_APTO');assert.equal(quotaShort.status,'NO_APTO');
  const reserveShort=evaluateFdciQuota({observed:{...observed,restorationD1RowsRead:4_100_000},freshness:'verified',now:instant});
  assert.equal(reserveShort.metrics.d1RowsRead.status,'NO_APTO');
  assert.equal(L.workers.cpuMsPerInvocation,10);assert.equal(B.estimatedTotal.publicMeasurementGets,2);
  assert.equal(B.estimatedTotal.d1ApiCalls,B.workBeforeRestoration.d1ApiCallsEstimated+B.restorationReserve.d1ApiCallsMinimum);
  assert.equal(B.estimatedTotal.d1RowsRead,B.workBeforeRestoration.d1RowsReadEstimated+B.restorationReserve.d1RowsRead);
  assert.equal(B.estimatedTotal.d1RowsWritten,B.workBeforeRestoration.d1RowsWrittenEstimated+B.restorationReserve.d1RowsWritten);
  assert.equal(B.restorationReserve.d1ApiCallsMinimum,66);
  assert.equal(B.restorationReserve.d1DdlOperations,8);
});

test('fails closed if evidence cannot be written',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'fdci-quota-error-'));const file=join(dir,'file');await writeFile(file,'x');
  try {const {fetchImpl}=fakeTransport(responses());await assert.rejects(createFdciCanaryQuotaInspector({token:'test-token-never-store',fetchImpl,evidenceDir:file,clock:()=>instant}).inspect(),/evidence could not be saved/);}
  finally {await rm(dir,{recursive:true,force:true});}
});
