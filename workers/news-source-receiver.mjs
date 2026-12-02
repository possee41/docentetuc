// Called only after the shared gateway verifies authentication, identity and lease owner.
import { importNewsCandidates, NEWS_SOURCES } from '../lib/news-discovery.ts';
import { normalizeNewsSourceUrl } from '../lib/news-editorial.ts';
import { reserveNewsCandidateQuota } from '../lib/news-quota.ts';
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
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
  const stamp=typeof body.observedAt==='string'&&Number.isFinite(Date.parse(body.observedAt))?new Date(body.observedAt).toISOString():null;
  if(!stamp||!['success','partial','failed'].includes(body.status)||!Array.isArray(body.sources)||body.sources.length>20||
    !Number.isSafeInteger(body.pendingCandidates)||body.pendingCandidates<0||body.pendingCandidates>10000)return reply({error:'STATUS_INVALID'},400);
  const sources=[];
  for(const source of body.sources){
   if(!source||typeof source!=='object'||Array.isArray(source)||! /^[a-z0-9_-]{1,40}$/.test(String(source.key??''))||
    !['OK','ERROR'].includes(source.status)||!Number.isSafeInteger(source.articles)||source.articles<0||source.articles>1000||
    source.latestPublishedAt!=null&&(typeof source.latestPublishedAt!=='string'||!Number.isFinite(Date.parse(source.latestPublishedAt))))return reply({error:'STATUS_SOURCE_INVALID'},400);
   sources.push({key:source.key,status:source.status,articles:source.articles,
    latestPublishedAt:source.latestPublishedAt?new Date(source.latestPublishedAt).toISOString():null,
    errorType:typeof source.errorType==='string'&&/^[A-Z_]{1,40}$/.test(source.errorType)?source.errorType:null});
  }
  const success=body.status==='success'?stamp:null;
  try{
   await env.DB.prepare(`INSERT INTO news_sync_status(id,last_attempt_at,last_successful_at,status,sources_json,pending_candidates,updated_at)
    VALUES(1,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET last_attempt_at=excluded.last_attempt_at,
    last_successful_at=COALESCE(excluded.last_successful_at,news_sync_status.last_successful_at),status=excluded.status,
    sources_json=excluded.sources_json,pending_candidates=excluded.pending_candidates,updated_at=excluded.updated_at`)
    .bind(stamp,success,body.status,JSON.stringify(sources),body.pendingCandidates,stamp).run();
  }catch{return reply({error:'STATUS_UNAVAILABLE'},503);}
  return reply({status:'OK'});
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
 try {
  const reservation = await reserveNewsCandidateQuota(env.DB, articles.length);
  if (!reservation) return reply({error:'NEWS_DAILY_QUOTA'},429);
 } catch {
  return reply({error:'NEWS_QUOTA_UNAVAILABLE'},503);
 }
 const autoPublish=env.NEWS_AUTO_PUBLISH==='1';
 try{const result=await importNewsCandidates(env.DB,articles,new Date(),1,{autoPublish});
   return reply({status:'OK',result,totalReceived:articles.length,autoPublish,notifications:false});}
 catch{return reply({error:'NEWS_PERSISTENCE_FAILED'},503);}
}};

export default newsReceiver;
