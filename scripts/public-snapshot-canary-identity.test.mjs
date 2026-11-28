import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { canaryFetch } from '../lib/public-snapshot-canary.ts';
import { FDCI_CANARY_CONFIG as C } from './fdci-canary-config-inspector.mjs';
import { CANARY_DO_TARGET } from './public-snapshot-canary-do-inspector.mjs';

const require=createRequire(realpathSync('node_modules/wrangler/package.json'));
const {build}=require('esbuild');
const secret='temporary-test-secret';
const idValue='c'.repeat(64);
function environment({identity={database_name:'docentetuc-sources-canary-1-2',database_id:'0979f2c2-0e96-4b5c-811b-adcccc2dbd6d'},secretValue=secret}={}){
  const calls={idFromName:[],get:0,d1Reads:0,productionFetch:0};
  const env={PUBLIC_SNAPSHOT_CANARY_SECRET:secretValue,JUNTAS_CANARY_DATABASE_ID:'0979f2c2-0e96-4b5c-811b-adcccc2dbd6d',
    PUBLIC_SNAPSHOT_CANARY_ENABLED:'false',PUBLIC_SNAPSHOT_CANARY_UNTIL:'',
    DB:{prepare(sql){assert.equal(sql,'SELECT database_name, database_id FROM import_gateway_identity WHERE id=1');return {first:async()=>{calls.d1Reads++;return identity;}}},
      exec(){throw new Error('D1 writes are forbidden');}},
    PUBLIC_SNAPSHOT:{idFromName(name){calls.idFromName.push(name);return {name,toString:()=>idValue};},get(){calls.get++;throw new Error('DO get must not be called');}}};
  return {env,calls};
}
const request=(body='{}',token=secret,url=`https://canary.test${CANARY_DO_TARGET.identityPath}`)=>new Request(url,{method:'POST',headers:{'X-DT-Canary-Secret':token,'content-type':'application/json'},body});

test('closed-window diagnostic returns deterministic ID from the real namespace binding without invoking the DO',async()=>{
  const {env,calls}=environment();
  const forward=async()=>{calls.productionFetch++;return new Response('production');};
  const one=await canaryFetch(request(JSON.stringify({name:'attacker-name',id:'attacker-id'})),env,forward);
  const two=await canaryFetch(request(),env,forward);
  assert.equal(one.status,200);assert.equal(two.status,200);
  const result=await one.json();assert.equal(result.logicalName,'public-app-v1');assert.equal(result.objectId,idValue);
  assert.equal(result.runtimeName,'public-app-v1');assert.equal(result.nameMatches,true);
  assert.equal(result.worker,C.worker);assert.equal(result.namespaceId,CANARY_DO_TARGET.namespaceId);
  assert.equal(result.version,null);assert.deepEqual(result.effects,{doGet:false,doFetch:false,rpc:false,d1Writes:0,doStorageWrites:0});
  assert.deepEqual(calls.idFromName,['public-app-v1','public-app-v1']);
  assert.equal(calls.get,0);assert.equal(calls.d1Reads,2);assert.equal(calls.productionFetch,0);
  assert.equal(one.headers.get('cache-control'),'no-store');
});

test('rejects wrong credentials, wrong effective D1 identity, query inputs and non-POST requests',async()=>{
  const denied=environment();
  assert.equal((await canaryFetch(request('{}','wrong'),denied.env,async()=>new Response('forward'))).status,403);
  assert.equal(denied.calls.idFromName.length,0);assert.equal(denied.calls.d1Reads,0);
  const wrongDb=environment({identity:{database_name:'production-db',database_id:'production'}});
  assert.equal((await canaryFetch(request(),wrongDb.env,async()=>new Response('forward'))).status,403);
  assert.equal(wrongDb.calls.idFromName.length,0);
  const query=environment();
  assert.equal((await canaryFetch(request('{"name":"x"}',secret,`https://canary.test${CANARY_DO_TARGET.identityPath}?name=x`),query.env,async()=>new Response('forward'))).status,403);
  assert.equal(query.calls.idFromName.length,0);
  const get=environment();
  assert.equal((await canaryFetch(new Request(`https://canary.test${CANARY_DO_TARGET.identityPath}`,{headers:{'X-DT-Canary-Secret':secret}}),get.env,async()=>new Response('forward'))).status,403);
  assert.equal(get.calls.idFromName.length,0);
});

test('diagnostic is present only in the isolated Canary bundle, never the production snapshot bundle',async()=>{
  const options={bundle:true,write:false,format:'esm',platform:'browser',target:'es2022',external:['node:buffer']};
  const [production,canary]=await Promise.all([
    build({...options,entryPoints:['lib/public-snapshot.ts']}),
    build({...options,entryPoints:['lib/public-snapshot-canary.ts']}),
  ]);
  const productionText=production.outputFiles.map(file=>file.text).join('\n');
  const canaryText=canary.outputFiles.map(file=>file.text).join('\n');
  assert.equal(productionText.includes(CANARY_DO_TARGET.identityPath),false);
  assert.equal(canaryText.includes(CANARY_DO_TARGET.identityPath),true);
  assert.equal(readFileSync('scripts/worker-entry.mjs','utf8').includes('public-snapshot-canary'),false);
});
