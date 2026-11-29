import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runFdciCanaryExperiment, EXPERIMENT_CONFIRMATION, parseExperimentInput } from './fdci-canary-experiment.mjs';
import { CANARY_DO_TARGET, createCanaryDoInspector } from './public-snapshot-canary-do-inspector.mjs';
import { captureCanaryBaseline, canaryMigrationStatements, runCanarySql, splitSql } from './public-snapshot-canary-db.mjs';

const require=createRequire(import.meta.url);
const {Miniflare}=require('../node_modules/.pnpm/miniflare@4.20260515.0/node_modules/miniflare');
const {readFile}=await import('node:fs/promises');
const config=JSON.parse(await readFile('wrangler.1.2-public-snapshot-canary.jsonc','utf8'));
const databaseIdentity={database_name:'docentetuc-sources-canary-1-2',database_id:'0979f2c2-0e96-4b5c-811b-adcccc2dbd6d'};

async function setup(t, options={}) {
  const root=mkdtempSync(join(tmpdir(),'fdci-experiment-test-'));
  const mf=new Miniflare({modules:true,script:`export default {fetch(request){
    const url=new URL(request.url);
    if(request.method!=='GET'||url.pathname!=='/api/public-app'||url.search)return new Response(null,{status:404});
    return Response.json({publications:Array.from({length:400},(_,i)=>({source:i<152?'Capacitación Docente':'Padrones',
      normalized_status:i<76?'UPCOMING':i<152?'ACTIVE':'CLOSED'}))});
  }}`,compatibilityDate:'2026-05-15'});
  const sqlite=new DatabaseSync(':memory:');
  const db={prepare(sql){return {first:async()=>sqlite.prepare(sql).get()??null,
    all:async()=>({success:true,results:sqlite.prepare(sql).all(),meta:{rows_read:0,rows_written:0}}),
    run:async()=>{const result=sqlite.prepare(sql).run();return{success:true,results:[],meta:{changes:Number(result.changes),rows_written:Number(result.changes)}};}};}};
  t.after(async()=>{await mf.dispose();sqlite.close();rmSync(root,{recursive:true,force:true});});
  for(const sql of splitSql(await readFile('lib/fixtures/juntas-production-schema-20261121.sql','utf8')))
    assert.equal((await db.prepare(sql).run()).success,true,sql);
  await db.prepare(`INSERT INTO import_gateway_identity VALUES(1,'${databaseIdentity.database_name}','${databaseIdentity.database_id}')`).run();
  await db.prepare("INSERT INTO publications(id,source,external_id,kind,category,title,official_url,content_hash) VALUES('historic:1','Padrones','historic:1','junta','Histórico','Registro histórico','https://example.invalid/historic','historic-hash')").run();
  const migrations=canaryMigrationStatements();
  for(const sql of migrations)assert.equal((await db.prepare(sql).run()).success,true,sql);
  const expected=(await db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name IN ('fdci_import_checkpoint','public_snapshot_revision','public_snapshot_pub_insert','public_snapshot_pub_update','public_snapshot_pub_delete','public_snapshot_sync_insert','public_snapshot_sync_update','public_snapshot_sync_delete') ORDER BY type,name").all()).results;
  for(const item of expected.filter(item=>item.type==='trigger'))await db.prepare(`DROP TRIGGER ${item.name}`).run();
  for(const item of expected.filter(item=>item.type==='table').reverse())await db.prepare(`DROP TABLE ${item.name}`).run();
  const baseline=await captureCanaryBaseline({config,database:db,expectedMigrationObjects:expected});
  const doEvidence=await createCanaryDoInspector({token:'fake-token',canarySecret:'fake-secret',evidenceDir:join(root,'do-evidence'),
    fetchImpl:async url=>new Response(JSON.stringify(new URL(url).pathname===CANARY_DO_TARGET.identityPath?{
      kind:'fdci-canary-do-identity-v1',worker:'docentetuc-web-juntas-canary-1-2',namespaceId:CANARY_DO_TARGET.namespaceId,
      bindingName:'PUBLIC_SNAPSHOT',logicalName:'public-app-v1',objectId:'a'.repeat(64),runtimeName:'public-app-v1',nameMatches:true,
      derivedBy:'env.PUBLIC_SNAPSHOT.idFromName',database:{name:databaseIdentity.database_name,id:databaseIdentity.database_id,verified:true},
      effects:{doGet:false,doFetch:false,rpc:false,d1Writes:0,doStorageWrites:0}}
      :{success:true,errors:[],result:[{id:'a'.repeat(64),hasStoredData:false}],result_info:{count:1,total_count:1,cursor:null}}))}).inspect();
  const counts={gets:[],preflight:0,backup:0,verifyBackup:0,close:0,migrations:0,fixture:0,restore:0,rollback:0,secret:0};
  const now=()=>new Date();
  const report=()=>({timestamp:now().toISOString(),result:{rejected:[]},baseline:{ok:true,value:baseline},
    config:{ok:true,value:{workersDev:{host:'fdci.test.workers.dev'}}},doInventory:{ok:true},
    quota:{ok:true,value:{timestamp:now().toISOString()}}});
  const ops={
    preflight:async()=>{counts.preflight++;return report();},
    backup:async()=>{counts.backup++;return{verified:true,path:join(root,'backup.sql'),sha256:'b'.repeat(64),bytes:10};},
    verifyBackup:async()=>{counts.verifyBackup++;return{ok:true};},captureBaseline:async()=>baseline,
    migrate:async()=>{counts.migrations++;return runCanarySql({config,database:db,phase:'migrations',baseline});},
    loadFixture:async()=>{counts.fixture++;const x=await runCanarySql({config,database:db,phase:'fixture',baseline});return{...x,count:152};},
    openWindow:async()=>({closed:false,id:'deployment-canary',versionId:'version-canary'}),
    measure:async({kind})=>{counts.gets.push(kind);const response=await mf.dispatchFetch('https://fdci.test.workers.dev/api/public-app');
      const body=await response.json();const fdci=body.publications.filter(item=>item.source==='Capacitación Docente');
      const ok=options.failedGet!==kind&&response.status===200&&body.publications.length===400&&fdci.length===152&&
        fdci.filter(item=>item.normalized_status==='UPCOMING').length===76&&fdci.filter(item=>item.normalized_status==='ACTIVE').length===76;
      return{kind,ok,status:options.failedGet===kind?503:response.status,rayId:`ray-${kind}`,versionId:'version-canary',
        publicationCount:body.publications.length,fdciCount:fdci.length,checkedAt:now().toISOString()};},
    closeCanary:async()=>{counts.close++;return{closed:true,evidence:doEvidence,summary:{status:200}};},
    restore:async({closeEvidence})=>{counts.restore++;return runCanarySql({config,database:db,phase:'restore',baseline,
      closeCanary:async()=>({status:200,json:async()=>({closed:true}),storageEvidence:closeEvidence})});},
    rollback:async()=>{counts.rollback++;},removeTemporarySecret:async()=>{counts.secret++;},
    verifyFinal:async()=>({ok:(await db.prepare('SELECT count(*) AS n FROM publications').first()).n===baseline.publicationCount}),
  };
  return{root,mf,db,baseline,ops,counts,now,doEvidence};
}

const panel=timestamp=>({timestamp,workerRequestsRemaining:90_000,d1RowsReadRemaining:4_000_000,
  d1RowsWrittenRemaining:70_000,d1StorageBytesRemaining:100_000_000,doRequestsRemaining:90_000,
  doDurationGbSecondsRemaining:10_000,doSqliteRowsReadRemaining:4_000_000,doSqliteRowsWrittenRemaining:70_000,
  doStorageBytesRemaining:100_000_000,observabilityBytesRemaining:100_000_000,operatorConfirmsHeadroom:true});

test('prepare has no writes; explicit phrase gates migrations, fixture, exactly two GETs and full close/restore/rollback',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state.json');
  const prepared=await runFdciCanaryExperiment({mode:'prepare',ops:s.ops,statePath,clock:s.now});
  assert.equal(prepared.status,'AWAITING_OWNER_CONFIRMATION');assert.equal(prepared.noWrites,true);
  assert.equal(s.counts.preflight,1);assert.equal(s.counts.backup,1);assert.equal(s.counts.migrations,0);
  await assert.rejects(runFdciCanaryExperiment({mode:'execute',ops:s.ops,statePath,clock:s.now,
    confirmation:'wrong',panelMetrics:panel(s.now().toISOString())}),/confirmation phrase/);
  assert.equal(s.counts.migrations,0);
  const executing=await runFdciCanaryExperiment({mode:'execute',ops:s.ops,statePath,clock:s.now,
    confirmation:EXPERIMENT_CONFIRMATION,panelMetrics:panel(s.now().toISOString())});
  assert.equal(executing.status,'AWAITING_PANEL_METRICS');assert.deepEqual(s.counts.gets,['cold','hot']);
  assert.equal(s.counts.preflight,2);assert.equal(s.counts.verifyBackup,1);assert.equal(s.counts.migrations,1);assert.equal(s.counts.fixture,1);
  const evidence={timestamp:s.now().toISOString(),measurements:[
    {kind:'cold',rayId:'ray-cold',versionId:'version-canary',http:200,workerCpuMs:3,durableObjectCpuMs:40,d1Queries:6,tracesVerified:true},
    {kind:'hot',rayId:'ray-hot',versionId:'version-canary',http:200,workerCpuMs:2,durableObjectCpuMs:4,d1Queries:0,tracesVerified:true}]};
  const final=await runFdciCanaryExperiment({mode:'finalize',ops:s.ops,statePath,clock:s.now,panelMetrics:evidence});
  assert.equal(final.status,'PASS');assert.equal(final.finalPhase,'SECRET_REMOVED');
  assert.equal(s.counts.close,1);assert.equal(s.counts.restore,1);assert.equal(s.counts.rollback,1);assert.equal(s.counts.secret,1);
  assert.equal((await s.db.prepare('SELECT count(*) AS n FROM publications').first()).n,s.baseline.publicationCount);
});

test('failed cold GET stops before hot GET and still closes, restores and rolls back',async t=>{
  const s=await setup(t,{failedGet:'cold'});const statePath=join(s.root,'state.json');
  await runFdciCanaryExperiment({mode:'prepare',ops:s.ops,statePath,clock:s.now});
  await assert.rejects(runFdciCanaryExperiment({mode:'execute',ops:s.ops,statePath,clock:s.now,
    confirmation:EXPERIMENT_CONFIRMATION,panelMetrics:panel(s.now().toISOString())}),/ended safely/);
  assert.deepEqual(s.counts.gets,['cold']);assert.equal(s.counts.close,1);assert.equal(s.counts.restore,1);
  assert.equal(s.counts.rollback,1);assert.equal(s.counts.secret,1);
  assert.equal((await s.db.prepare('SELECT count(*) AS n FROM publications').first()).n,s.baseline.publicationCount);
});

test('persistent state allows one explicit restore resume and rejects a second',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state.json');
  await runFdciCanaryExperiment({mode:'prepare',ops:s.ops,statePath,clock:s.now});
  await runFdciCanaryExperiment({mode:'execute',ops:s.ops,statePath,clock:s.now,
    confirmation:EXPERIMENT_CONFIRMATION,panelMetrics:panel(s.now().toISOString())});
  const failingOps={...s.ops,restore:async()=>{throw new Error('simulated ambiguous restore result');}};
  const evidence={timestamp:s.now().toISOString(),measurements:[
    {kind:'cold',rayId:'ray-cold',versionId:'version-canary',http:200,workerCpuMs:3,durableObjectCpuMs:40,d1Queries:6,tracesVerified:true},
    {kind:'hot',rayId:'ray-hot',versionId:'version-canary',http:200,workerCpuMs:2,durableObjectCpuMs:4,d1Queries:0,tracesVerified:true}]};
  await assert.rejects(runFdciCanaryExperiment({mode:'finalize',ops:failingOps,statePath,clock:s.now,panelMetrics:evidence}),/Finalization stopped safely/);
  const resumed=await runFdciCanaryExperiment({mode:'recover',ops:s.ops,statePath,token:'synthetic',canarySecret:'synthetic',clock:s.now});
  assert.equal(resumed.status,'SECRET_REMOVED');assert.equal(s.counts.gets.length,2);
  assert.equal((await runFdciCanaryExperiment({mode:'recover',ops:s.ops,statePath,clock:s.now})).status,'SECRET_REMOVED');
});

test('restart during ambiguous window deployment closes first, reconciles, restores and rolls back',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state.json');
  await runFdciCanaryExperiment({mode:'prepare',ops:s.ops,statePath,clock:s.now});
  const state=JSON.parse(readFileSync(statePath,'utf8'));
  state.confirmedAt=s.now().toISOString();state.phase='WINDOW_OPENING';
  state.windowUntil=new Date(s.now().getTime()+60_000).toISOString();
  writeFileSync(statePath,JSON.stringify(state));
  const recovered=await runFdciCanaryExperiment({mode:'recover',ops:s.ops,statePath,token:'synthetic',
    canarySecret:'synthetic',clock:s.now});
  assert.equal(recovered.status,'SECRET_REMOVED');
  assert.equal(s.counts.gets.length,0);assert.equal(s.counts.migrations,0);assert.equal(s.counts.fixture,0);
  assert.equal(s.counts.close,1);assert.equal(s.counts.restore,1);assert.equal(s.counts.rollback,1);assert.equal(s.counts.secret,1);
  assert.equal((await s.db.prepare('SELECT count(*) AS n FROM publications').first()).n,s.baseline.publicationCount);
});

test('parser strips a BOM and errors without echoing submitted JSON',()=>{
  assert.deepEqual(parseExperimentInput('\uFEFF{"mode":"prepare"}'),{mode:'prepare'});
  assert.throws(()=>parseExperimentInput('{"token":"secret"'),error=>!error.message.includes('secret'));
});
