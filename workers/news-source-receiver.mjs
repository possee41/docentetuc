// Called only after the shared gateway verifies authentication, identity and lease owner.
import { importNewsCandidates, NEWS_SOURCES } from '../lib/news-discovery.ts';
import { normalizeNewsSourceUrl } from '../lib/news-editorial.ts';
import { configuredDatabaseBackend } from '../lib/private-auth-settings.ts';
import { checkTursoFreeResourceBudget } from './turso-resource-budget.mjs';
import { purgeExpiredNews } from '../lib/news-retention.ts';
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
async function newsDatabase(env) {
 if(configuredDatabaseBackend(env)!=='turso') {
  if(!env.DB) throw new Error('NEWS_DATABASE_UNAVAILABLE');
  return {database:env.DB,close:()=>{}};
 }
 if(env.__NEWS_PRIVATE_DATABASE) return {database:env.__NEWS_PRIVATE_DATABASE,close:()=>{}};
 const budget=await checkTursoFreeResourceBudget(env);
 if(!budget.ok) throw new Error('NEWS_RESOURCE_BUDGET_BLOCKED');
 const [{ createClient },{ privateDatabaseFor }] = await Promise.all([
  import('@libsql/client/web'),import('../lib/private-database-factory.ts')]);
 const client=createClient({url:env.TURSO_PRIVATE_DATABASE_URL,authToken:env.TURSO_PRIVATE_AUTH_TOKEN});
 return {database:privateDatabaseFor({AUTH_DATABASE_BACKEND:'turso',TURSO_PRIVATE_DATABASE_URL:env.TURSO_PRIVATE_DATABASE_URL,
  TURSO_PRIVATE_AUTH_TOKEN:env.TURSO_PRIVATE_AUTH_TOKEN},()=>client),close:()=>client.close()};
}
const STATUS_VALUES=new Set(['success','partial','failed']);
export function validNewsStatus(body){
 if(!body||body.mode!=='status'||!STATUS_VALUES.has(body.status)||typeof body.observedAt!=='string'||!Number.isFinite(Date.parse(body.observedAt))||
    !Number.isSafeInteger(body.pendingCandidates)||body.pendingCandidates<0||body.pendingCandidates>100000||
    !Array.isArray(body.sources)||body.sources.length>50)return false;
 let bytes=0;try{bytes=new TextEncoder().encode(JSON.stringify(body.sources)).byteLength;}catch{return false;}
 return bytes<=50_000&&body.sources.every(source=>source&&typeof source==='object'&&!Array.isArray(source)&&
   typeof source.key==='string'&&source.key.length>0&&source.key.length<=80&&
   typeof source.status==='string'&&source.status.length>0&&source.status.length<=40&&
   Number.isSafeInteger(source.articles)&&source.articles>=0&&
   (source.latestPublishedAt===null||typeof source.latestPublishedAt==='string'&&Number.isFinite(Date.parse(source.latestPublishedAt)))&&
   (source.errorType===null||source.errorType===undefined||typeof source.errorType==='string'&&source.errorType.length<=80));
}
// The collector's durable health is written only after authentication and the
// same expiring lease that guarded the source reads. Never accept arbitrary SQL.
// Each successful/failed status write also applies the 48h physical News
// retention in the same private Turso database; its outbox triggers propagate
// tombstones to the public projection without new schedules or HTTP requests.
export async function storeNewsStatus(env,body){
 if(!validNewsStatus(body))throw Error('NEWS_STATUS_INVALID');
 const observedAt=new Date(body.observedAt).toISOString(),updatedAt=new Date().toISOString();
 const store=await newsDatabase(env);
 try{
  let retention, retentionFailed=false;
  try{retention=await purgeExpiredNews(store.database,new Date(observedAt));}
  catch{retentionFailed=true;}
  const effectiveStatus=retentionFailed?'failed':body.status;
  const lastSuccess=effectiveStatus==='success'?observedAt:null;
  await store.database.prepare(`INSERT INTO news_sync_status(id,last_attempt_at,last_successful_at,status,sources_json,pending_candidates,updated_at)
   VALUES(1,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET last_attempt_at=excluded.last_attempt_at,
   last_successful_at=COALESCE(excluded.last_successful_at,news_sync_status.last_successful_at),
   status=excluded.status,sources_json=excluded.sources_json,pending_candidates=excluded.pending_candidates,updated_at=excluded.updated_at`)
   .bind(observedAt,lastSuccess,effectiveStatus,JSON.stringify(body.sources),body.pendingCandidates,updatedAt).run();
  if(retentionFailed)throw Error('NEWS_RETENTION_FAILED');
  return retention;
 }finally{store.close();}
}
const newsReceiver = {async fetch(request,env){
 if(request.method!=='POST')return reply({error:'METHOD_NOT_ALLOWED'},405);
 if(!request.headers.get('content-type')?.startsWith('application/json'))return reply({error:'JSON_REQUIRED'},415);
 let body;try{
  if(Number(request.headers.get('content-length')||0)>100000)return reply({error:'TOO_LARGE'},413);
  const reader=request.body?.getReader();if(!reader)return reply({error:'INVALID_BODY'},400);
  let bytes=0,text='';const decoder=new TextDecoder('utf-8',{fatal:true});
  while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>100000){await reader.cancel();return reply({error:'TOO_LARGE'},413);}text+=decoder.decode(value,{stream:true});}
  body=JSON.parse(text+decoder.decode());
 }catch{return reply({error:'INVALID_JSON'},400);}
 if(body?.mode==='status'){
  try{const retention=await storeNewsStatus(env,body);return reply({status:'OK',retention});}
  catch(error){return reply({error:error?.message==='NEWS_STATUS_INVALID'?'INVALID_STATUS':error?.message==='NEWS_RETENTION_FAILED'?'NEWS_RETENTION_FAILED':'NEWS_STATUS_PERSISTENCE_FAILED'},error?.message==='NEWS_STATUS_INVALID'?400:503);}
 }
 if(!body||!Array.isArray(body.articles)||body.articles.length<1||body.articles.length>5||body.maxCandidates!==1)return reply({error:'INVALID_BATCH'},400);
 const articles=[];
 for(const input of body.articles){
  const feed=NEWS_SOURCES.find(f=>f.key===input?.feedKey),url=normalizeNewsSourceUrl(input?.url);
  if(!feed||!url||new URL(url).hostname!==feed.host||typeof input.title!=='string'||!input.title.trim()||input.title.length>160||
   typeof input.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(input.fingerprint)||
   input.summary!=null&&typeof input.summary!=='string'||typeof input.summary==='string'&&input.summary.length>600||
   !['publishedAt','updatedAt'].every(k=>typeof input[k]==='string'&&Number.isFinite(Date.parse(input[k]))))return reply({error:'ARTICLE_INVALID'},400);
  articles.push({feed,url,title:input.title.trim(),fingerprint:input.fingerprint,publishedAt:new Date(input.publishedAt).toISOString(),updatedAt:new Date(input.updatedAt).toISOString(),
    ...(typeof input.summary==='string'&&input.summary.trim()?{summary:input.summary.trim().slice(0,600)}:{})});
 }
 const autoPublish=env.NEWS_AUTO_PUBLISH==='1'; let store;
 try{store=await newsDatabase(env);const result=await importNewsCandidates(store.database,articles,new Date(),1,{autoPublish});
   return reply({status:'OK',result,totalReceived:articles.length,autoPublish,notifications:false});}
 catch{return reply({error:'NEWS_PERSISTENCE_FAILED'},503);}
 finally{store?.close();}
}};

export default newsReceiver;
