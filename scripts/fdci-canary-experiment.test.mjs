import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runFdciCanaryExperiment, EXPERIMENT_CONFIRMATION, parseExperimentInput,
  createWranglerDatabase, createCanaryOperations, verifyDump, quotaApproved, validateCanaryPublications } from './fdci-canary-experiment.mjs';
import { CANARY_DO_TARGET, createCanaryDoInspector } from './public-snapshot-canary-do-inspector.mjs';
import { runFdciPreflight } from './fdci-canary-preflight.mjs';
import { FDCI_CANARY_CONFIG } from './fdci-canary-config-inspector.mjs';
import { CANARY_DATABASE, captureCanaryBaseline, canaryMigrationStatements, runCanarySql, splitSql } from './public-snapshot-canary-db.mjs';

const require=createRequire(import.meta.url);
const {Miniflare}=require('../node_modules/.pnpm/miniflare@4.20260515.0/node_modules/miniflare');
const {readFile}=await import('node:fs/promises');
const config=JSON.parse(await readFile('wrangler.1.2-public-snapshot-canary.jsonc','utf8'));
const databaseIdentity={database_name:'docentetuc-sources-canary-1-2',database_id:'0979f2c2-0e96-4b5c-811b-adcccc2dbd6d'};
const digestRows=rows=>createHash('sha256').update(JSON.stringify(rows)).digest('hex');

test('D1 export accepts only omission of the exact reserved _cf_KV table and rejects application schema drift',()=>{
  const createAppDb=({reserved=false,changed=false}={})=>{
    const db=new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE import_gateway_identity(id INTEGER PRIMARY KEY,database_name TEXT NOT NULL,database_id TEXT NOT NULL);
      CREATE TABLE publications(id TEXT PRIMARY KEY,source TEXT NOT NULL,title TEXT NOT NULL);
      CREATE INDEX idx_publications_source ON publications(source);
      CREATE TRIGGER publications_guard BEFORE UPDATE ON publications BEGIN SELECT 1; END;
      ${changed?'CREATE TABLE unintended_application_table(id TEXT);':''}
      INSERT INTO import_gateway_identity VALUES(1,'${databaseIdentity.database_name}','${databaseIdentity.database_id}');
      INSERT INTO publications VALUES('history:1','Padrones','Historic');
      ${reserved?'CREATE TABLE _cf_KV ( key TEXT PRIMARY KEY, value BLOB ) WITHOUT ROWID;':''}`);
    return db;
  };
  const baselineDb=createAppDb({reserved:true});
  const objects=baselineDb.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
  const publications=baselineDb.prepare('SELECT * FROM publications ORDER BY id').all();
  const baseline=JSON.parse(JSON.stringify({publicationCount:publications.length,publicationHash:digestRows(publications),objects,
    objectHash:digestRows(objects)}));
  const dumpDb=createAppDb();
  const dumpObjects=dumpDb.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
  const makeDump=items=>`${items.filter(object=>object.type==='table').map(object=>`${object.sql};`).join('\n')}\nINSERT INTO import_gateway_identity VALUES(1,'${databaseIdentity.database_name}','${databaseIdentity.database_id}');\nINSERT INTO publications VALUES('history:1','Padrones','Historic');\n${items.filter(object=>object.type!=='table').map(object=>`${object.sql};`).join('\n')}`;
  const dump=makeDump(dumpObjects);
  assert.equal(verifyDump(Buffer.from(dump),baseline).excludedCloudflareReservedObject,true);
  const alteredDb=createAppDb({changed:true});
  const alteredObjects=alteredDb.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
  const alteredDump=makeDump(alteredObjects);
  assert.throws(()=>verifyDump(Buffer.from(alteredDump),baseline),/application schema differs/);
  baselineDb.close();dumpDb.close();alteredDb.close();
});

test('public response validates exact fixtures and baseline separately despite pre-existing ACTIVE publications',async()=>{
  const baselineIds=Array.from({length:248},(_,i)=>`baseline:${String(i+1).padStart(3,'0')}`);
  const baseline=baselineIds.map((id,i)=>({id,source:i<9?'SIME':'Padrones',normalized_status:i<9?'ACTIVE':'CLOSED'}));
  const fixture=Array.from({length:152},(_,i)=>({id:`fdci:canary:snapshot:20261127:${String(i+1).padStart(3,'0')}`,
    source:'Capacitación Docente',normalized_status:i<76?'UPCOMING':'ACTIVE'}));
  const result=validateCanaryPublications([...baseline,...fixture],baselineIds);
  assert.deepEqual(result,{publicationCount:400,baselineCount:248,fixtureCount:152,upcomingCount:76,activeCount:76,
    baselineActiveCount:9});
  assert.throws(()=>validateCanaryPublications([...baseline.slice(1),...fixture],baselineIds),/baseline/);
  assert.throws(()=>validateCanaryPublications([...baseline,...fixture.slice(1)],baselineIds),/152 Canary fixtures/);
  const root=mkdtempSync(join(tmpdir(),'fdci-public-validation-'));
  try {
    const operations=createCanaryOperations({evidenceDir:join(root,'evidence'),experimentDir:join(root,'experiment'),
      token:'synthetic',canarySecret:'synthetic',fetchImpl:async()=>new Response(JSON.stringify({publications:[...baseline,...fixture]}),
        {status:200,headers:{'cf-ray':'synthetic-ray'}}),wranglerImpl:()=>{throw new Error('unexpected command');},
      expectedMigrationObjectsImpl:async()=>[]});
    const measured=await operations.measure({kind:'cold',host:'canary.workers.dev',versionId:'7b841e34-0172-4564-9d8a-7f41614a8f52',
      baselinePublicationIds:baselineIds});
    assert.equal(measured.ok,true);assert.equal(measured.activeCount,76);assert.equal(measured.baselineActiveCount,9);
    assert.equal(measured.globalActiveCount,85,'Global ACTIVE is allowed to include the nine historical SIME records');
    assert.equal(measured.baselineCount,248);assert.equal(measured.fixtureCount,152);
  } finally {rmSync(root,{recursive:true,force:true});}
});

async function setup(t, options={}) {
  const root=mkdtempSync(join(tmpdir(),'fdci-experiment-test-'));
  const mf=new Miniflare({modules:true,script:`export default {fetch(request){
    const url=new URL(request.url);
    if(request.method!=='GET'||url.pathname!=='/api/public-app'||url.search)return new Response(null,{status:404});
    return Response.json({publications:Array.from({length:400},(_,i)=>i<248?({id:'historic:'+String(i+1).padStart(3,'0'),
      source:i<9?'SIME':'Padrones',normalized_status:i<9?'ACTIVE':'CLOSED'}):({
      id:'fdci:canary:snapshot:20261127:'+String(i-247).padStart(3,'0'),source:'Capacitación Docente',
      normalized_status:i<324?'UPCOMING':'ACTIVE'}))});
  }}`,compatibilityDate:'2026-05-15'});
  const sqlite=new DatabaseSync(':memory:');
  const db={prepare(sql){return {first:async()=>sqlite.prepare(sql).get()??null,
    all:async()=>({success:true,results:sqlite.prepare(sql).all(),meta:{rows_read:0,rows_written:0}}),
    run:async(...args)=>{const result=sqlite.prepare(sql).run(...args);return{success:true,results:[],meta:{changes:Number(result.changes),rows_written:Number(result.changes)}};}};}};
  t.after(async()=>{await mf.dispose();sqlite.close();rmSync(root,{recursive:true,force:true});});
  for(const sql of splitSql(await readFile('lib/fixtures/juntas-production-schema-20261121.sql','utf8')))
    assert.equal((await db.prepare(sql).run()).success,true,sql);
  await db.prepare(`INSERT INTO import_gateway_identity VALUES(1,'${databaseIdentity.database_name}','${databaseIdentity.database_id}')`).run();
  for(let i=1;i<=248;i++)await db.prepare(`INSERT INTO publications(id,source,external_id,kind,category,title,official_url,content_hash,normalized_status)
    VALUES(?,? ,?,'junta','Histórico','Registro histórico','https://example.invalid/historic',?,?)`).run(
      'historic:'+String(i).padStart(3,'0'),i<=9?'SIME':'Padrones','historic:'+String(i).padStart(3,'0'),
      'historic-hash:'+i,i<=9?'ACTIVE':'CLOSED');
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
  const counts={gets:[],preflight:0,backup:0,verifyBackup:0,close:0,migrations:0,fixture:0,restore:0,rollback:0,verifyRollback:0,secret:0,verifyFinal:0};
  const now=()=>new Date();
  const report=()=>({timestamp:now().toISOString(),result:{rejected:[]},baseline:{ok:true,value:baseline},
    config:{ok:true,value:{workersDev:{host:'fdci.test.workers.dev'},activeDeployment:{id:'closed-deployment',
      versions:[{versionId:'7b841e34-0172-4564-9d8a-7f41614a8f52',percentage:100}]}}},doInventory:{ok:true},
    quota:{ok:true,value:{timestamp:now().toISOString()}}});
  const ops={
    preflight:async()=>{counts.preflight++;return report();},
    backup:async()=>{counts.backup++;return{verified:true,path:join(root,'backup.sql'),sha256:'b'.repeat(64),bytes:10};},
    verifyBackup:async()=>{counts.verifyBackup++;return{ok:true};},captureBaseline:async()=>baseline,
    migrate:async()=>{counts.migrations++;return runCanarySql({config,database:db,phase:'migrations',baseline});},
    loadFixture:async()=>{counts.fixture++;const x=await runCanarySql({config,database:db,phase:'fixture',baseline});return{...x,count:152};},
    openWindow:async()=>({closed:false,id:'deployment-canary',versionId:'7b841e34-0172-4564-9d8a-7f41614a8f52'}),
    verifyMeasurementDeployment:async({versionId})=>({versionId,percentage:100}),
    measure:async({kind,versionId,baselinePublicationIds})=>{counts.gets.push(kind);const response=await mf.dispatchFetch('https://fdci.test.workers.dev/api/public-app');
      const body=await response.json();const fdci=body.publications.filter(item=>item.source==='Capacitación Docente');
      let validation;try{validation=validateCanaryPublications(body.publications,baselinePublicationIds);}catch{validation=null;}
      const ok=options.failedGet!==kind&&response.status===200&&validation!==null;
      return{kind,ok,status:options.failedGet===kind?503:response.status,rayId:`ray-${kind}`,versionId,
        ...validation,fdciCount:fdci.length,checkedAt:now().toISOString()};},
    closeCanary:async()=>{counts.close++;return{closed:true,evidence:doEvidence,summary:{status:200}};},
    restore:async({closeEvidence})=>{counts.restore++;return runCanarySql({config,database:db,phase:'restore',baseline,
      closeCanary:async()=>({status:200,json:async()=>({closed:true}),storageEvidence:closeEvidence})});},
    rollback:async()=>{counts.rollback++;},verifyRollbackActive:async()=>{counts.verifyRollback++;return{active:true};},
    removeTemporarySecret:async()=>{counts.secret++;},
    verifyFinal:async()=>{counts.verifyFinal++;return{ok:(await db.prepare('SELECT count(*) AS n FROM publications').first()).n===baseline.publicationCount};},
  };
  return{root,mf,db,baseline,ops,counts,now,doEvidence};
}

const panel=timestamp=>({timestamp,workerRequestsRemaining:90_000,d1RowsReadRemaining:4_000_000,
  d1RowsWrittenRemaining:70_000,d1StorageBytesRemaining:100_000_000,doRequestsRemaining:90_000,
  doDurationGbSecondsRemaining:10_000,doSqliteRowsReadRemaining:4_000_000,doSqliteRowsWrittenRemaining:70_000,
  doStorageBytesRemaining:100_000_000,...(Date.parse(timestamp)<Date.parse('2026-12-01T00:00:00.000Z')
    ?{observabilityEventsRemaining:100_000}:{observabilityBytesRemaining:200_000_000}),operatorConfirmsHeadroom:true});

test('quota approval selects only the UTC-effective Observability metric with fresh evidence and reserve',()=>{
  const report={result:{rejected:[]},checks:{config:{ok:true},baseline:{ok:true},doInventory:{ok:true},quota:{ok:true,value:{observed:{}}}}};
  const before=new Date('2026-11-30T23:59:59.000Z');
  const eventPanel={...panel(before.toISOString()),observabilityEventsRemaining:40_026};
  assert.equal(quotaApproved(report,eventPanel,before).at(-1).unit,'events');
  assert.throws(()=>quotaApproved(report,{...eventPanel,observabilityEventsRemaining:40_025},before),/Observability quota lacks/);
  assert.throws(()=>quotaApproved(report,{...eventPanel,observabilityEventsRemaining:199_000,observabilityBytesRemaining:490_000_000},before),/Do not provide observabilityBytesRemaining/);
  const transition=new Date('2026-12-01T00:00:00.000Z');
  const bytesPanel={...panel(transition.toISOString()),observabilityBytesRemaining:100_000_000};
  assert.equal(quotaApproved(report,bytesPanel,transition).at(-1).unit,'bytes');
  assert.throws(()=>quotaApproved(report,{...bytesPanel,observabilityEventsRemaining:199_000},transition),/Do not provide observabilityEventsRemaining/);
  assert.throws(()=>quotaApproved(report,{...bytesPanel,timestamp:'2026-11-30T23:59:59.000Z',
    observabilityBytesRemaining:100_000_000,observabilityEventsRemaining:199_000},transition),/current UTC usage day/);
  assert.throws(()=>quotaApproved(report,{...bytesPanel,timestamp:'2026-11-30T23:50:00.000Z'},transition),/maximum age 5 minutes/);
  const dayStart=new Date('2026-11-29T00:00:01.000Z');
  assert.throws(()=>quotaApproved(report,{...panel('2026-11-28T23:59:59.000Z'),timestamp:'2026-11-28T23:59:59.000Z'},dayStart),/current UTC usage day/);
  const after=new Date('2026-12-01T00:00:01.000Z');
  assert.equal(quotaApproved(report,panel(after.toISOString()),after).at(-1).field,'observabilityBytesRemaining');
});

test('Wrangler D1 adapter preserves full original responses and metadata for first/all/run',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'fdci-wrangler-d1-evidence-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const identitySql='SELECT database_name,database_id FROM import_gateway_identity WHERE id=1';
  const inventorySql="SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";
  const mutation=canaryMigrationStatements()[0],calls=[];
  const meta={served_by:'d1-local-simulator',rows_read:7,rows_written:1,changes:1,diagnostic:'synthetic-cloudflare-token'};
  const outputs=[
    [{success:true,results:[databaseIdentity],meta}],
    [{success:true,results:[{type:'table',name:'publications',sql:'CREATE TABLE publications(id TEXT)'}],meta}],
    [{success:true,results:[],meta}],
  ];
  const database=createWranglerDatabase({phase:'migrations',evidenceDir:dir,redactValues:['synthetic-cloudflare-token'],
    wranglerImpl:args=>{calls.push(args);return JSON.stringify(outputs.shift());}});
  assert.deepEqual(await database.prepare(identitySql).first(),databaseIdentity);
  const all=await database.prepare(inventorySql).all();assert.equal(all.meta.rows_read,7);
  const run=await database.prepare(mutation).run();assert.equal(run.meta.changes,1);
  assert.equal(calls.length,3);
  for(const args of calls){assert.equal(args[2],CANARY_DATABASE.name);assert.ok(args.includes('--remote'));assert.ok(args.includes('--json'));}
  const lines=(await readFile(join(dir,'cloudflare-d1-responses.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(lines.length,3);assert.equal(lines[0].metadata.rows_read,7);assert.equal(lines[1].response[0].meta.rows_written,1);
  assert.equal(lines[2].response[0].success,true);assert.equal(JSON.stringify(lines).includes('synthetic-cloudflare-token'),false);
  assert.equal(lines[0].sql,identitySql);assert.equal(lines[2].phase,'migrations');
});

test('Wrangler D1 ambiguity and evidence-write failures are recorded once and never retried',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'fdci-wrangler-d1-ambiguous-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const sql=canaryMigrationStatements()[0];let calls=0;
  const database=createWranglerDatabase({phase:'migrations',evidenceDir:dir,redactValues:['synthetic-token'],
    wranglerImpl:()=>{calls++;throw new Error('synthetic-token must never be saved');}});
  await assert.rejects(database.prepare(sql).run(),/outcome is ambiguous/);assert.equal(calls,1);
  const record=JSON.parse((await readFile(join(dir,'cloudflare-d1-responses.jsonl'),'utf8')).trim());
  assert.equal(record.executionFailed,true);assert.equal(record.ambiguous,true);assert.equal(record.stdout,null);
  assert.equal(JSON.stringify(record).includes('synthetic-token'),false);
  const blocked=join(dir,'not-a-directory');writeFileSync(blocked,'');let writeCalls=0;
  const noEvidence=createWranglerDatabase({phase:'migrations',evidenceDir:blocked,wranglerImpl:()=>{writeCalls++;return '[]';}});
  await assert.rejects(noEvidence.prepare(sql).run(),/evidence could not be saved/);assert.equal(writeCalls,1);
});

test('real rollback and temporary-secret adapters use only the pinned Canary target and reconcile idempotently',async t=>{
  const root=mkdtempSync(join(tmpdir(),'fdci-rollback-adapter-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const measurement='5b8e5e4a-1c66-4ae5-90a2-9173e70af090',commands=[];
  let active=measurement, secretPresent=true;
  const envelope=result=>({success:true,errors:[],result});
  const info={page:1,per_page:100,count:1,total_count:1,total_pages:1};
  const bindings=(id,armed)=>[
    {name:'DB',type:'d1',database_id:FDCI_CANARY_CONFIG.d1Id},
    {name:'PUBLIC_SNAPSHOT',type:'durable_object_namespace',namespace_id:FDCI_CANARY_CONFIG.doNamespaceId},
    ...[['FDCI_AUTOMATION_ENABLED','false'],['FDCI_CANARY_TEST_ENABLED','false'],['FDCI_EXTERNAL_ENABLED','false'],
      ['FDCI_PERSONAL_ACTIONS_ENABLED','false'],['PUBLIC_SNAPSHOT_CANARY_ENABLED',armed?'true':'false'],
      ['JUNTAS_CANARY_DATABASE_ID',FDCI_CANARY_CONFIG.d1Id],['LEGACY_SYNC_PAUSED','true'],['PUSH_DISPATCH_MODE','disabled'],
      ...(id===FDCI_CANARY_CONFIG.rollbackVersionId?[['JUNTAS_CANARY_CODE_SHA',FDCI_CANARY_CONFIG.rollbackCodeSha]]:[])]
      .map(([name,text])=>({name,type:'plain_text',text})),
  ];
  const fetchImpl=async input=>{
    const url=new URL(input),path=url.pathname.replace(/^\/client\/v4/,'');
    let body;
    if(path.endsWith('/deployments')) body=envelope({deployments:[{id:active===measurement?'measurement-deployment':'rollback-deployment',strategy:'percentage',
      versions:[{version_id:active,percentage:100}]}],result_info:info});
    else if(path.endsWith(`/versions/${measurement}`)) body=envelope({id:measurement,resources:{bindings:bindings(measurement,true)}});
    else if(path.endsWith(`/versions/${FDCI_CANARY_CONFIG.rollbackVersionId}`)) body=envelope({id:FDCI_CANARY_CONFIG.rollbackVersionId,
      resources:{bindings:bindings(FDCI_CANARY_CONFIG.rollbackVersionId,false)}});
    else if(path.endsWith(`/versions/${active}`)) body=envelope({id:active,resources:{bindings:bindings(active,false)}});
    else if(path.endsWith('/workers/subdomain')) body=envelope({subdomain:'fdci-test'});
    else if(path.endsWith('/subdomain')) body=envelope({enabled:true,previews_enabled:false});
    else if(path.endsWith('/schedules')) body=envelope({schedules:[]});
    else if(path.endsWith('/workers/domains')) body={success:true,errors:null,result:[],result_info:{page:1,per_page:100,count:0,total_count:0}};
    else if(path==='/zones') body=envelope([{id:'zone-test'}]);
    else if(path.endsWith('/workers/routes')) body=envelope([]);
    else throw new Error(`Unexpected simulated Cloudflare path ${path}`);
    if(path.endsWith('/deployments')) body.result_info=info;
    if(path==='/zones') body.result_info=info;
    return new Response(JSON.stringify(body),{status:200});
  };
  const wranglerImpl=args=>{
    commands.push(args);
    if(args[0]==='versions'&&args[1]==='deploy'){active=FDCI_CANARY_CONFIG.rollbackVersionId;return 'rollback deployed';}
    if(args[0]==='secret'&&args[1]==='list') return JSON.stringify(secretPresent?[{name:'PUBLIC_SNAPSHOT_CANARY_SECRET'}]:[]);
    if(args[0]==='secret'&&args[1]==='delete'){secretPresent=false;return 'deleted';}
    throw new Error(`Unexpected simulated Wrangler command ${args.slice(0,2).join(' ')}`);
  };
  const ops=createCanaryOperations({evidenceDir:join(root,'evidence'),experimentDir:join(root,'experiment'),token:'synthetic',
    canarySecret:'temporary-synthetic-secret',fetchImpl,wranglerImpl,expectedMigrationObjectsImpl:async()=>[]});
  const verified=await ops.verifyMeasurementDeployment({versionId:measurement});
  assert.deepEqual([verified.versionId,verified.percentage],[measurement,100]);
  await ops.rollback({measurementVersionId:measurement});
  assert.equal(active,FDCI_CANARY_CONFIG.rollbackVersionId);
  await ops.rollback({measurementVersionId:measurement});
  assert.equal(commands.filter(args=>args[0]==='versions').length,1,'Rollback must not redeploy after reconciliation');
  active=measurement;
  await ops.rollback({measurementDeploymentAttempted:true,closedVersionId:'7b841e34-0172-4564-9d8a-7f41614a8f52',
    measurementDeploymentIntentAt:new Date().toISOString(),closedDeploymentId:'closed-deployment'});
  assert.equal(active,FDCI_CANARY_CONFIG.rollbackVersionId,'An ambiguous deploy must be identified read-only, not repeated');
  assert.equal(commands.filter(args=>args[0]==='versions').length,2);
  active='11111111-2222-4333-8444-555555555555';
  await assert.rejects(ops.rollback({measurementDeploymentAttempted:true,
    measurementDeploymentIntentAt:new Date().toISOString(),closedVersionId:'7b841e34-0172-4564-9d8a-7f41614a8f52',
    closedDeploymentId:'closed-deployment'}),
  /measurement version|authorized|active deployment/i);
  assert.ok(commands.filter(args=>args[0]==='versions').every(args=>args.includes(`${FDCI_CANARY_CONFIG.rollbackVersionId}@100`)));
  await ops.removeTemporarySecret();
  await ops.removeTemporarySecret();
  assert.equal(commands.filter(args=>args[0]==='secret'&&args[1]==='delete').length,1);
  assert.deepEqual(commands.find(args=>args[0]==='secret'&&args[1]==='delete'),[
    'secret','delete','PUBLIC_SNAPSHOT_CANARY_SECRET','--name',FDCI_CANARY_CONFIG.worker,
    '--config','wrangler.1.2-public-snapshot-canary.jsonc',
  ]);
  assert.ok(commands.every(args=>!args.join(' ').includes('temporary-synthetic-secret')));
});

test('installed Wrangler secret delete help has no unsupported --yes option',()=>{
  const help=execFileSync(process.execPath,['node_modules/wrangler/wrangler-dist/cli.js','secret','delete','--help'],
    {encoding:'utf8',windowsHide:true});
  assert.match(help,/wrangler secret delete <key>/);
  assert.doesNotMatch(help,/--yes/);
});

test('a persisted ambiguous rollback is reconciled read-only and never redeployed',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state-rollback-ambiguous.json');let rollbackCalls=0,verifyCalls=0;
  const ops={...s.ops,rollback:async()=>{rollbackCalls++;throw new Error('must not retry ambiguous rollback');},
    verifyRollbackActive:async()=>{verifyCalls++;return{active:true};}};
  writeFileSync(statePath,JSON.stringify({schema:1,experimentId:'test',worker:CANARY_DATABASE.worker,
    databaseId:CANARY_DATABASE.id,namespaceId:FDCI_CANARY_CONFIG.doNamespaceId,phase:'ROLLBACK_DEPLOYING',
    confirmedAt:s.now().toISOString(),baseline:s.baseline,closedVersionId:'7b841e34-0172-4564-9d8a-7f41614a8f52',
    closedDeploymentId:'closed-deployment',measurementDeploymentAttempted:true,events:[]}));
  const result=await runFdciCanaryExperiment({mode:'recover',ops,statePath,token:'synthetic',canarySecret:'synthetic',clock:s.now});
  assert.equal(result.status,'ROLLBACK_VERIFIED');assert.equal(verifyCalls,1);assert.equal(rollbackCalls,0);
});

test('cleanup candidate verification is read-only and preserves SECRET_REMOVING state',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state-cleanup-candidate.json');
  const original={schema:1,experimentId:'test',worker:CANARY_DATABASE.worker,databaseId:CANARY_DATABASE.id,
    namespaceId:FDCI_CANARY_CONFIG.doNamespaceId,phase:'SECRET_REMOVING',confirmedAt:s.now().toISOString(),
    baseline:s.baseline,backup:{verified:true},events:[]};
  writeFileSync(statePath,JSON.stringify(original));let verified=0;
  const ops={...s.ops,verifyCleanupCandidate:async({cleanupVersionId})=>{
    verified++;return{ok:true,cleanupVersion:{id:cleanupVersionId,secretAbsent:true},activeRollbackVersion:FDCI_CANARY_CONFIG.rollbackVersionId};
  }};
  const result=await runFdciCanaryExperiment({mode:'verify-cleanup-candidate',cleanupVersionId:'6c6c667e-8ebc-4596-a179-e327c3176330',
    ops,statePath,token:'synthetic',canarySecret:'synthetic',clock:s.now});
  assert.equal(result.status,'CLEANUP_VERSION_READY');assert.equal(result.noWrites,true);assert.equal(verified,1);
  const stateAfter=JSON.parse(readFileSync(statePath,'utf8'));
  assert.equal(stateAfter.phase,original.phase);assert.equal(stateAfter.confirmedAt,original.confirmedAt);
  assert.equal(stateAfter.backup.verified,true);assert.equal(stateAfter.baseline.publicationHash,original.baseline.publicationHash);
});

test('cleanup recovery accepts only a pinned, active, secret-free candidate and verifies before checkpointing',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state-cleanup-recovery.json');
  const cleanupVersionId='6c6c667e-8ebc-4596-a179-e327c3176330';
  writeFileSync(statePath,JSON.stringify({schema:1,experimentId:'test',worker:CANARY_DATABASE.worker,
    databaseId:CANARY_DATABASE.id,namespaceId:FDCI_CANARY_CONFIG.doNamespaceId,phase:'SECRET_REMOVING',
    confirmedAt:s.now().toISOString(),baseline:s.baseline,events:[]}));
  let removals=0;
  const ops={...s.ops,removeTemporarySecret:async()=>{removals++;},
    verifyFinal:async input=>({ok:input.cleanupVersionId===cleanupVersionId,cleanupVersionId:input.cleanupVersionId})};
  const result=await runFdciCanaryExperiment({mode:'recover',cleanupVersionId,ops,statePath,token:'synthetic',
    canarySecret:'synthetic',clock:s.now});
  assert.equal(result.status,'ROLLBACK_VERIFIED');assert.equal(result.cleanupVersionId,cleanupVersionId);assert.equal(removals,0);
  const state=JSON.parse(readFileSync(statePath,'utf8'));
  assert.equal(state.cleanupVersionId,cleanupVersionId);assert.equal(state.events.at(-1).phase,'ROLLBACK_VERIFIED');
  const failedPath=join(s.root,'state-cleanup-recovery-failed.json');
  writeFileSync(failedPath,JSON.stringify({schema:1,experimentId:'test',worker:CANARY_DATABASE.worker,
    databaseId:CANARY_DATABASE.id,namespaceId:FDCI_CANARY_CONFIG.doNamespaceId,phase:'SECRET_REMOVING',
    confirmedAt:s.now().toISOString(),baseline:s.baseline,events:[]}));
  await assert.rejects(runFdciCanaryExperiment({mode:'recover',cleanupVersionId,ops:{...ops,
    verifyFinal:async()=>({ok:false})},statePath:failedPath,token:'synthetic',canarySecret:'synthetic',clock:s.now}),
  /failed active-version/);
  assert.equal(JSON.parse(readFileSync(failedPath,'utf8')).phase,'SECRET_REMOVING');
});

test('read-only recovery rejects a deployment that is not the pinned active measurement version',async t=>{
  const root=mkdtempSync(join(tmpdir(),'fdci-measurement-version-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const expected='5b8e5e4a-1c66-4ae5-90a2-9173e70af090',wrong='11111111-2222-4333-8444-555555555555';
  const info={page:1,per_page:100,count:1,total_count:1,total_pages:1};
  const bindings=id=>[
    {name:'DB',type:'d1',database_id:FDCI_CANARY_CONFIG.d1Id},
    {name:'PUBLIC_SNAPSHOT',type:'durable_object_namespace',namespace_id:FDCI_CANARY_CONFIG.doNamespaceId},
    ...[['FDCI_AUTOMATION_ENABLED','false'],['FDCI_CANARY_TEST_ENABLED','false'],['FDCI_EXTERNAL_ENABLED','false'],
      ['FDCI_PERSONAL_ACTIONS_ENABLED','false'],['PUBLIC_SNAPSHOT_CANARY_ENABLED',id===expected?'true':'false'],
      ['JUNTAS_CANARY_DATABASE_ID',FDCI_CANARY_CONFIG.d1Id],['LEGACY_SYNC_PAUSED','true'],['PUSH_DISPATCH_MODE','disabled'],
      ...(id===FDCI_CANARY_CONFIG.rollbackVersionId?[['JUNTAS_CANARY_CODE_SHA',FDCI_CANARY_CONFIG.rollbackCodeSha]]:[])]
      .map(([name,text])=>({name,type:'plain_text',text})),
  ];
  const fetchImpl=async input=>{
    const path=new URL(input).pathname.replace(/^\/client\/v4/,'');let body;
    if(path.endsWith('/deployments')) body={success:true,errors:[],result:{deployments:[{id:'new-deployment',strategy:'percentage',
      versions:[{version_id:wrong,percentage:100}]}]},result_info:info};
    else if(path.endsWith(`/versions/${FDCI_CANARY_CONFIG.rollbackVersionId}`)) body={success:true,errors:[],result:{
      id:FDCI_CANARY_CONFIG.rollbackVersionId,resources:{bindings:bindings(FDCI_CANARY_CONFIG.rollbackVersionId)}}};
    else if(path.endsWith(`/versions/${wrong}`)) body={success:true,errors:[],result:{id:wrong,resources:{bindings:bindings(wrong)}}};
    else if(path.endsWith('/workers/subdomain')) body={success:true,errors:[],result:{subdomain:'fdci-test'}};
    else if(path.endsWith('/subdomain')) body={success:true,errors:[],result:{enabled:true,previews_enabled:false}};
    else if(path.endsWith('/schedules')) body={success:true,errors:[],result:{schedules:[]}};
    else if(path.endsWith('/workers/domains')) body={success:true,errors:null,result:[],result_info:{page:1,per_page:100,count:0,total_count:0}};
    else if(path==='/zones') body={success:true,errors:[],result:[{id:'zone'}],result_info:info};
    else if(path.endsWith('/workers/routes')) body={success:true,errors:[],result:[]};
    else throw new Error(`Unexpected path ${path}`);
    return new Response(JSON.stringify(body),{status:200});
  };
  const ops=createCanaryOperations({token:'synthetic',canarySecret:'synthetic',fetchImpl,wranglerImpl:()=>{
    throw new Error('No deployment command is allowed after an identity mismatch');
  },evidenceDir:join(root,'evidence'),experimentDir:join(root,'experiment')});
  await assert.rejects(ops.verifyMeasurementDeployment({versionId:expected}),/different Worker version/);
});

test('recovery checkpoints close failures from every pre-measurement phase',async t=>{
  for(const phase of ['MIGRATIONS_DONE','FIXTURE_RUNNING','FIXTURE_DONE']){
    const s=await setup(t);const statePath=join(s.root,`state-${phase}.json`);
    writeFileSync(statePath,JSON.stringify({schema:1,experimentId:'test',worker:CANARY_DATABASE.worker,
      databaseId:CANARY_DATABASE.id,namespaceId:FDCI_CANARY_CONFIG.doNamespaceId,phase,confirmedAt:s.now().toISOString(),
      baseline:s.baseline,events:[]}));
    const ops={...s.ops,closeCanary:async()=>{throw new Error('simulated close failure');}};
    await assert.rejects(runFdciCanaryExperiment({mode:'recover',ops,statePath,token:'synthetic',
      canarySecret:'synthetic',clock:s.now}),/simulated close failure/);
    assert.equal(JSON.parse(readFileSync(statePath,'utf8')).phase,'CLOSE_FAILED');
  }
});

test('recover refuses closed:true without valid empty-storage evidence before restoration',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state-invalid-close.json');
  writeFileSync(statePath,JSON.stringify({schema:1,experimentId:'test',worker:CANARY_DATABASE.worker,
    databaseId:CANARY_DATABASE.id,namespaceId:FDCI_CANARY_CONFIG.doNamespaceId,phase:'DO_CLOSED',
    confirmedAt:s.now().toISOString(),baseline:s.baseline,closeEvidence:{closed:true},events:[]}));
  await assert.rejects(runFdciCanaryExperiment({mode:'recover',ops:s.ops,statePath,token:'synthetic',
    canarySecret:'synthetic',clock:s.now}),/Cloudflare DO API evidence is required/);
  assert.equal(s.counts.restore,0);
});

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
  assert.equal(s.counts.close,1);assert.equal(s.counts.restore,1);assert.equal(s.counts.rollback,1);assert.equal(s.counts.secret,1);
  assert.equal(s.counts.verifyFinal,1);
  const evidence={timestamp:s.now().toISOString(),measurements:[
    {kind:'cold',rayId:'ray-cold',versionId:'7b841e34-0172-4564-9d8a-7f41614a8f52',http:200,workerCpuMs:3,durableObjectCpuMs:40,d1Queries:6,tracesVerified:true},
    {kind:'hot',rayId:'ray-hot',versionId:'7b841e34-0172-4564-9d8a-7f41614a8f52',http:200,workerCpuMs:2,durableObjectCpuMs:4,d1Queries:0,tracesVerified:true}]};
  const final=await runFdciCanaryExperiment({mode:'finalize',ops:s.ops,statePath,clock:s.now,panelMetrics:evidence});
  assert.equal(final.status,'PASS');assert.equal(final.finalPhase,'METRICS_REVIEWED');
  assert.equal(s.counts.close,1);assert.equal(s.counts.restore,1);assert.equal(s.counts.rollback,1);assert.equal(s.counts.secret,1);
  assert.equal((await s.db.prepare('SELECT count(*) AS n FROM publications').first()).n,s.baseline.publicationCount);
});

test('Resume revalidates the existing PREPARED state and backup without resetting or writing state',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state-resume.json');
  await runFdciCanaryExperiment({mode:'prepare',ops:s.ops,statePath,clock:s.now});
  const before=readFileSync(statePath,'utf8');
  const result=await runFdciCanaryExperiment({mode:'validate-resume',ops:s.ops,statePath,token:'synthetic',
    canarySecret:'synthetic',panelMetrics:panel(s.now().toISOString()),clock:s.now});
  assert.equal(result.status,'AWAITING_OWNER_CONFIRMATION');assert.equal(result.phase,'PREPARED');assert.equal(result.noWrites,true);
  assert.equal(s.counts.verifyBackup,1);assert.equal(s.counts.migrations,0);assert.equal(s.counts.fixture,0);assert.deepEqual(s.counts.gets,[]);
  assert.equal(readFileSync(statePath,'utf8'),before,'Resume must preserve the persisted state byte-for-byte');
  const wrongVersionOps={...s.ops,preflight:async()=>{const r=await s.ops.preflight();r.config.value.activeDeployment.versions[0].versionId='11111111-2222-4333-8444-555555555555';return r;}};
  await assert.rejects(runFdciCanaryExperiment({mode:'validate-resume',ops:wrongVersionOps,statePath,token:'synthetic',
    canarySecret:'synthetic',panelMetrics:panel(s.now().toISOString()),clock:s.now}),/closed version/);
  assert.equal(readFileSync(statePath,'utf8'),before,'Rejected Resume must preserve state and backup');
});

test('the real Postdeploy preflight contract reaches prepare and execute; quotas reconcile against GraphQL',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state.json');
  const clients={
    config:{inspect:async()=>({worker:CANARY_DO_TARGET.worker,workersDev:{host:'fdci.test.workers.dev'},
      activeDeployment:{id:'postdeploy',versions:[{versionId:'6b841e34-0172-4564-9d8a-7f41614a8f52',percentage:100}]}})},
    database:s.db,expectedMigrationObjects:s.baseline.migrationObjects,
    quota:{inspect:async()=>({timestamp:s.now().toISOString(),status:'INDETERMINADO',requiredManual:[],
      observed:{workersRequests:10_000,d1RowsRead:10_000,d1RowsWritten:10_000,doRequests:10_000},
      metrics:{workersRequests:{margin:90_000},d1RowsRead:{marginLowerBound:3_000_000}}})},
    do:{inspect:async()=>s.doEvidence},
  };
  const realPreflight=()=>runFdciPreflight({phase:'postdeploy',token:'synthetic-read-token',canarySecret:'synthetic-secret',
    evidenceDir:join(s.root,'preflight'),clock:s.now,clients});
  const actual=await realPreflight();
  assert.ok(actual.checks.config.ok&&actual.checks.baseline.ok&&actual.checks.doInventory.ok&&actual.checks.quota.ok);
  const ops={...s.ops,preflight:realPreflight,captureBaseline:async()=>s.baseline};
  const prepared=await runFdciCanaryExperiment({mode:'prepare',ops,statePath,clock:s.now});
  assert.equal(prepared.status,'AWAITING_OWNER_CONFIRMATION');
  const result=await runFdciCanaryExperiment({mode:'execute',ops,statePath,clock:s.now,
    confirmation:EXPERIMENT_CONFIRMATION,panelMetrics:panel(s.now().toISOString())});
  assert.equal(result.status,'AWAITING_PANEL_METRICS');assert.deepEqual(s.counts.gets,['cold','hot']);
  assert.equal(s.counts.close,1);assert.equal(s.counts.restore,1);assert.equal(s.counts.rollback,1);
  assert.equal(s.counts.secret,1);assert.ok(result.cleanupCompletedAt);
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

test('ambiguous restoration gets one reconciled resume without repeating GETs or earlier writes',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state.json');
  await runFdciCanaryExperiment({mode:'prepare',ops:s.ops,statePath,clock:s.now});
  let restoreCalls=0;
  const failingOps={...s.ops,restore:async args=>{if(++restoreCalls===1)throw new Error('simulated ambiguous restore result');return s.ops.restore(args);}};
  await assert.rejects(runFdciCanaryExperiment({mode:'execute',ops:failingOps,statePath,clock:s.now,
    confirmation:EXPERIMENT_CONFIRMATION,panelMetrics:panel(s.now().toISOString())}),/D1 restoration failed/);
  assert.equal(s.counts.gets.length,2);assert.equal(s.counts.close,1);assert.equal(s.counts.rollback,0);
  const resumed=await runFdciCanaryExperiment({mode:'recover',ops:s.ops,statePath,token:'synthetic',canarySecret:'synthetic',clock:s.now});
  assert.equal(resumed.status,'ROLLBACK_VERIFIED');assert.equal(restoreCalls,1);assert.equal(s.counts.restore,1);
  assert.equal(s.counts.gets.length,2);assert.equal(s.counts.close,1);assert.equal(s.counts.rollback,1);assert.equal(s.counts.secret,1);
  assert.equal((await runFdciCanaryExperiment({mode:'recover',ops:s.ops,statePath,clock:s.now})).status,'ROLLBACK_VERIFIED');
  assert.equal(s.counts.gets.length,2);assert.equal(s.counts.restore,1);assert.equal(s.counts.rollback,1);
});

test('restoration retry ceiling applies on execute and recover paths',async t=>{
  const s=await setup(t);const statePath=join(s.root,'state.json');let restoreCalls=0;
  const alwaysAmbiguous={...s.ops,restore:async()=>{restoreCalls++;throw new Error('ambiguous local outcome');}};
  await runFdciCanaryExperiment({mode:'prepare',ops:s.ops,statePath,clock:s.now});
  await assert.rejects(runFdciCanaryExperiment({mode:'execute',ops:alwaysAmbiguous,statePath,clock:s.now,
    confirmation:EXPERIMENT_CONFIRMATION,panelMetrics:panel(s.now().toISOString())}),/D1 restoration failed/);
  await assert.rejects(runFdciCanaryExperiment({mode:'recover',ops:alwaysAmbiguous,statePath,token:'synthetic',
    canarySecret:'synthetic',clock:s.now}),/ambiguous local outcome/);
  assert.equal(restoreCalls,2);assert.equal(s.counts.gets.length,2);assert.equal(s.counts.close,1);
  await assert.rejects(runFdciCanaryExperiment({mode:'recover',ops:s.ops,statePath,token:'synthetic',
    canarySecret:'synthetic',clock:s.now}),/restoration resume has already been used/);
  assert.equal(restoreCalls,2);assert.equal(s.counts.rollback,0);assert.equal(s.counts.secret,0);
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
  assert.equal(recovered.status,'ROLLBACK_VERIFIED');
  assert.equal(s.counts.gets.length,0);assert.equal(s.counts.migrations,0);assert.equal(s.counts.fixture,0);
  assert.equal(s.counts.close,1);assert.equal(s.counts.restore,1);assert.equal(s.counts.rollback,1);assert.equal(s.counts.secret,1);
  assert.equal((await s.db.prepare('SELECT count(*) AS n FROM publications').first()).n,s.baseline.publicationCount);
});

test('parser strips a BOM and errors without echoing submitted JSON',()=>{
  assert.deepEqual(parseExperimentInput('\uFEFF{"mode":"prepare"}'),{mode:'prepare'});
  assert.throws(()=>parseExperimentInput('{"token":"secret"'),error=>!error.message.includes('secret'));
});
