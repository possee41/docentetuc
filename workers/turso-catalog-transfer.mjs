import { publicCatalogPayloadIsSafe } from "./turso-public-owner.mjs";

const PUBLICATION_COLUMNS = `id source external_id kind category title summary level area junta location shift character starts_at ends_at status official_url content_hash source_updated_at first_seen_at updated_at metadata circuit source_circuit_raw circuit_inference_source last_seen_at last_changed_at source_published_at registration_open_at registration_close_at expires_at source_status normalized_status removed_at circuit_confidence`.split(" ");
const DEFINITIONS = {
  publication: { table: "publications", key: "id", columns: PUBLICATION_COLUMNS, filter: "kind IN ('informacion','vacante','capacitacion','junta') AND removed_at IS NULL AND (CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.official.canonicalId') IS NULL ELSE 1 END)" },
  news_item: { table: "news_items", key: "id", columns: `id origin_publication_id status editorial_title editorial_summary editorial_body topic relevance featured valid_from valid_until published_at replaced_by_news_id hero_image_url hero_image_alt hero_image_credit hero_image_source_url hero_image_rights_note hero_image_rights_url created_at updated_at`.split(" "), filter: "status='published' AND published_at IS NOT NULL" },
  news_source: { table: "news_sources", key: "id", columns: `id news_item_id publication_id source_name source_title url normalized_url source_type is_primary position source_published_at created_at`.split(" "), filter: "EXISTS(SELECT 1 FROM news_items n WHERE n.id=news_item_id AND n.status='published' AND n.published_at IS NOT NULL)" },
  junta_revision: { table: "juntas_document_revisions", key: "revision_id", columns: `revision_id publication_id content_hash recorded_at snapshot_json`.split(" "), filter: "EXISTS(SELECT 1 FROM publications p WHERE p.id=publication_id AND p.kind='junta' AND p.removed_at IS NULL)" },
  junta_checkpoint: { table: "juntas_import_checkpoint", key: "root_id", columns: `root_id category status last_attempt_at last_success_at`.split(" "), filter: "category IN ('Padrones','Comunicados','Llamados abiertos')" },
  sync_state: { table: "sync_state", key: "source", columns: `source synced_at last_attempt_at last_successful_sync_at sync_status`.split(" "), filter: "source IN ('SIME','Capacitación Docente','CeNET / INET','INFoD / AulaS-TIC','Padrones','Comunicados','Llamados abiertos')" },
  fdci_checkpoint: { table: "fdci_import_checkpoint", tursoTable: "fdci_import_checkpoint_public", key: "id", columns: `id revision cycle last_cycle_status last_completed_at`.split(" "), filter: "last_cycle_status IN ('OK','PARTIAL')" },
};
const MAX_PAGE = 100, MAX_ROWS = 50_000, MAX_BYTES = 100_000_000;
const TRANSFER_LEASE_MS = 10 * 60_000;
export const PUBLIC_CATALOG_BOOTSTRAP_PLAN = Object.freeze([
  ...["SIME", "Capacitación Docente", "CeNET / INET", "INFoD / AulaS-TIC", "Padrones y Comunicados"]
    .map(source => ({entityType:"publication",source})),
  ...["news_item","news_source","junta_revision","junta_checkpoint","sync_state","fdci_checkpoint"]
    .map(entityType => ({entityType,source:""})),
]);
const checksum = async value => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map(byte => byte.toString(16).padStart(2,"0")).join("");
const all = (db, sql, args=[]) => db.prepare(sql).bind(...args).all();
const transferTable = (type, table) => type === "fdci_checkpoint" && table === "fdci_import_checkpoint" ? "fdci_import_checkpoint_public" : table;

function upsertSql(table, definition) {
  const {columns,key}=definition, sets=columns.filter(c=>c!==key).map(c=>`${c}=excluded.${c}`);
  const changed=columns.filter(c=>c!==key).map(c=>`${table}.${c} IS NOT excluded.${c}`).join(" OR ");
  return `INSERT INTO ${table} (${columns.join(",")}) VALUES (${columns.map(()=>"?").join(",")}) ON CONFLICT(${key}) DO UPDATE SET ${sets.join(",")} WHERE ${changed}`;
}

async function saveProgress(db, args) {
  await db.prepare(`INSERT INTO turso_catalog_transfer_state(operation_id,direction,entity_type,source,cursor,rows_copied,bytes_copied,rolling_hash,status,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(operation_id,direction,entity_type,source) DO UPDATE SET cursor=excluded.cursor,rows_copied=excluded.rows_copied,
    bytes_copied=excluded.bytes_copied,rolling_hash=excluded.rolling_hash,status=excluded.status,updated_at=excluded.updated_at`).bind(...args).run();
}

async function reconcileD1PublicationsFromTurso({sourceDb,targetDb,source,pageSize,maxRows,now,checkSourceBudget,checkTargetBudget}) {
  const ids=new Set(); let cursor="", read=0;
  while (true) {
    if (!(await checkSourceBudget()).ok) throw new Error("CATALOG_RECONCILE_TURSO_BUDGET_BLOCKED");
    const page=await all(sourceDb,"SELECT id FROM publications WHERE source=? AND id>? ORDER BY id LIMIT ?",[source,cursor,pageSize]);
    read+=page.results.length; if(read>maxRows)throw new Error("CATALOG_RECONCILE_ROW_LIMIT");
    for(const row of page.results)ids.add(String(row.id)); if(page.results.length<pageSize)break; cursor=String(page.results.at(-1).id);
  }
  cursor=""; read=0; let tombstoned=0;
  while(true){
    if(!(await checkTargetBudget()).ok)throw new Error("CATALOG_RECONCILE_D1_BUDGET_BLOCKED");
    const page=await all(targetDb,"SELECT id FROM publications WHERE source=? AND id>? ORDER BY id LIMIT ?",[source,cursor,pageSize]);
    read+=page.results.length;if(read>maxRows)throw new Error("CATALOG_RECONCILE_ROW_LIMIT");
    const stale=page.results.filter(row=>!ids.has(String(row.id))).map(row=>String(row.id));
    if(stale.length){
      if(!(await checkTargetBudget()).ok)throw new Error("CATALOG_RECONCILE_D1_BUDGET_BLOCKED");
      const stamp=now(); await targetDb.batch(stale.map(id=>targetDb.prepare(`UPDATE publications SET removed_at=?,status='CLOSED',source_status='REMOVED',normalized_status='EXPIRED',updated_at=? WHERE id=? AND source=? AND removed_at IS NULL`).bind(stamp,stamp,id,source)));
      tombstoned+=stale.length;
    }
    if(page.results.length<pageSize)break;cursor=String(page.results.at(-1).id);
  }
  return {tursoIds:ids.size,d1IdsRead:read,tombstoned};
}

async function transferPublicCatalogPage({direction,entityType,source="",operationId,sourceDb,targetDb,pageSize=50,maxRows=MAX_ROWS,
  maxBytes=MAX_BYTES,checkSourceBudget,checkTargetBudget,now=()=>new Date().toISOString()}){
  if(typeof checkSourceBudget!=="function"||typeof checkTargetBudget!=="function")throw new Error("CATALOG_TRANSFER_PROVIDER_GUARDS_REQUIRED");
  if(!["d1-to-turso","turso-to-d1"].includes(direction)||! /^[A-Za-z0-9:_-]{6,100}$/.test(operationId||"")||
    !Number.isInteger(pageSize)||pageSize<1||pageSize>MAX_PAGE||!Number.isSafeInteger(maxRows)||maxRows<1||maxRows>MAX_ROWS||
    !Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_BYTES)throw new Error("CATALOG_TRANSFER_ARGUMENTS_INVALID");
  const definition=DEFINITIONS[entityType];if(!definition)throw new Error("CATALOG_TRANSFER_ENTITY_INVALID");
  if(entityType==="publication"&&!source)throw new Error("CATALOG_TRANSFER_SOURCE_REQUIRED");
  if(!(await checkSourceBudget()).ok||!(await checkTargetBudget()).ok)throw new Error("CATALOG_TRANSFER_INITIAL_BUDGET_BLOCKED");
  const targetTable=direction==="d1-to-turso"?transferTable(entityType,definition.tursoTable||definition.table):definition.table;
  const sourceTable=direction==="turso-to-d1"?transferTable(entityType,definition.tursoTable||definition.table):definition.table;
  const stateArgs=[operationId,direction,entityType,source];
  let state=await targetDb.prepare("SELECT * FROM turso_catalog_transfer_state WHERE operation_id=? AND direction=? AND entity_type=? AND source=?").bind(...stateArgs).first();
  if(!state){state={cursor:"",rows_copied:0,bytes_copied:0,rolling_hash:"0".repeat(64),status:"running"};await saveProgress(targetDb,[...stateArgs,"",0,0,state.rolling_hash,"running",now()]);}
  if(state.status==="complete")return{status:"complete",rowsCopied:Number(state.rows_copied),bytesCopied:Number(state.bytes_copied),rollingHash:state.rolling_hash,cursor:state.cursor};
  if(!["running","reconciling"].includes(state.status))throw new Error("CATALOG_TRANSFER_STATE_INVALID");
  if(!(await checkSourceBudget()).ok)throw new Error("CATALOG_TRANSFER_SOURCE_BUDGET_BLOCKED");
  const numericKey=["fdci_checkpoint","junta_revision"].includes(entityType);
  const sourceWhere=entityType==="publication"?`${definition.filter} AND source=? AND ${definition.key}>?`:`${definition.filter} AND ${definition.key}>?`;
  const args=entityType==="publication"?[source,state.cursor,pageSize]:numericKey?[Number(state.cursor)||0,pageSize]:[state.cursor,pageSize];
  const page=await all(sourceDb,`SELECT ${definition.columns.join(",")} FROM ${sourceTable} WHERE ${sourceWhere} ORDER BY ${definition.key} LIMIT ?`,args);
  const rows=page.results.map(row=>Object.fromEntries(definition.columns.map(column=>[column,row[column]??null])));
  if(new Set(rows.map(row=>String(row[definition.key]))).size!==rows.length||rows.some(row=>!row[definition.key]||!publicCatalogPayloadIsSafe(row)))throw new Error("CATALOG_TRANSFER_ROW_REJECTED");
  const pageBytes=new TextEncoder().encode(JSON.stringify(rows)).byteLength, totalRows=Number(state.rows_copied)+rows.length,totalBytes=Number(state.bytes_copied)+pageBytes;
  if(totalRows>maxRows||totalBytes>maxBytes)throw new Error("CATALOG_TRANSFER_LIMIT_REACHED");
  if(!(await checkTargetBudget()).ok)throw new Error("CATALOG_TRANSFER_TARGET_BUDGET_BLOCKED");
  const rollingHash=await checksum(`${state.rolling_hash}${JSON.stringify(rows)}`),cursor=rows.length?String(rows.at(-1)[definition.key]):String(state.cursor),done=rows.length<pageSize;
  const reconcile=done&&direction==="turso-to-d1"&&entityType==="publication",status=reconcile?"reconciling":done?"complete":"running";
  const statements=rows.map(row=>targetDb.prepare(upsertSql(targetTable,definition)).bind(...definition.columns.map(column=>row[column])));
  statements.push(targetDb.prepare(`INSERT INTO turso_catalog_transfer_state(operation_id,direction,entity_type,source,cursor,rows_copied,bytes_copied,rolling_hash,status,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(operation_id,direction,entity_type,source) DO UPDATE SET cursor=excluded.cursor,rows_copied=excluded.rows_copied,bytes_copied=excluded.bytes_copied,rolling_hash=excluded.rolling_hash,status=excluded.status,updated_at=excluded.updated_at`)
    .bind(operationId,direction,entityType,source,cursor,totalRows,totalBytes,rollingHash,status,now()));
  await targetDb.batch(statements);
  if(reconcile){
    const reconciliation=await reconcileD1PublicationsFromTurso({sourceDb,targetDb,source,pageSize,maxRows,now,checkSourceBudget,checkTargetBudget});
    await saveProgress(targetDb,[...stateArgs,cursor,totalRows,totalBytes,rollingHash,"complete",now()]);
    return{status:"complete",rowsCopied:totalRows,bytesCopied:totalBytes,rollingHash,cursor,reconciliation};
  }
  return{status:done?"complete":"running",rowsCopied:totalRows,bytesCopied:totalBytes,rollingHash,cursor};
}

/** A real Turso lease serializes each bounded page with owner writes and outbox sync. */
export async function transferPublicCatalog(args){
  const {direction,sourceDb,targetDb,operationId}=args;
  if(!["d1-to-turso","turso-to-d1"].includes(direction))throw new Error("CATALOG_TRANSFER_ARGUMENTS_INVALID");
  const lockDb=direction==="d1-to-turso"?targetDb:sourceDb;
  if(!lockDb?.prepare||!lockDb?.batch)throw new Error("CATALOG_TRANSFER_TURSO_LOCK_REQUIRED");
  const owner=`transfer:${operationId}:${crypto.randomUUID()}`;
  const clock=typeof args.now==="function"?args.now:()=>new Date().toISOString();
  const nowValue=()=>{const value=clock();const numeric=typeof value==="number"?value:Date.parse(value);if(!Number.isFinite(numeric))throw new Error("CATALOG_TRANSFER_CLOCK_INVALID");return numeric;};
  const stamp=nowValue();
  const acquired=await lockDb.prepare("UPDATE turso_catalog_sync_lock SET owner=?,lease_until=? WHERE id=1 AND lease_until<? RETURNING owner")
    .bind(owner,stamp+TRANSFER_LEASE_MS,stamp).all();
  if(acquired.results.length!==1)throw new Error("CATALOG_TRANSFER_TURSO_BUSY");
  try{
    const result=await transferPublicCatalogPage({...args,now:()=>new Date(nowValue()).toISOString()});
    return result;
  }finally{
    try{await lockDb.prepare("UPDATE turso_catalog_sync_lock SET owner='',lease_until=0 WHERE id=1 AND owner=?").bind(owner).run();}
    catch{/* Lease expiry is fail-closed; the operation remains resumable. */}
  }
}

/** Executes bounded pages automatically; repeating the operation resumes its durable cursor. */
export async function runPublicCatalogTransfer({maxPagesPerRun=10,...args}){
  if(!Number.isInteger(maxPagesPerRun)||maxPagesPerRun<1||maxPagesPerRun>100)throw new Error("CATALOG_TRANSFER_PAGE_RUN_LIMIT_INVALID");
  let result,pagesProcessed=0;
  while(pagesProcessed<maxPagesPerRun){
    result=await transferPublicCatalog(args);
    pagesProcessed++;
    if(result.status==="complete")return{...result,pagesProcessed,runStatus:"complete"};
  }
  return{...result,pagesProcessed,runStatus:"yielded"};
}

/** Runs the complete public entity plan with one global page cap and durable per-entity resume state. */
export async function runPublicCatalogBootstrap({maxPagesPerRun=10,plan=PUBLIC_CATALOG_BOOTSTRAP_PLAN,...args}){
  if(!Array.isArray(plan)||!plan.length||plan.some(item=>!DEFINITIONS[item.entityType]||typeof item.source!=="string")||
    !Number.isInteger(maxPagesPerRun)||maxPagesPerRun<1||maxPagesPerRun>100)throw new Error("CATALOG_BOOTSTRAP_PLAN_INVALID");
  let pagesProcessed=0;const entities=[];
  for(const item of plan){
    const budget=await args.checkTargetBudget();if(!budget.ok)throw new Error("CATALOG_BOOTSTRAP_TARGET_BUDGET_BLOCKED");
    const state=await args.targetDb.prepare("SELECT status,rows_copied,bytes_copied,rolling_hash,cursor FROM turso_catalog_transfer_state WHERE operation_id=? AND direction=? AND entity_type=? AND source=?")
      .bind(args.operationId,args.direction||"d1-to-turso",item.entityType,item.source).first();
    if(state?.status==="complete"){
      entities.push({entityType:item.entityType,source:item.source,status:"complete",rowsCopied:Number(state.rows_copied),
        bytesCopied:Number(state.bytes_copied),rollingHash:state.rolling_hash,cursor:state.cursor});
      continue;
    }
    const remaining=maxPagesPerRun-pagesProcessed;
    if(remaining<=0)return{runStatus:"yielded",pagesProcessed,entities,nextEntity:item};
    const result=await runPublicCatalogTransfer({...args,...item,maxPagesPerRun:remaining});
    pagesProcessed+=result.pagesProcessed;entities.push({...result,entityType:item.entityType,source:item.source});
    if(result.runStatus!=="complete")return{runStatus:"yielded",pagesProcessed,entities,nextEntity:item};
  }
  return{runStatus:"complete",pagesProcessed,entities};
}
