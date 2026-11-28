import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CANARY_DO_TARGET, createCanaryDoInspector, verifyCanaryDoStorageEvidence } from './public-snapshot-canary-do-inspector.mjs';

const token='synthetic-do-api-token', canarySecret='synthetic-temporary-canary-secret';
const objectId='a'.repeat(64);
const page=(result,cursor=null,total=result.length)=>({success:true,errors:[],result,result_info:{count:result.length,total_count:total,cursor}});
const object=(id,hasStoredData=false)=>({id,hasStoredData});
const identity=(id=objectId,extra={})=>({kind:'fdci-canary-do-identity-v1',worker:CANARY_DO_TARGET.worker,
  namespaceId:CANARY_DO_TARGET.namespaceId,bindingName:'PUBLIC_SNAPSHOT',logicalName:CANARY_DO_TARGET.logicalName,
  objectId:id,runtimeName:CANARY_DO_TARGET.logicalName,nameMatches:true,derivedBy:'env.PUBLIC_SNAPSHOT.idFromName',
  database:{name:'docentetuc-sources-canary-1-2',id:'0979f2c2-0e96-4b5c-811b-adcccc2dbd6d',verified:true},
  effects:{doGet:false,doFetch:false,rpc:false,d1Writes:0,doStorageWrites:0},...extra});
async function withEvidence(run){
  const evidenceDir=await mkdtemp(join(tmpdir(),'fdci-do-inspector-'));
  try{await run(evidenceDir);}finally{await rm(evidenceDir,{recursive:true,force:true});}
}
function makeFetch({identityBody=identity(),identityStatus=200,apiResponses=[page([object(objectId)])],apiStatus=200}={}){
  const requests=[];let apiIndex=0;
  const fetchImpl=async(input,options)=>{
    const url=new URL(input);requests.push({url,options});
    if(url.pathname===CANARY_DO_TARGET.identityPath)return new Response(JSON.stringify(identityBody),{status:identityStatus});
    const responseBody=apiResponses[Math.min(apiIndex++,apiResponses.length-1)];
    return new Response(JSON.stringify(responseBody),{status:apiStatus});
  };
  return {fetchImpl,requests};
}
function inspector(evidenceDir,fetchImpl,namespaceId=CANARY_DO_TARGET.namespaceId){
  return createCanaryDoInspector({token,canarySecret,namespaceId,evidenceDir,fetchImpl});
}

test('derives the real object ID from the authenticated Canary runtime and verifies empty storage',async()=>withEvidence(async evidenceDir=>{
  const {fetchImpl,requests}=makeFetch();
  const result=await inspector(evidenceDir,fetchImpl).inspect();
  assert.equal(requests[0].url.origin,`https://${CANARY_DO_TARGET.worker}.possee41.workers.dev`);
  assert.equal(requests[0].url.pathname,CANARY_DO_TARGET.identityPath);
  assert.equal(requests[0].options.method,'POST');assert.equal(requests[0].options.redirect,'manual');
  assert.equal(requests[0].options.headers['X-DT-Canary-Secret'],canarySecret);
  assert.equal(requests[1].url.pathname,`/client/v4/accounts/6bbc3dae7e111660f0c835677ceffb69/workers/durable_objects/namespaces/${CANARY_DO_TARGET.namespaceId}/objects`);
  assert.equal(result.objectId,objectId);assert.equal(result.logicalName,CANARY_DO_TARGET.logicalName);
  assert.equal(result.logicalIdMappingVerified,true);assert.equal(result.hasStoredData,false);
  assert.equal(await verifyCanaryDoStorageEvidence(result),true);
}));

test('rejects data in the runtime-identified object',async()=>withEvidence(async evidenceDir=>{
  const {fetchImpl}=makeFetch({apiResponses:[page([object(objectId,true)])]});
  await assert.rejects(inspector(evidenceDir,fetchImpl).inspect(),/contains stored data/);
}));

test('rejects a namespace other than the fixed Canary namespace',async()=>withEvidence(async evidenceDir=>{
  assert.throws(()=>inspector(evidenceDir,async()=>new Response(), 'wrong-namespace'),/Only the authorized Canary namespace/);
}));

test('rejects an object ID from the runtime if absent from the complete namespace inventory',async()=>withEvidence(async evidenceDir=>{
  const {fetchImpl}=makeFetch({apiResponses:[page([object('b'.repeat(64))])]});
  await assert.rejects(inspector(evidenceDir,fetchImpl).inspect(),/unknown or ambiguous/);
}));

test('follows every cursor page before matching the runtime ID',async()=>withEvidence(async evidenceDir=>{
  const {fetchImpl,requests}=makeFetch({apiResponses:[page([object('b'.repeat(64))],'cursor-2',2),page([object(objectId)],null,2)]});
  const result=await inspector(evidenceDir,fetchImpl).inspect();
  assert.equal(requests.length,3);assert.equal(requests[1].url.searchParams.get('limit'),'1000');
  assert.equal(requests[2].url.searchParams.get('cursor'),'cursor-2');assert.equal(result.hasStoredData,false);
  const record=JSON.parse(await readFile(result.evidenceFile,'utf8'));
  assert.equal(record.pages.length,2);assert.equal(record.totalCount,2);assert.equal(record.identityEvidence.file,result.identityEvidence.file);
}));

test('replays anonymized captured pages including the empty terminal cursor',async()=>withEvidence(async evidenceDir=>{
  const otherId='b'.repeat(64);
  const capturedFirstPage={success:true,errors:null,messages:null,
    result:[object(otherId),object(objectId)],result_info:{count:2,cursor:objectId}};
  const capturedFinalPage={result:[],success:true,errors:null,messages:null,result_info:{count:0,cursor:''}};
  const {fetchImpl,requests}=makeFetch({apiResponses:[capturedFirstPage,capturedFinalPage]});
  const evidence=await inspector(evidenceDir,fetchImpl).inspect();
  assert.equal(requests.length,3);
  assert.equal(requests[2].url.searchParams.get('cursor'),objectId);
  assert.equal(evidence.objectId,objectId);
  assert.equal(evidence.hasStoredData,false);
  assert.equal(await verifyCanaryDoStorageEvidence(evidence),true);
  const record=JSON.parse(await readFile(evidence.evidenceFile,'utf8'));
  assert.equal(record.totalCount,null);
  assert.equal(record.pages.length,2);
  assert.equal(record.pages[0].response.errors,null);
  assert.equal(record.pages[0].response.result_info.total_count,undefined);
  assert.equal(record.pages[1].response.result_info.cursor,'');
  record.pages[1].response.result_info.cursor=17;
  record.pages[1].rawBody=JSON.stringify(record.pages[1].response);
  let bytes=Buffer.from(JSON.stringify(record));
  await writeFile(evidence.evidenceFile,bytes);
  await assert.rejects(verifyCanaryDoStorageEvidence({...evidence,
    sha256:createHash('sha256').update(bytes).digest('hex')}),/DO evidence page 2 rejected field result_info.cursor/);
  record.pages[1].response.result_info.cursor='';
  record.pages[1].rawBody=JSON.stringify(record.pages[1].response);
  record.pages=record.pages.slice(0,1);
  bytes=Buffer.from(JSON.stringify(record));
  await writeFile(evidence.evidenceFile,bytes);
  await assert.rejects(verifyCanaryDoStorageEvidence({...evidence,
    sha256:createHash('sha256').update(bytes).digest('hex')}),/stopped before the final page/);
}));

test('identifies the failing field and API page without exposing response content',async()=>withEvidence(async evidenceDir=>{
  const {fetchImpl}=makeFetch({apiResponses:[
    {success:true,errors:null,messages:null,result:[object(objectId)],result_info:{count:1,cursor:objectId}},
    {success:true,errors:null,messages:null,result:[],result_info:{count:0,cursor:17}},
  ]});
  await assert.rejects(inspector(evidenceDir,fetchImpl).inspect(),/Cloudflare DO page 2 rejected field result_info\.cursor/);
}));

test('rejects incomplete API response envelopes and omitted storage state',async()=>withEvidence(async evidenceDir=>{
  for(const body of [
    {success:true,errors:[],result:[object(objectId)]},
    page([{id:objectId}],null,1),
    {...page([object(objectId)]),success:false},
  ]){const {fetchImpl}=makeFetch({apiResponses:[body]});await assert.rejects(inspector(evidenceDir,fetchImpl).inspect());}
}));

test('rejects incorrect or incomplete runtime identity evidence',async()=>withEvidence(async evidenceDir=>{
  for(const body of [identity(objectId,{nameMatches:false}),identity(objectId,{namespaceId:'wrong'}),{kind:'incomplete'}]){
    const {fetchImpl,requests}=makeFetch({identityBody:body});
    await assert.rejects(inspector(evidenceDir,fetchImpl).inspect());assert.equal(requests.length,1);
  }
}));

test('records and rejects identity or API HTTP 401 and 403',async()=>withEvidence(async evidenceDir=>{
  for(const status of [401,403]){
    const identityFailure=makeFetch({identityStatus:status});
    await assert.rejects(inspector(evidenceDir,identityFailure.fetchImpl).inspect(),new RegExp(`identity returned HTTP ${status}`));
    const apiFailure=makeFetch({apiStatus:status,apiResponses:[{success:false,errors:[],result:[]}]});
    await assert.rejects(inspector(evidenceDir,apiFailure.fetchImpl).inspect(),new RegExp(`HTTP ${status}`));
  }
}));

test('fails closed when identity evidence cannot be written',async()=>{
  const root=await mkdtemp(join(tmpdir(),'fdci-do-evidence-failure-'));
  const file=join(root,'not-a-directory');await writeFile(file,'');let calls=0;
  try{await assert.rejects(inspector(file,async()=>{calls++;return new Response(JSON.stringify(identity()));}).inspect(),/identity evidence could not be recorded/);assert.equal(calls,1);}
  finally{await rm(root,{recursive:true,force:true});}
});

test('rejects manual storageEmpty assertions without persisted inspector evidence',async()=>{
  await assert.rejects(verifyCanaryDoStorageEvidence({storageEmpty:true}),/Cloudflare DO API evidence is required/);
});

test('runtime identity and API evidence redact credentials',async()=>withEvidence(async evidenceDir=>{
  const {fetchImpl}=makeFetch({identityBody:identity(objectId,{debug:canarySecret}),apiResponses:[{...page([object(objectId)]),debug:token}]});
  const result=await inspector(evidenceDir,fetchImpl).inspect();
  const inventory=await readFile(result.evidenceFile,'utf8');
  const identityEvidence=await readFile(result.identityEvidence.file,'utf8');
  assert.equal(inventory.includes(token),false);assert.equal(inventory.includes(canarySecret),false);
  assert.equal(identityEvidence.includes(token),false);assert.equal(identityEvidence.includes(canarySecret),false);
}));
