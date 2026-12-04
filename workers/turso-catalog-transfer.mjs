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
export const NEWS_CANARY_LIMITS = Object.freeze({ forwardD1ReadLimit: 1024, rowsPerRun: 100, rowsTotal: 500, bytesTotal: 10 * 1024 * 1024 });
const TRANSFER_LEASE_MS = 10 * 60_000;
export const PUBLIC_CATALOG_BOOTSTRAP_PLAN = Object.freeze([
  ...["SIME", "Capacitación Docente", "CeNET / INET", "INFoD / AulaS-TIC", "Padrones y Comunicados"]
    .map(source => ({entityType:"publication",source})),
  ...["news_item","news_source","junta_revision","junta_checkpoint","sync_state","fdci_checkpoint"]
    .map(entityType => ({entityType,source:""})),
]);
// Named, non-overlapping publication scopes let the same resumable transfer
// machinery serve each public catalog without copying neighboring categories.
export const PUBLIC_CATALOG_MIGRATION_PLANS = Object.freeze({
  designaciones: [{ entityType: "publication", source: "Designaciones" }],
  capacitaciones: ["Capacitación Docente", "CeNET / INET", "INFoD / AulaS-TIC"].map(source => ({ entityType: "publication", source })),
  padrones: [{ entityType: "publication", source: "Padrones" }],
  comunicados: [{ entityType: "publication", source: "Comunicados" }],
});
const publicationScope = source => ({
  Designaciones: { source: "SIME", kind: "vacante" },
  Padrones: { source: "Padrones y Comunicados", category: "Padrones" },
  Comunicados: { source: "Padrones y Comunicados", category: "Comunicados" },
}[source] || { source });
const publicationWhere = (scope, alias = "") => [
  `${alias}source=?`, ...(scope.kind ? [`${alias}kind=?`] : []), ...(scope.category ? [`${alias}category=?`] : []),
].join(" AND ");
const publicationArgs = scope => [scope.source, ...(scope.kind ? [scope.kind] : []), ...(scope.category ? [scope.category] : [])];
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
  const scope=publicationScope(source), where=publicationWhere(scope), args=publicationArgs(scope);
  const ids=new Set(); let cursor="", read=0;
  while (true) {
    if (!(await checkSourceBudget()).ok) throw new Error("CATALOG_RECONCILE_TURSO_BUDGET_BLOCKED");
    const page=await all(sourceDb,`SELECT id FROM publications WHERE ${where} AND id>? ORDER BY id LIMIT ?`,[...args,cursor,pageSize]);
    read+=page.results.length; if(read>maxRows)throw new Error("CATALOG_RECONCILE_ROW_LIMIT");
    for(const row of page.results)ids.add(String(row.id)); if(page.results.length<pageSize)break; cursor=String(page.results.at(-1).id);
  }
  cursor=""; read=0; let tombstoned=0;
  while(true){
    if(!(await checkTargetBudget()).ok)throw new Error("CATALOG_RECONCILE_D1_BUDGET_BLOCKED");
    const page=await all(targetDb,`SELECT id FROM publications WHERE ${where} AND id>? ORDER BY id LIMIT ?`,[...args,cursor,pageSize]);
    read+=page.results.length;if(read>maxRows)throw new Error("CATALOG_RECONCILE_ROW_LIMIT");
    const stale=page.results.filter(row=>!ids.has(String(row.id))).map(row=>String(row.id));
    if(stale.length){
      if(!(await checkTargetBudget()).ok)throw new Error("CATALOG_RECONCILE_D1_BUDGET_BLOCKED");
      const stamp=now(); await targetDb.batch(stale.map(id=>targetDb.prepare(`UPDATE publications SET removed_at=?,status='CLOSED',source_status='REMOVED',normalized_status='EXPIRED',updated_at=? WHERE id=? AND ${where} AND removed_at IS NULL`).bind(stamp,stamp,id,...args)));
      tombstoned+=stale.length;
    }
    if(page.results.length<pageSize)break;cursor=String(page.results.at(-1).id);
  }
  return {tursoIds:ids.size,d1IdsRead:read,tombstoned};
}

/** Reconciles published News on D1 after an inverse transfer, preserving editorial identities and history. */
async function reconcilePublicNewsFromTursoUnlocked({sourceDb,targetDb,operationId,pageSize=100,maxRows=NEWS_CANARY_LIMITS.rowsTotal,
  maxBytes=NEWS_CANARY_LIMITS.bytesTotal,checkSourceBudget,checkTargetBudget,now=()=>new Date().toISOString()}) {
  if(typeof checkSourceBudget!=="function"||typeof checkTargetBudget!=="function")throw new Error("CATALOG_TRANSFER_PROVIDER_GUARDS_REQUIRED");
  if(!/^[A-Za-z0-9:_-]{6,100}$/.test(operationId||"")||!Number.isInteger(pageSize)||pageSize<1||pageSize>100||
    !Number.isSafeInteger(maxRows)||maxRows<1||maxRows>NEWS_CANARY_LIMITS.rowsTotal||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>NEWS_CANARY_LIMITS.bytesTotal)
    throw new Error("NEWS_RECONCILE_ARGUMENTS_INVALID");
  if(!(await checkSourceBudget()).ok||!(await checkTargetBudget()).ok)throw new Error("NEWS_RECONCILE_INITIAL_BUDGET_BLOCKED");
  const stateArgs=[operationId,"turso-to-d1","news_reconcile",""];
  let state=await targetDb.prepare("SELECT * FROM turso_catalog_transfer_state WHERE operation_id=? AND direction=? AND entity_type=? AND source=?").bind(...stateArgs).first();
  if(!state){state={cursor:"",rows_copied:0,bytes_copied:0,rolling_hash:"0".repeat(64),status:"running"};await saveProgress(targetDb,[...stateArgs,"",0,0,state.rolling_hash,"running",now()]);}
  if(state.status==="complete")return{status:"complete",rowsScanned:Number(state.rows_copied),archived:0,cursor:state.cursor};
  if(state.status!=="running")throw new Error("NEWS_RECONCILE_STATE_INVALID");
  if(!(await checkSourceBudget()).ok)throw new Error("NEWS_RECONCILE_SOURCE_BUDGET_BLOCKED");
  const sourceRows=await all(sourceDb,"SELECT id FROM news_items WHERE status='published' AND published_at IS NOT NULL ORDER BY id LIMIT ?",[maxRows+1]);
  if(sourceRows.results.length>maxRows)throw new Error("NEWS_RECONCILE_TURSO_ROW_LIMIT");
  const sourceIds=new Set(sourceRows.results.map(row=>String(row.id)));
  if(!(await checkTargetBudget()).ok)throw new Error("NEWS_RECONCILE_D1_BUDGET_BLOCKED");
  const page=await all(targetDb,"SELECT id FROM news_items WHERE status='published' AND published_at IS NOT NULL AND id>? ORDER BY id LIMIT ?",[String(state.cursor),pageSize]);
  const ids=page.results.map(row=>String(row.id)),bytes=new TextEncoder().encode(JSON.stringify(ids)).byteLength;
  const rowsScanned=Number(state.rows_copied)+ids.length,bytesScanned=Number(state.bytes_copied)+bytes;
  if(rowsScanned>maxRows||bytesScanned>maxBytes)throw new Error("NEWS_RECONCILE_LIMIT_REACHED");
  const stale=ids.filter(id=>!sourceIds.has(id)),stamp=now();
  const statements=[];
  for(const id of stale){
    statements.push(targetDb.prepare(`INSERT OR IGNORE INTO news_events(id,news_item_id,actor_user_id,actor_kind,action,previous_status,next_status,details,created_at)
      SELECT ?,id,NULL,'system','archive','published','archived',?,? FROM news_items WHERE id=? AND status='published' AND published_at IS NOT NULL`)
      .bind(`turso-rollback:${operationId}:${id}`,JSON.stringify({operationId,source:"turso-reconcile"}),stamp,id));
    statements.push(targetDb.prepare("UPDATE news_items SET status='archived',updated_at=? WHERE id=? AND status='published' AND published_at IS NOT NULL").bind(stamp,id));
  }
  if(!(await checkTargetBudget()).ok)throw new Error("NEWS_RECONCILE_D1_BUDGET_BLOCKED");
  const cursor=ids.length?ids.at(-1):String(state.cursor),done=ids.length<pageSize;
  const rollingHash=await checksum(`${state.rolling_hash}${JSON.stringify(ids)}`);
  statements.push(targetDb.prepare(`INSERT INTO turso_catalog_transfer_state(operation_id,direction,entity_type,source,cursor,rows_copied,bytes_copied,rolling_hash,status,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(operation_id,direction,entity_type,source) DO UPDATE SET cursor=excluded.cursor,rows_copied=excluded.rows_copied,
    bytes_copied=excluded.bytes_copied,rolling_hash=excluded.rolling_hash,status=excluded.status,updated_at=excluded.updated_at`)
    .bind(...stateArgs,cursor,rowsScanned,bytesScanned,rollingHash,done?"complete":"running",stamp));
  await targetDb.batch(statements);
  return{status:done?"complete":"running",rowsScanned,archived:stale.length,cursor,bytesScanned,rollingHash};
}

/** The inverse News reconciliation shares the same lease as outbox and import writers. */
export async function reconcilePublicNewsFromTurso(args) {
  const {sourceDb,operationId}=args;
  if(!sourceDb?.prepare||!sourceDb?.batch)throw new Error("CATALOG_TRANSFER_TURSO_LOCK_REQUIRED");
  const stamp=Date.now(),owner=`news-reconcile:${operationId}:${crypto.randomUUID()}`;
  const acquired=await sourceDb.prepare("UPDATE turso_catalog_sync_lock SET owner=?,lease_until=? WHERE id=1 AND lease_until<? RETURNING owner")
    .bind(owner,stamp+TRANSFER_LEASE_MS,stamp).all();
  if(acquired.results.length!==1)throw new Error("CATALOG_TRANSFER_TURSO_BUSY");
  try { return await reconcilePublicNewsFromTursoUnlocked(args); }
  finally {
    try { await sourceDb.prepare("UPDATE turso_catalog_sync_lock SET owner='',lease_until=0 WHERE id=1 AND owner=?").bind(owner).run(); }
    catch { /* Lease expiry is fail-closed; the reconciliation remains resumable. */ }
  }
}

// D1 tables from migration 0021 are ordinary SQLite rowid tables. Seek before
// checking visibility so a sparse catalog cannot exhaust the account in one SELECT.
export function forwardNewsWindow(entityType, cursor, limit) {
  if (!["news_item", "news_source"].includes(entityType)) throw Error("NEWS_ENTITY_INVALID");
  if (cursor && !/^rowid:-?\d{1,19}$/.test(cursor)) throw Error("NEWS_SCAN_CURSOR_INVALID");
  const { table, columns } = DEFINITIONS[entityType];
  const after = cursor ? "WHERE rowid > CAST(? AS INTEGER)" : "";
  const visible = entityType === "news_item"
    ? "p.status='published' AND p.published_at IS NOT NULL"
    : `EXISTS (SELECT 1 FROM news_items n INDEXED BY sqlite_autoindex_news_items_1
        WHERE n.id=p.news_item_id AND n.status='published' AND n.published_at IS NOT NULL)`;
  // The outer join emits only a numeric scan position for excluded records.
  // CAST to TEXT preserves every bit of the SQLite integer through REST/JSON.
  return {
    sql: `SELECT CAST(w.k AS TEXT) AS scan_position, ${columns.map(c => "p." + c).join(",")}
      FROM (SELECT rowid AS k FROM ${table} NOT INDEXED ${after} ORDER BY rowid LIMIT ?) w
      LEFT JOIN ${table} p ON p.rowid=w.k AND ${visible}
      ORDER BY w.k`,
    args: cursor ? [cursor.slice(6), limit] : [limit],
  };
}

/** A bounded rowid window caps physical D1 traversal before category filters run. */
export function forwardPublicationWindow(source, cursor, limit) {
  if (cursor && !/^rowid:-?\d{1,19}$/.test(cursor)) throw Error("PUBLICATION_SCAN_CURSOR_INVALID");
  const scope = publicationScope(source), where = publicationWhere(scope, "p."), values = publicationArgs(scope);
  const after = cursor ? "WHERE rowid > CAST(? AS INTEGER)" : "";
  return {
    sql: `SELECT CAST(w.k AS TEXT) AS scan_position, ${PUBLICATION_COLUMNS.map(c => "p." + c).join(",")}
      FROM (SELECT rowid AS k FROM publications NOT INDEXED ${after} ORDER BY rowid LIMIT ?) w
      LEFT JOIN publications p ON p.rowid=w.k AND ${where}
      ORDER BY w.k`,
    args: cursor ? [cursor.slice(6), limit, ...values] : [limit, ...values],
  };
}

async function transferPublicCatalogPage({newsCanary=false,runBudget,direction,entityType,source="",operationId,sourceDb,targetDb,pageSize=50,maxRows=MAX_ROWS,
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
  const isNewsCanary = entityType === "news_item" || entityType === "news_source";
  if (isNewsCanary && pageSize > NEWS_CANARY_LIMITS.rowsPerRun) throw new Error("NEWS_CANARY_RUN_ROW_LIMIT");
  if (isNewsCanary) { maxRows = Math.min(maxRows, NEWS_CANARY_LIMITS.rowsTotal); maxBytes = Math.min(maxBytes, NEWS_CANARY_LIMITS.bytesTotal); }
  const aggregateStates = isNewsCanary ? await all(targetDb,
    "SELECT rows_copied,bytes_copied FROM turso_catalog_transfer_state WHERE operation_id=? AND direction=? AND entity_type IN ('news_item','news_source')",
    [operationId,direction]) : { results: [] };
  const aggregateRowsBefore = aggregateStates.results.reduce((sum,row)=>sum+Number(row.rows_copied||0),0);
  const aggregateBytesBefore = aggregateStates.results.reduce((sum,row)=>sum+Number(row.bytes_copied||0),0);
  let state=await targetDb.prepare("SELECT * FROM turso_catalog_transfer_state WHERE operation_id=? AND direction=? AND entity_type=? AND source=?").bind(...stateArgs).first();
  if(!state){state={cursor:"",rows_copied:0,bytes_copied:0,rolling_hash:"0".repeat(64),status:"running"};await saveProgress(targetDb,[...stateArgs,"",0,0,state.rolling_hash,"running",now()]);}
  if(state.status==="complete")return{status:"complete",rowsCopied:Number(state.rows_copied),bytesCopied:Number(state.bytes_copied),
    pageRowsCopied:0,pageBytesCopied:0,rollingHash:state.rolling_hash,cursor:state.cursor};
  if(!["running","reconciling"].includes(state.status))throw new Error("CATALOG_TRANSFER_STATE_INVALID");
  if(!(await checkSourceBudget()).ok)throw new Error("CATALOG_TRANSFER_SOURCE_BUDGET_BLOCKED");
  const numericKey=["fdci_checkpoint","junta_revision"].includes(entityType);
  const scope=entityType==="publication"?publicationScope(source):null;
  const sourceWhere=entityType==="publication"?`${definition.filter} AND ${publicationWhere(scope)} AND ${definition.key}>?`:`${definition.filter} AND ${definition.key}>?`;
  const args=entityType==="publication"?[...publicationArgs(scope),state.cursor,pageSize]:numericKey?[Number(state.cursor)||0,pageSize]:[state.cursor,pageSize];
  const bounded = newsCanary && direction === "d1-to-turso" && isNewsCanary;
  const boundedPublication = entityType === "publication" && direction === "d1-to-turso";
  const query = bounded ? forwardNewsWindow(entityType, state.cursor, pageSize) : boundedPublication ? forwardPublicationWindow(source,state.cursor,pageSize) : {
    sql: `SELECT ${definition.columns.join(",")} FROM ${sourceTable} WHERE ${sourceWhere} ORDER BY ${definition.key} LIMIT ?`, args,
  };
  const page = await all(sourceDb, query.sql, query.args);
  if ((bounded || boundedPublication) && (page.results.length > pageSize || page.results.some(row =>
    typeof row.scan_position !== "string" || !/^-?\d{1,19}$/.test(row.scan_position) || row.id === undefined)))
    throw new Error(bounded ? "NEWS_SCAN_RESPONSE_INVALID" : "PUBLICATION_SCAN_RESPONSE_INVALID");
  const isBoundedPage = bounded || boundedPublication;
  const eligible = isBoundedPage ? page.results.filter(row => row.id !== null) : page.results;
  const rows=eligible.map(row=>Object.fromEntries(definition.columns.map(column=>[column,row[column]??null])));
  if(new Set(rows.map(row=>String(row[definition.key]))).size!==rows.length||rows.some(row=>!row[definition.key]||!publicCatalogPayloadIsSafe(row)))throw new Error("CATALOG_TRANSFER_ROW_REJECTED");
  const pageBytes=new TextEncoder().encode(JSON.stringify(rows)).byteLength, totalRows=Number(state.rows_copied)+rows.length,totalBytes=Number(state.bytes_copied)+pageBytes;
  if(totalRows>maxRows||totalBytes>maxBytes)throw new Error("CATALOG_TRANSFER_LIMIT_REACHED");
  if(runBudget && (runBudget.rowsCopied+rows.length>runBudget.maxRows||runBudget.bytesCopied+pageBytes>runBudget.maxBytes))
    throw new Error("CATALOG_TRANSFER_RUN_LIMIT_REACHED");
  if (isNewsCanary && (aggregateRowsBefore + rows.length > NEWS_CANARY_LIMITS.rowsTotal ||
      aggregateBytesBefore + pageBytes > NEWS_CANARY_LIMITS.bytesTotal)) throw new Error("NEWS_CANARY_OPERATION_LIMIT_REACHED");
  if(!(await checkTargetBudget()).ok)throw new Error("CATALOG_TRANSFER_TARGET_BUDGET_BLOCKED");
  const rollingHash=await checksum(`${state.rolling_hash}${JSON.stringify(rows)}`);
  const last = page.results.at(-1);
  const cursor = last ? (isBoundedPage ? "rowid:" + last.scan_position : String(last[definition.key])) : state.cursor;
  const done = page.results.length < pageSize;
  const reconcile=done&&direction==="turso-to-d1"&&entityType==="publication",status=reconcile?"reconciling":done?"complete":"running";
  const statements=rows.map(row=>targetDb.prepare(upsertSql(targetTable,definition)).bind(...definition.columns.map(column=>row[column])));
  statements.push(targetDb.prepare(`INSERT INTO turso_catalog_transfer_state(operation_id,direction,entity_type,source,cursor,rows_copied,bytes_copied,rolling_hash,status,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(operation_id,direction,entity_type,source) DO UPDATE SET cursor=excluded.cursor,rows_copied=excluded.rows_copied,bytes_copied=excluded.bytes_copied,rolling_hash=excluded.rolling_hash,status=excluded.status,updated_at=excluded.updated_at`)
    .bind(operationId,direction,entityType,source,cursor,totalRows,totalBytes,rollingHash,status,now()));
  await targetDb.batch(statements);
  if(runBudget){runBudget.rowsCopied+=rows.length;runBudget.bytesCopied+=pageBytes;runBudget.pagesProcessed=(runBudget.pagesProcessed||0)+1;}
  if(reconcile){
    const reconciliation=await reconcileD1PublicationsFromTurso({sourceDb,targetDb,source,pageSize,maxRows,now,checkSourceBudget,checkTargetBudget});
    await saveProgress(targetDb,[...stateArgs,cursor,totalRows,totalBytes,rollingHash,"complete",now()]);
    return{status:"complete",rowsCopied:totalRows,bytesCopied:totalBytes,pageRowsCopied:rows.length,pageBytesCopied:pageBytes,rollingHash,cursor,reconciliation};
  }
  return{status:done?"complete":"running",rowsCopied:totalRows,bytesCopied:totalBytes,pageRowsCopied:rows.length,pageBytesCopied:pageBytes,rollingHash,cursor};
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
export async function runPublicCatalogTransfer({maxPagesPerRun=10,newsCanary=false,runBudget,...args}){
  if(!Number.isInteger(maxPagesPerRun)||maxPagesPerRun<1||maxPagesPerRun>100)throw new Error("CATALOG_TRANSFER_PAGE_RUN_LIMIT_INVALID");
  if(newsCanary&&(!["news_item","news_source"].includes(args.entityType)||maxPagesPerRun!==1))throw new Error("NEWS_CANARY_ONE_PAGE_PER_RUN_REQUIRED");
  let result,pagesProcessed=0,rowsCopiedThisRun=0,bytesCopiedThisRun=0;
  while(pagesProcessed<maxPagesPerRun){
    result=await transferPublicCatalog({...args,newsCanary,runBudget});
    if(result.pageRowsCopied!==undefined){pagesProcessed++;rowsCopiedThisRun+=result.pageRowsCopied;bytesCopiedThisRun+=result.pageBytesCopied||0;}
    if(result.status==="complete")return{...result,pagesProcessed,rowsCopiedThisRun,bytesCopiedThisRun,runStatus:"complete"};
  }
  return{...result,pagesProcessed,rowsCopiedThisRun,bytesCopiedThisRun,runStatus:"yielded"};
}

/** Runs the complete public entity plan with one global page cap and durable per-entity resume state. */
export async function runPublicCatalogBootstrap({maxPagesPerRun=10,plan=PUBLIC_CATALOG_BOOTSTRAP_PLAN,runBudget,...args}){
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
    const result=await runPublicCatalogTransfer({...args,...item,maxPagesPerRun:remaining,runBudget});
    pagesProcessed+=result.pagesProcessed;entities.push({...result,entityType:item.entityType,source:item.source});
    if(result.runStatus!=="complete")return{runStatus:"yielded",pagesProcessed,entities,nextEntity:item};
  }
  return{runStatus:"complete",pagesProcessed,entities};
}
