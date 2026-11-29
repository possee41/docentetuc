import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFdciCanaryConfigInspector, FDCI_CANARY_CONFIG as C } from './fdci-canary-config-inspector.mjs';

const info=(count,total_pages=1,page=1,total_count=count)=>({count,total_count,page,per_page:100,total_pages});
const envelope=result=>({success:true,errors:[],result});
const bindingVars=(overrides={}, {includeCanaryFlag=true,codeSha=null}={})=>[
  ['FDCI_AUTOMATION_ENABLED','false'],['FDCI_CANARY_TEST_ENABLED','false'],['FDCI_EXTERNAL_ENABLED','false'],
  ['FDCI_PERSONAL_ACTIONS_ENABLED','false'],...(includeCanaryFlag?[['PUBLIC_SNAPSHOT_CANARY_ENABLED','false']]:[]),
  ['JUNTAS_CANARY_DATABASE_ID',C.d1Id],['LEGACY_SYNC_PAUSED','true'],['PUSH_DISPATCH_MODE','disabled'],
  ...(codeSha? [['JUNTAS_CANARY_CODE_SHA',codeSha]]:[]),...Object.entries(overrides),
].map(([name,text])=>({name,type:'plain_text',text}));
function version(id=C.rollbackVersionId,overrides={}){return {id,resources:{script:{etag:overrides.etag??'a'.repeat(64),handlers:['fetch'],
  named_handlers:[{name:'PublicSnapshot',handlers:['class']}]},script_runtime:{compatibility_date:'2026-05-15',
  compatibility_flags:['nodejs_compat'],migration_tag:'public-snapshot-canary-v1',usage_model:'standard'},bindings:[
  {name:'DB',type:'d1',database_id:overrides.d1Id??C.d1Id},
  {name:'PUBLIC_SNAPSHOT',type:'durable_object_namespace',namespace_id:overrides.namespaceId??C.doNamespaceId},
  ...bindingVars(overrides.flags,{includeCanaryFlag:overrides.canaryFlagPresent!==false,
    codeSha:overrides.codeSha??(id===C.rollbackVersionId?C.rollbackCodeSha:null)}),...(overrides.extraBindings||[]),
]}};}
function fixture(overrides={}){
  const activeId=overrides.activeId??'active-canary-version';
  const routes=overrides.routes||[];const domains=overrides.domains||[];
  const records=new Map([
    [`/accounts/${C.accountId}/workers/scripts/${C.worker}/deployments`,{result:{deployments:[{id:'deployment-1',strategy:'percentage',versions:[{version_id:activeId,percentage:100}]}]},result_info:info(1)}],
    [`/accounts/${C.accountId}/workers/scripts/${C.worker}/versions/${activeId}`,{result:version(activeId,overrides.activeVersion)}],
    [`/accounts/${C.accountId}/workers/scripts/${C.worker}/versions/${C.rollbackVersionId}`,{result:version(C.rollbackVersionId,overrides.rollbackVersion)}],
    [`/accounts/${C.accountId}/workers/scripts/${C.worker}/subdomain`,{result:{enabled:overrides.workersDev??true,previews_enabled:overrides.previews??false}}],
    [`/accounts/${C.accountId}/workers/subdomain`,{result:{subdomain:'possee41'}}],
    [`/accounts/${C.accountId}/workers/scripts/${C.worker}/schedules`,{result:{schedules:overrides.crons||[]}}],
    // Captured Cloudflare domains response: errors:null and no total_pages.
    [`/accounts/${C.accountId}/workers/domains`,{errors:null,result:domains,result_info:{page:1,per_page:100,count:domains.length,total_count:domains.length}}],
    ['/zones?account.id=6bbc3dae7e111660f0c835677ceffb69&page=1&per_page=100',{result:[{id:'zone-1'}],result_info:info(1)}],
    ['/zones/zone-1/workers/routes',{result:routes}],
  ]);
  return {records,activeId};
}
async function withEvidence(run){const evidenceDir=await mkdtemp(join(tmpdir(),'fdci-config-inspector-'));try{await run(evidenceDir);}finally{await rm(evidenceDir,{recursive:true,force:true});}}
function makeInspector(evidenceDir,records,{statusFor=()=>200,malformPath=null}={}){
  const calls=[];
  const fetchImpl=async(input,options)=>{
    const url=new URL(input);calls.push({url,options});
    if(options.method!=='GET')throw new Error('non-read method');
    const pathname=url.pathname.replace(/^\/client\/v4/,'');
    const key=pathname+url.search;
    const selected=records.get(key)??records.get(pathname);
    const body=key===malformPath?{success:true,errors:[],result:{}}:
      selected && selected.success === undefined ? {success:true,errors:[],...selected} : selected;
    return new Response(JSON.stringify(body),{status:statusFor(key,pathname)});
  };
  return {inspector:createFdciCanaryConfigInspector({token:'synthetic-token-never-log',fetchImpl,evidenceDir}),calls,fetchImpl};
}

test('verifies active and rollback versions, effective bindings, domains/routes/Cron and workers.dev',async()=>withEvidence(async evidenceDir=>{
  const f=fixture();const {inspector,calls}=makeInspector(evidenceDir,f.records);
  const result=await inspector.inspect();
  assert.equal(result.worker,C.worker);assert.equal(result.activeDeployment.versions[0].versionId,f.activeId);
  assert.equal(result.activeDeployment.versions[0].percentage,100);assert.equal(result.rollbackVersion.id,C.rollbackVersionId);
  assert.equal(result.workersDev.host,`${C.worker}.possee41.workers.dev`);assert.equal(result.workersDev.enabled,true);
  assert.deepEqual(result.crons,[]);assert.deepEqual(result.routes,[]);assert.deepEqual(result.domains,[]);
  assert.ok(calls.length>=9);assert.ok(calls.every(call=>call.options.method==='GET'&&call.options.redirect==='manual'));
  assert.equal(calls.some(call=>call.options.body!==undefined),false);
  const files=await readdir(evidenceDir);assert.equal(files.length,calls.length);
  for(const file of files){const text=await readFile(join(evidenceDir,file),'utf8');assert.equal(text.includes('synthetic-token-never-log'),false);}
}));

test('rejects incorrect D1, Durable Object, FDCI flags, Cron, routes, domains, or preview settings',async()=>withEvidence(async evidenceDir=>{
  const variants=[
    fixture({activeVersion:{d1Id:'production-db'}}),
    fixture({activeVersion:{namespaceId:'production-do'}}),
    fixture({activeVersion:{flags:{FDCI_AUTOMATION_ENABLED:'true'}}}),
    fixture({activeVersion:{flags:{PUBLIC_SNAPSHOT_CANARY_ENABLED:'true'}}}),
    fixture({activeVersion:{flags:{PUBLIC_SNAPSHOT_CANARY_ENABLED:'unexpected'}}}),
    fixture({activeVersion:{flags:{PUBLIC_SNAPSHOT_CANARY_ENABLED:undefined}}}),
    fixture({activeVersion:{flags:{JUNTAS_CANARY_DATABASE_ID:'production-db'}}}),
    fixture({crons:[{cron:'* * * * *'}]}),
    fixture({routes:[{id:'route',pattern:'example.com/*',script:C.worker}]}),
    fixture({domains:[{id:'domain',hostname:'canary.example.com',service:C.worker}]}),
    fixture({previews:true}),
    fixture({workersDev:false}),
    fixture({rollbackVersion:{canaryFlagPresent:false,codeSha:'different-historical-code'}}),
    fixture({rollbackVersion:{flags:{PUBLIC_SNAPSHOT_CANARY_ENABLED:'true'}}}),
    fixture({rollbackVersion:{flags:{PUBLIC_SNAPSHOT_CANARY_ENABLED:'unexpected'}}}),
  ];
  for(const f of variants){const {inspector}=makeInspector(evidenceDir,f.records);await assert.rejects(inspector.inspect());}
}));

test('refuses incomplete or unauthorized responses instead of treating them as no routes or Cron',async()=>withEvidence(async evidenceDir=>{
  const first=fixture();const deploymentsKey=`/accounts/${C.accountId}/workers/scripts/${C.worker}/deployments`;
  for(const status of [401,403]){
    const denied=makeInspector(evidenceDir,first.records,{statusFor:(key,pathname)=>pathname===deploymentsKey?status:200});
    await assert.rejects(denied.inspector.inspect(),new RegExp(`HTTP ${status}`));
  }
  const incomplete=makeInspector(evidenceDir,first.records,{malformPath:`${deploymentsKey}?page=1&per_page=100`});
  await assert.rejects(incomplete.inspector.inspect(),/unsuccessful|incomplete/);
  const inconsistent=fixture();
  const deployment=inconsistent.records.get(deploymentsKey);
  inconsistent.records.set(deploymentsKey,{...deployment,result_info:info(1,0)});
  await assert.rejects(makeInspector(evidenceDir,inconsistent.records).inspector.inspect(),/pagination.*incomplete/);
  const missingPage=fixture();
  const missingPageDomains=`/accounts/${C.accountId}/workers/domains`;
  missingPage.records.set(missingPageDomains,{errors:null,result:[],result_info:{page:1,per_page:100,count:0,total_count:1}});
  await assert.rejects(makeInspector(evidenceDir,missingPage.records).inspector.inspect(),/pagination.*returned 0 of 1/);
  const domainError=fixture();
  domainError.records.set(missingPageDomains,{errors:[{code:1000,message:'synthetic'}],result:[],result_info:{page:1,per_page:100,count:0,total_count:0}});
  await assert.rejects(makeInspector(evidenceDir,domainError.records).inspector.inspect(),/unsuccessful/);
  const malformedOtherEnvelope=fixture();
  const deploymentsRecord=malformedOtherEnvelope.records.get(deploymentsKey);
  malformedOtherEnvelope.records.set(deploymentsKey,{...deploymentsRecord,errors:null});
  await assert.rejects(makeInspector(evidenceDir,malformedOtherEnvelope.records).inspector.inspect(),/unsuccessful/);
  const inconsistentDomains=fixture();
  inconsistentDomains.records.set(missingPageDomains,{errors:null,result:[],result_info:{page:1,per_page:100,count:0,total_count:101,total_pages:1}});
  await assert.rejects(makeInspector(evidenceDir,inconsistentDomains.records).inspector.inspect(),/pagination.*inconsistent/);
  await assert.rejects(makeInspector(evidenceDir,first.records,{malformPath:'/zones/zone-1/workers/routes'}).inspector.inspect(),/routes response omitted its result array/);
}));

test('processes paged APIs and accepts the documented unpaged Worker routes shape',async()=>withEvidence(async evidenceDir=>{
  const f=fixture();
  const deploymentsPath=`/accounts/${C.accountId}/workers/scripts/${C.worker}/deployments`;
  const first=f.records.get(deploymentsPath);
  const deploymentRows=[...first.result.deployments,...Array.from({length:99},(_,i)=>({id:`older-${i}`,strategy:'percentage',versions:[{version_id:'other-version',percentage:100}]}))];
  f.records.set(`${deploymentsPath}?page=1&per_page=100`,{result:{deployments:deploymentRows},result_info:info(100,2,1,101)});
  f.records.set(`${deploymentsPath}?page=2&per_page=100`,{result:{deployments:[{id:'older-last',strategy:'percentage',versions:[{version_id:'other-version',percentage:100}]}]},result_info:info(1,2,2,101)});
  f.records.set(`/accounts/${C.accountId}/workers/scripts/${C.worker}/versions/other-version`,{result:version('other-version')});
  const domainsPath=`/accounts/${C.accountId}/workers/domains`;
  const zonePath='/zones?account.id=6bbc3dae7e111660f0c835677ceffb69&page=1&per_page=100';
  f.records.set(`${domainsPath}?page=1&per_page=100`,{errors:null,result:Array.from({length:100},(_,i)=>({id:`domain-${i}`,hostname:`d${i}.example`,service:'other-worker'})),result_info:{page:1,per_page:100,count:100,total_count:101}});
  f.records.set(`${domainsPath}?page=2&per_page=100`,{errors:null,result:[{id:'domain-other',hostname:'other.example',service:'other-worker'}],result_info:{page:2,per_page:100,count:1,total_count:101}});
  const zoneRows=Array.from({length:100},(_,i)=>({id:`zone-${i+1}`}));
  f.records.set(zonePath,{result:zoneRows,result_info:info(100,2,1,101)});
  f.records.set('/zones?account.id=6bbc3dae7e111660f0c835677ceffb69&page=2&per_page=100',{result:[{id:'zone-101'}],result_info:info(1,2,2,101)});
  for(const zone of [...zoneRows,{id:'zone-101'}])f.records.set(`/zones/${zone.id}/workers/routes`,{result:[]});
  f.records.set('/zones/zone-1/workers/routes',{result:[{id:'route-a',pattern:'other.example/*',script:'other-worker'}]});
  const {inspector,calls}=makeInspector(evidenceDir,f.records);await inspector.inspect();
  assert.ok(calls.some(call=>call.url.searchParams.get('page')==='2'));
  assert.equal(calls.filter(call=>call.url.pathname.endsWith(domainsPath)).length,2);
  assert.equal(calls.filter(call=>call.url.pathname.endsWith('/zones')).length,2);
  const routeCalls=calls.filter(call=>call.url.pathname.endsWith('/workers/routes'));
  assert.equal(routeCalls.length,101);
  assert.ok(routeCalls.every(call=>call.url.search===''));
}));

test('only the pinned historical rollback may omit the measurement flag; predeploy requires it at 100%',async()=>withEvidence(async evidenceDir=>{
  const historical=fixture({activeId:C.rollbackVersionId,rollbackVersion:{canaryFlagPresent:false}});
  const transport=makeInspector(evidenceDir,historical.records);
  const result=await createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:transport.fetchImpl,requireRollbackActive:true}).inspect();
  assert.deepEqual(result.activeDeployment.versions.map(v=>[v.versionId,v.percentage]),[[C.rollbackVersionId,100]]);
  assert.equal(result.rollbackVersion.settings.fdciFlags.PUBLIC_SNAPSHOT_CANARY_ENABLED,'absent-in-verified-historical-code');
  const notRollback=fixture();
  const notRollbackTransport=makeInspector(evidenceDir,notRollback.records);
  await assert.rejects(createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:notRollbackTransport.fetchImpl,requireRollbackActive:true}).inspect(),/authorized rollback version at 100%/);
  const split=fixture({activeId:C.rollbackVersionId});
  split.records.set(`/accounts/${C.accountId}/workers/scripts/${C.worker}/deployments`,
    {result:{deployments:[{id:'deployment-1',strategy:'percentage',versions:[
      {version_id:C.rollbackVersionId,percentage:50},{version_id:'candidate-version',percentage:50}]}]},result_info:info(1)});
  const splitTransport=makeInspector(evidenceDir,split.records);
  await assert.rejects(createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:splitTransport.fetchImpl,requireRollbackActive:true}).inspect(),/authorized rollback version at 100%/);
}));

test('secret-cleanup deployment may omit the flag only when it matches verified rollback code',async()=>withEvidence(async evidenceDir=>{
  const newId='5b8e5e4a-1c66-4ae5-90a2-9173e70af090';
  const safe=fixture({activeId:newId,activeVersion:{canaryFlagPresent:false,codeSha:C.rollbackCodeSha}});
  const result=await createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:makeInspector(evidenceDir,safe.records).fetchImpl,allowVerifiedRollbackCode:true}).inspect();
  assert.equal(result.activeDeployment.versions[0].settings.fdciFlags.PUBLIC_SNAPSHOT_CANARY_ENABLED,
    'absent-in-verified-historical-code');
  const wrong=fixture({activeId:newId,activeVersion:{canaryFlagPresent:false,codeSha:'different-code-sha'}});
  await assert.rejects(createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:makeInspector(evidenceDir,wrong.records).fetchImpl,allowVerifiedRollbackCode:true}).inspect(),
  /New Canary candidate must explicitly keep measurements disabled/);
  const armed=fixture({activeId:newId,activeVersion:{canaryFlagPresent:true,flags:{PUBLIC_SNAPSHOT_CANARY_ENABLED:'true'},codeSha:C.rollbackCodeSha}});
  await assert.rejects(createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:makeInspector(evidenceDir,armed.records).fetchImpl,allowVerifiedRollbackCode:true}).inspect(),
  /Verified rollback code must have the Canary flag absent or explicitly false/);
}));

test('pinned cleanup version is verified against rollback bindings and stays inactive during preparation',async()=>withEvidence(async evidenceDir=>{
  const cleanupId='6c6c667e-8ebc-4596-a179-e327c3176330';
  const active=fixture({activeId:C.rollbackVersionId,rollbackVersion:{extraBindings:[
    {name:'EXISTING_SECRET',type:'secret_text'},{name:'PUBLIC_SNAPSHOT_CANARY_SECRET',type:'secret_text'}]}});
  const path=`/accounts/${C.accountId}/workers/scripts/${C.worker}/versions/${cleanupId}`;
  const rollback=active.records.get(`/accounts/${C.accountId}/workers/scripts/${C.worker}/versions/${C.rollbackVersionId}`).result;
  active.records.set(path,{result:version(cleanupId,{codeSha:C.rollbackCodeSha,extraBindings:[
    ...rollback.resources.bindings.filter(binding=>binding.type==='secret_text'&&binding.name!=='PUBLIC_SNAPSHOT_CANARY_SECRET'),
  ]})});
  const inactiveTransport=makeInspector(evidenceDir,active.records);
  const inactive=await createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:inactiveTransport.fetchImpl,allowVerifiedRollbackCode:true,expectedCleanupVersionId:cleanupId}).inspect();
  assert.equal(inactive.activeDeployment.versions[0].versionId,C.rollbackVersionId);
  assert.equal(inactive.cleanupVersion.id,cleanupId);assert.equal(inactive.cleanupVersion.secretAbsent,true);
  assert.deepEqual(inactive.cleanupVersion.bindingNames.sort(),rollback.resources.bindings
    .filter(binding=>binding.name!=='PUBLIC_SNAPSHOT_CANARY_SECRET').map(binding=>binding.name).sort());

  const activeCleanup=fixture({activeId:cleanupId,activeVersion:{codeSha:C.rollbackCodeSha}});
  activeCleanup.records.set(path,{result:version(cleanupId,{codeSha:C.rollbackCodeSha})});
  const deployed=await createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:makeInspector(evidenceDir,activeCleanup.records).fetchImpl,allowVerifiedRollbackCode:true,
    expectedCleanupVersionId:cleanupId,cleanupVersionActive:true}).inspect();
  assert.equal(deployed.activeDeployment.versions[0].versionId,cleanupId);
  assert.equal(deployed.cleanupVersion.secretAbsent,true);

  const variants=[
    version(cleanupId,{codeSha:'different-code'}),
    version(cleanupId,{codeSha:C.rollbackCodeSha,canaryFlagPresent:true,flags:{PUBLIC_SNAPSHOT_CANARY_ENABLED:'true'}}),
    version(cleanupId,{codeSha:C.rollbackCodeSha,extraBindings:[{name:'PUBLIC_SNAPSHOT_CANARY_SECRET',type:'secret_text'}]}),
    version(cleanupId,{codeSha:C.rollbackCodeSha,extraBindings:[{name:'EXTRA_BINDING',type:'plain_text',text:'unexpected'}]}),
    version(cleanupId,{codeSha:C.rollbackCodeSha,etag:'b'.repeat(64)}),
  ];
  for(const candidate of variants){
    const records=new Map(active.records);records.set(path,{result:candidate});
    await assert.rejects(createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
      fetchImpl:makeInspector(evidenceDir,records).fetchImpl,allowVerifiedRollbackCode:true,
      expectedCleanupVersionId:cleanupId}).inspect());
  }
  const prematurelyActive=fixture({activeId:cleanupId,activeVersion:{codeSha:C.rollbackCodeSha}});
  prematurelyActive.records.set(path,{result:version(cleanupId,{codeSha:C.rollbackCodeSha})});
  await assert.rejects(createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:makeInspector(evidenceDir,prematurelyActive.records).fetchImpl,allowVerifiedRollbackCode:true,
    expectedCleanupVersionId:cleanupId}).inspect(),/remain active at 100%/);
}));

test('rollback preflight accepts only the pinned measurement version with its single authorized flag armed',async()=>withEvidence(async evidenceDir=>{
  const versionId='5b8e5e4a-1c66-4ae5-90a2-9173e70af090';
  const armed=fixture({activeId:versionId,activeVersion:{flags:{PUBLIC_SNAPSHOT_CANARY_ENABLED:'true'}}});
  const transport=makeInspector(evidenceDir,armed.records);
  const result=await createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,fetchImpl:transport.fetchImpl,
    allowedMeasurementVersionId:versionId}).inspect();
  assert.deepEqual(result.activeDeployment.versions.map(({versionId:id,percentage})=>[id,percentage]),[[versionId,100]]);
  assert.equal(result.activeDeployment.versions[0].settings.fdciFlags.PUBLIC_SNAPSHOT_CANARY_ENABLED,'true');
  const unpinned=fixture({activeVersion:{flags:{PUBLIC_SNAPSHOT_CANARY_ENABLED:'true'}}});
  await assert.rejects(createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:makeInspector(evidenceDir,unpinned.records).fetchImpl}).inspect(),/New Canary candidate must explicitly keep measurements disabled/);
  const otherFlag=fixture({activeId:versionId,activeVersion:{flags:{PUBLIC_SNAPSHOT_CANARY_ENABLED:'true',FDCI_AUTOMATION_ENABLED:'true'}}});
  await assert.rejects(createFdciCanaryConfigInspector({token:'synthetic-token',evidenceDir,
    fetchImpl:makeInspector(evidenceDir,otherFlag.records).fetchImpl,allowedMeasurementVersionId:versionId}).inspect(),/FDCI_AUTOMATION_ENABLED must remain disabled/);
}));

test('redacts secret binding values in saved Cloudflare responses',async()=>withEvidence(async evidenceDir=>{
  const f=fixture({activeVersion:{extraBindings:[{name:'BETTER_AUTH_SECRET',type:'plain_text',text:'must-not-be-saved'}]}});
  const {inspector}=makeInspector(evidenceDir,f.records);await inspector.inspect();
  const files=await readdir(evidenceDir);
  const contents=await Promise.all(files.map(file=>readFile(join(evidenceDir,file),'utf8')));
  assert.equal(contents.join('').includes('must-not-be-saved'),false);
}));

test('stops if evidence cannot be written',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'fdci-config-evidence-error-'));
  const file=join(dir,'not-a-directory');await writeFile(file,'');let calls=0;
  try{
    const {inspector}=makeInspector(file,fixture().records);
    await assert.rejects(inspector.inspect(),/evidence could not be recorded/);calls=1;
  }finally{await rm(dir,{recursive:true,force:true});}
  assert.equal(calls,1);
});
