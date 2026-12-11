// Called only after the shared gateway verifies authentication, identity and lease owner.
import { importNewsCandidates, NEWS_SOURCES } from '../lib/news-discovery.ts';
import { normalizeNewsSourceUrl } from '../lib/news-editorial.ts';
import { configuredDatabaseBackend } from '../lib/private-auth-settings.ts';
import { checkTursoFreeResourceBudget } from './turso-resource-budget.mjs';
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
