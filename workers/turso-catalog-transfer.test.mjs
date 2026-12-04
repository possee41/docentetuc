import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createTursoPublicDatabase } from "./turso-public-owner.mjs";
import { forwardPublicationWindow, PUBLIC_CATALOG_MIGRATION_PLANS, reconcilePublicNewsFromTurso, runPublicCatalogBootstrap, runPublicCatalogTransfer, transferPublicCatalog } from "./turso-catalog-transfer.mjs";

const migrations = name => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const columns = `id source external_id kind category title summary level area junta location shift character starts_at ends_at status official_url content_hash source_updated_at first_seen_at updated_at metadata circuit source_circuit_raw circuit_inference_source last_seen_at last_changed_at source_published_at registration_open_at registration_close_at expires_at source_status normalized_status removed_at circuit_confidence`.split(" ");
const row = id => Object.fromEntries(columns.map(column => [column, column === "id" ? id : column === "source" ? "SIME" : column === "external_id" ? id.slice(5) :
  column === "kind" ? "vacante" : column === "category" ? "SIME" : column === "title" ? `Vacante ${id}` : ["summary","level","area","junta","location","shift","character","source_circuit_raw"].includes(column) ? "" :
  column === "official_url" ? `https://sime.educaciontuc.gov.ar/${id}` : column === "content_hash" ? "a".repeat(64) :
  column === "metadata" ? "{}" : column === "circuit" ? "UNKNOWN" : column === "circuit_inference_source" ? "unknown" :
  column === "status" ? "OPEN" : column === "source_status" ? "OPEN" : column === "normalized_status" ? "ACTIVE" :
  column === "first_seen_at" || column === "updated_at" || column === "last_seen_at" || column === "last_changed_at" ? "2026-12-02T00:00:00Z" :
  column === "removed_at" ? null : column === "circuit_confidence" ? 0 : null]));

function d1(db) {
  const prepare = sql => { const statement={sql,args:[],bind(...args){statement.args=args;return statement;},
    async all(){const rows=db.prepare(sql).all(...statement.args);return{results:rows,meta:{rows_read:rows.length}};},
    async first(){return db.prepare(sql).get(...statement.args)||null;},async run(){const result=db.prepare(sql).run(...statement.args);return{meta:{rows_written:Number(result.changes),changes:Number(result.changes)}};}};return statement;};
  return {prepare,async batch(statements){db.exec("BEGIN");try{const results=statements.map(statement=>db.prepare(statement.sql).run(...statement.args));db.exec("COMMIT");return results.map(result=>({meta:{rows_written:Number(result.changes),changes:Number(result.changes)}}));}catch(error){db.exec("ROLLBACK");throw error;}}};
}
function tursoClient(db){return{async execute({sql,args=[]}){const statement=db.prepare(sql);if(/^\s*(SELECT|PRAGMA)/i.test(sql)||/\bRETURNING\b/i.test(sql)){const rows=statement.all(...args);return{rows,rowsRead:rows.length};}const result=statement.run(...args);return{rows:[],rowsAffected:Number(result.changes),rowsWritten:Number(result.changes)};},
  async batch(statements){db.exec("BEGIN");try{const results=statements.map(({sql,args=[]})=>{const statement=db.prepare(sql);if(/^\s*SELECT/i.test(sql))return{rows:statement.all(...args),rowsRead:0};const result=statement.run(...args);return{rows:[],rowsAffected:Number(result.changes),rowsWritten:Number(result.changes)};});db.exec("COMMIT");return results;}catch(error){db.exec("ROLLBACK");throw error;}},close(){}};}
function databases(){
  const source=new DatabaseSync(":memory:"),remote=new DatabaseSync(":memory:"),target=new DatabaseSync(":memory:");
  source.exec(`CREATE TABLE publications(${columns.map(column=>`${column} ${column==="id"?"TEXT PRIMARY KEY":"TEXT"}`).join(",")});
    CREATE TABLE sync_state(source TEXT PRIMARY KEY,synced_at TEXT,last_attempt_at TEXT,last_successful_sync_at TEXT,sync_status TEXT);
    CREATE TABLE news_items(id TEXT PRIMARY KEY,origin_publication_id TEXT,status TEXT,editorial_title TEXT,editorial_summary TEXT,editorial_body TEXT,topic TEXT,relevance TEXT,featured INTEGER,valid_from TEXT,valid_until TEXT,published_at TEXT,replaced_by_news_id TEXT,hero_image_url TEXT,hero_image_alt TEXT,hero_image_credit TEXT,hero_image_source_url TEXT,hero_image_rights_note TEXT,hero_image_rights_url TEXT,created_at TEXT,updated_at TEXT);
    CREATE TABLE news_sources(id TEXT PRIMARY KEY,news_item_id TEXT,publication_id TEXT,source_name TEXT,source_title TEXT,url TEXT,normalized_url TEXT,source_type TEXT,is_primary INTEGER,position INTEGER,source_published_at TEXT,created_at TEXT);
    CREATE TABLE juntas_document_revisions(revision_id INTEGER PRIMARY KEY,publication_id TEXT,content_hash TEXT,recorded_at TEXT,snapshot_json TEXT);
    CREATE TABLE juntas_import_checkpoint(root_id TEXT PRIMARY KEY,category TEXT,status TEXT,last_attempt_at TEXT,last_success_at TEXT);
    CREATE TABLE fdci_import_checkpoint(id INTEGER PRIMARY KEY,revision INTEGER,cycle INTEGER,last_cycle_status TEXT,last_completed_at TEXT);`);
  source.exec(migrations("migrations/0038_turso_catalog_transfer_state.sql"));
  for(const name of ["0001_public_catalog.sql","0002_full_public_catalog.sql","0003_public_catalog_source_health.sql","0004_catalog_transfer_state.sql"])remote.exec(migrations(`turso/migrations/${name}`));
  target.exec(`CREATE TABLE publications(${columns.map(column=>`${column} ${column==="id"?"TEXT PRIMARY KEY":"TEXT"}`).join(",")}); CREATE TABLE saved_publications(user_id TEXT,publication_id TEXT,PRIMARY KEY(user_id,publication_id));`);
  target.exec(migrations("migrations/0038_turso_catalog_transfer_state.sql"));
  return {source:d1(source),remote:createTursoPublicDatabase(tursoClient(remote)),target:d1(target),sourceRaw:source,remoteRaw:remote,targetRaw:target};
}
const allow=async()=>({ok:true});

test("el backfill usa cursor durable, reanuda tras interrupción y conserva IDs sin duplicar", async()=>{
  const db=databases();
  try{
    for(const item of [row("sime:1"),row("sime:2")])db.sourceRaw.prepare(`INSERT INTO publications(${columns.join(",")}) VALUES(${columns.map(()=>"?").join(",")})`).run(...columns.map(key=>item[key]));
    const args={direction:"d1-to-turso",entityType:"publication",source:"SIME",operationId:"stage7-bootstrap-sime",sourceDb:db.source,targetDb:db.remote,pageSize:1,maxRows:10,maxBytes:100000,checkSourceBudget:allow,checkTargetBudget:allow};
    const first=await runPublicCatalogTransfer({...args,maxPagesPerRun:1});assert.equal(first.runStatus,"yielded");assert.equal(first.rowsCopied,1);
    const resumed=await runPublicCatalogTransfer({...args,maxPagesPerRun:10});assert.equal(resumed.runStatus,"complete");assert.equal(resumed.rowsCopied,2);
    assert.equal(db.remoteRaw.prepare("SELECT COUNT(*) AS n FROM publications WHERE source='SIME'").get().n,2);
    assert.equal(db.remoteRaw.prepare("SELECT rows_copied FROM turso_catalog_transfer_state WHERE operation_id=?").get("stage7-bootstrap-sime").rows_copied,2);
  }finally{db.sourceRaw.close();db.remoteRaw.close();db.targetRaw.close();}
});

test("el bootstrap recorre News, fuentes, revisiones, checkpoints y estado además de publicaciones",async()=>{
  const db=databases();
  try{
    const board=row("padrones:revision");board.source="Padrones y Comunicados";board.kind="junta";board.category="Padrones";
    db.sourceRaw.prepare(`INSERT INTO publications(${columns.join(",")}) VALUES(${columns.map(()=>"?").join(",")})`).run(...columns.map(key=>board[key]));
    db.sourceRaw.prepare("INSERT INTO news_items(id,status,editorial_title,editorial_summary,relevance,featured,published_at,created_at,updated_at) VALUES('news:1','published','Noticia pública','','informativa',0,'2026-12-02','now','now')").run();
    db.sourceRaw.prepare("INSERT INTO news_sources VALUES('news-source:1','news:1',NULL,'Ministerio','Aviso','https://example.gov/a','https://example.gov/a','official',1,0,NULL,'now')").run();
    db.sourceRaw.prepare("INSERT INTO juntas_document_revisions VALUES(1,'padrones:revision','a','now','{}')").run();
    db.sourceRaw.prepare("INSERT INTO juntas_import_checkpoint VALUES('padrones-root','Padrones','OK','now','now')").run();
    db.sourceRaw.prepare("INSERT INTO sync_state VALUES('SIME','now','now','now','OK')").run();
    db.sourceRaw.prepare("INSERT INTO fdci_import_checkpoint VALUES(1,2,1,'OK','now')").run();
    assert.equal(db.sourceRaw.prepare("SELECT COUNT(*) AS n FROM juntas_document_revisions r JOIN publications p ON p.id=r.publication_id WHERE p.kind='junta' AND p.removed_at IS NULL").get().n,1);
    const result=await runPublicCatalogBootstrap({direction:"d1-to-turso",operationId:"stage7-complete-bootstrap",sourceDb:db.source,targetDb:db.remote,
      pageSize:10,maxPagesPerRun:100,checkSourceBudget:allow,checkTargetBudget:allow});
    assert.equal(result.runStatus,"complete");
    assert.equal(result.entities.find(item=>item.entityType==="publication"&&item.source==="Padrones y Comunicados")?.rowsCopied,1);
    for(const table of ["news_items","news_sources","juntas_document_revisions","juntas_import_checkpoint","sync_state","fdci_import_checkpoint_public"])
      assert.equal(db.remoteRaw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n,1,table);
  }finally{db.sourceRaw.close();db.remoteRaw.close();db.targetRaw.close();}
});

test("rollback copia Turso a D1 y marca ausentes como retirados sin tocar vínculos privados", async()=>{
  const db=databases();
  try{
    const current=row("sime:1");db.remoteRaw.prepare(`INSERT INTO publications(${columns.join(",")}) VALUES(${columns.map(()=>"?").join(",")})`).run(...columns.map(key=>current[key]));
    const stale=row("sime:stale");db.targetRaw.prepare(`INSERT INTO publications(${columns.join(",")}) VALUES(${columns.map(()=>"?").join(",")})`).run(...columns.map(key=>stale[key]));
    db.targetRaw.prepare("INSERT INTO saved_publications VALUES('teacher-1','sime:stale')").run();
    const args={direction:"turso-to-d1",entityType:"publication",source:"SIME",operationId:"stage7-rollback-sime",sourceDb:db.remote,targetDb:db.target,pageSize:1,maxRows:10,maxBytes:100000,checkSourceBudget:allow,checkTargetBudget:allow};
    let result=await transferPublicCatalog(args);while(result.status!=="complete")result=await transferPublicCatalog(args);
    assert.equal(db.targetRaw.prepare("SELECT content_hash FROM publications WHERE id='sime:1'").get().content_hash,"a".repeat(64));
    assert.equal(db.targetRaw.prepare("SELECT removed_at FROM publications WHERE id='sime:stale'").get().removed_at!==null,true);
    assert.equal(db.targetRaw.prepare("SELECT COUNT(*) AS n FROM saved_publications WHERE publication_id='sime:stale'").get().n,1);
    db.remoteRaw.prepare("UPDATE turso_catalog_sync_lock SET owner='active-import',lease_until=? WHERE id=1").run(Date.now()+60_000);
    await assert.rejects(transferPublicCatalog({...args,operationId:"stage7-busy"}),/TURSO_BUSY/);
  }finally{db.sourceRaw.close();db.remoteRaw.close();db.targetRaw.close();}
});

test("transfer exige guardias de ambos proveedores y límites antes de escribir",async()=>{
  const db=databases();
  try{
    const item=row("sime:1");db.sourceRaw.prepare(`INSERT INTO publications(${columns.join(",")}) VALUES(${columns.map(()=>"?").join(",")})`).run(...columns.map(key=>item[key]));
    const args={direction:"d1-to-turso",entityType:"publication",source:"SIME",operationId:"stage7-limited",sourceDb:db.source,targetDb:db.remote,pageSize:1,maxRows:1,maxBytes:1,checkSourceBudget:allow,checkTargetBudget:allow};
    await assert.rejects(transferPublicCatalog(args),/LIMIT_REACHED/);
    assert.equal(db.remoteRaw.prepare("SELECT COUNT(*) AS n FROM publications").get().n,0);
    await assert.rejects(transferPublicCatalog({...args,operationId:"stage7-no-guard",checkTargetBudget:undefined}),/PROVIDER_GUARDS_REQUIRED/);
  }finally{db.sourceRaw.close();db.remoteRaw.close();db.targetRaw.close();}
});

test("planes por catálogo no cruzan Designaciones, Padrones y Comunicados y avanzan por ventanas físicas",async()=>{
  const db=databases();
  try {
    const rows=[
      Object.assign(row("sime:designation"),{source:"SIME",kind:"vacante"}),
      Object.assign(row("sime:info"),{source:"SIME",kind:"informacion"}),
      Object.assign(row("padrones:1"),{source:"Padrones y Comunicados",kind:"junta",category:"Padrones"}),
      Object.assign(row("comunicados:1"),{source:"Padrones y Comunicados",kind:"junta",category:"Comunicados"}),
      Object.assign(row("padrones:2"),{source:"Padrones y Comunicados",kind:"junta",category:"Padrones"}),
    ];
    const insert=db.sourceRaw.prepare(`INSERT INTO publications(${columns.join(",")}) VALUES(${columns.map(()=>"?").join(",")})`);
    for(const item of rows)insert.run(...columns.map(column=>item[column]));
    const window=forwardPublicationWindow("Padrones","",2);
    const firstPage=await db.source.prepare(window.sql).bind(...window.args).all();
    assert.equal(firstPage.results.length,2);
    assert.deepEqual(firstPage.results.map(item=>item.scan_position),["1","2"]);
    const run=async(catalog,operationId)=>runPublicCatalogBootstrap({direction:"d1-to-turso",operationId,sourceDb:db.source,targetDb:db.remote,
      plan:PUBLIC_CATALOG_MIGRATION_PLANS[catalog],pageSize:2,maxPagesPerRun:10,maxRows:100,maxBytes:100_000,
      runBudget:{rowsCopied:0,bytesCopied:0,maxRows:100,maxBytes:100_000},checkSourceBudget:allow,checkTargetBudget:allow});
    assert.equal((await run("designaciones","scope-designaciones-v1")).runStatus,"complete");
    assert.equal((await run("padrones","scope-padrones-v1")).runStatus,"complete");
    assert.equal((await run("comunicados","scope-comunicados-v1")).runStatus,"complete");
    assert.deepEqual(db.remoteRaw.prepare("SELECT id FROM publications ORDER BY id").all().map(item=>item.id),
      ["comunicados:1","padrones:1","padrones:2","sime:designation"]);
  }finally{db.sourceRaw.close();db.remoteRaw.close();db.targetRaw.close();}
});

test("el tope acumulado por corrida rechaza una página sin escribirla",async()=>{
  const db=databases();
  try{
    const item=row("sime:1");db.sourceRaw.prepare(`INSERT INTO publications(${columns.join(",")}) VALUES(${columns.map(()=>"?").join(",")})`).run(...columns.map(key=>item[key]));
    const runBudget={rowsCopied:0,bytesCopied:0,maxRows:0,maxBytes:100_000};
    await assert.rejects(runPublicCatalogTransfer({direction:"d1-to-turso",entityType:"publication",source:"SIME",operationId:"run-budget-test",
      sourceDb:db.source,targetDb:db.remote,pageSize:1,maxRows:100,maxBytes:100_000,runBudget,checkSourceBudget:allow,checkTargetBudget:allow}),/CATALOG_TRANSFER_RUN_LIMIT_REACHED/);
    assert.equal(db.remoteRaw.prepare("SELECT COUNT(*) n FROM publications").get().n,0);
    assert.deepEqual(runBudget,{rowsCopied:0,bytesCopied:0,maxRows:0,maxBytes:100_000});
  }finally{db.sourceRaw.close();db.remoteRaw.close();db.targetRaw.close();}
});

test("News canary enforces 100 rows per run and 500 rows plus 10 MiB across items and sources", async()=>{
  const db=databases();
  try {
    db.sourceRaw.exec(`CREATE INDEX IF NOT EXISTS idx_news_order ON news_items(id);`);
    const itemInsert=db.sourceRaw.prepare("INSERT INTO news_items(id,status,editorial_title,editorial_summary,relevance,featured,published_at,created_at,updated_at) VALUES(?, 'published', ?, '', 'informativa', 0, '2026-12-02', 'now', 'now')");
    for(let i=0;i<300;i++) itemInsert.run(`news:${String(i).padStart(4,"0")}`,`Noticia ${i}`);
    const sourceInsert=db.sourceRaw.prepare("INSERT INTO news_sources VALUES(?, ?, NULL, 'Fuente', 'Aviso', 'https://example.test/a', 'https://example.test/a', 'official', 1, 0, NULL, 'now')");
    for(let i=0;i<201;i++) sourceInsert.run(`source:${String(i).padStart(4,"0")}`,`news:${String(i%300).padStart(4,"0")}`);
    const args={direction:"d1-to-turso",operationId:"news-canary-hard-limits",sourceDb:db.source,targetDb:db.remote,
      pageSize:100,maxRows:500,maxBytes:10*1024*1024,checkSourceBudget:allow,checkTargetBudget:allow};
    await assert.rejects(runPublicCatalogTransfer({...args,entityType:"news_item",pageSize:101,maxPagesPerRun:1,newsCanary:true}),/ARGUMENTS_INVALID/);
    await assert.rejects(runPublicCatalogTransfer({...args,entityType:"news_item",maxPagesPerRun:2,newsCanary:true}),/NEWS_CANARY_ONE_PAGE_PER_RUN_REQUIRED/);
    let items;
    do { items=await runPublicCatalogTransfer({...args,entityType:"news_item",maxPagesPerRun:1,newsCanary:true}); } while(items.runStatus!=="complete");
    let sources, capped=false;
    for(let page=0;page<4&&!capped;page++) {
      try { sources=await runPublicCatalogTransfer({...args,entityType:"news_source",maxPagesPerRun:1,newsCanary:true}); if(sources.runStatus==="complete") break; }
      catch(error) { assert.match(error.message,/NEWS_CANARY_OPERATION_LIMIT_REACHED|LIMIT_REACHED/); capped=true; }
    }
    assert.equal(db.remoteRaw.prepare("SELECT COUNT(*) n FROM news_items").get().n,300);
    assert.equal(db.remoteRaw.prepare("SELECT COUNT(*) n FROM news_sources").get().n,200);
    assert.equal(Number(db.remoteRaw.prepare("SELECT SUM(rows_copied) n FROM turso_catalog_transfer_state WHERE operation_id=?").get("news-canary-hard-limits").n),500);
    assert.ok(capped);
  } finally {db.sourceRaw.close();db.remoteRaw.close();db.targetRaw.close();}
});

test("News canary rejects a page that would cross the 10 MiB aggregate byte ceiling", async()=>{
  const db=databases();
  try {
    db.sourceRaw.prepare("INSERT INTO news_items(id,status,editorial_title,editorial_summary,editorial_body,relevance,featured,published_at,created_at,updated_at) VALUES('news:large','published','Grande','','', 'informativa',0,'2026-12-02','now','now')")
      .run();
    db.sourceRaw.prepare("UPDATE news_items SET editorial_body=? WHERE id='news:large'").run("x".repeat(10*1024*1024));
    await assert.rejects(runPublicCatalogTransfer({direction:"d1-to-turso",entityType:"news_item",operationId:"news-canary-byte-limit",
      sourceDb:db.source,targetDb:db.remote,pageSize:100,maxRows:500,maxBytes:10*1024*1024,checkSourceBudget:allow,checkTargetBudget:allow}),/LIMIT_REACHED/);
    assert.equal(db.remoteRaw.prepare("SELECT COUNT(*) n FROM news_items").get().n,0);
  } finally {db.sourceRaw.close();db.remoteRaw.close();db.targetRaw.close();}
});

test("inverse News recovery restores public fields, archives Turso-absent items and preserves editorial identities", async()=>{
  const db=databases();
  try {
    db.targetRaw.exec(`CREATE TABLE news_items(id TEXT PRIMARY KEY,origin_publication_id TEXT,status TEXT,editorial_title TEXT,editorial_summary TEXT,
      editorial_body TEXT,topic TEXT,relevance TEXT,featured INTEGER,valid_from TEXT,valid_until TEXT,published_at TEXT,replaced_by_news_id TEXT,
      hero_image_url TEXT,hero_image_alt TEXT,hero_image_credit TEXT,hero_image_source_url TEXT,hero_image_rights_note TEXT,hero_image_rights_url TEXT,
      created_at TEXT,updated_at TEXT,created_by_user_id TEXT,approved_by_user_id TEXT,approved_at TEXT);
      CREATE TABLE news_sources(id TEXT PRIMARY KEY,news_item_id TEXT,publication_id TEXT,source_name TEXT,source_title TEXT,url TEXT,normalized_url TEXT,
      source_type TEXT,is_primary INTEGER,position INTEGER,source_published_at TEXT,created_at TEXT);
      CREATE TABLE news_events(id TEXT PRIMARY KEY,news_item_id TEXT,actor_user_id TEXT,actor_kind TEXT,action TEXT,previous_status TEXT,next_status TEXT,details TEXT,created_at TEXT);`);
    db.targetRaw.prepare("INSERT INTO news_items(id,status,editorial_title,editorial_summary,relevance,featured,published_at,created_at,updated_at,created_by_user_id,approved_by_user_id,approved_at) VALUES('news:current','published','Old title','','informativa',0,'2026-12-01','created','updated','author-1','approver-1','approved-at')").run();
    db.targetRaw.prepare("INSERT INTO news_items(id,status,editorial_title,editorial_summary,relevance,featured,published_at,created_at,updated_at,created_by_user_id) VALUES('news:stale','published','Retirada','','informativa',0,'2026-12-01','created','updated','author-2')").run();
    db.remoteRaw.prepare("INSERT INTO news_items(id,status,editorial_title,editorial_summary,relevance,featured,published_at,created_at,updated_at) VALUES('news:current','published','Current title','','informativa',0,'2026-12-02','created','now')").run();
    const args={direction:"turso-to-d1",operationId:"news-rollback-recovery",sourceDb:db.remote,targetDb:db.target,pageSize:1,maxRows:500,maxBytes:10*1024*1024,checkSourceBudget:allow,checkTargetBudget:allow};
    let result=await runPublicCatalogTransfer({...args,entityType:"news_item"}); while(result.status!=="complete")result=await runPublicCatalogTransfer({...args,entityType:"news_item"});
    result=await runPublicCatalogTransfer({...args,entityType:"news_source"}); while(result.status!=="complete")result=await runPublicCatalogTransfer({...args,entityType:"news_source"});
    do { result=await reconcilePublicNewsFromTurso({...args,pageSize:10}); } while(result.status!=="complete");
    assert.equal(db.targetRaw.prepare("SELECT editorial_title FROM news_items WHERE id='news:current'").get().editorial_title,"Current title");
    assert.equal(db.targetRaw.prepare("SELECT created_by_user_id,approved_by_user_id,approved_at FROM news_items WHERE id='news:current'").get().created_by_user_id,"author-1");
    assert.equal(db.targetRaw.prepare("SELECT approved_by_user_id FROM news_items WHERE id='news:current'").get().approved_by_user_id,"approver-1");
    assert.equal(db.targetRaw.prepare("SELECT status,created_by_user_id FROM news_items WHERE id='news:stale'").get().status,"archived");
    assert.equal(db.targetRaw.prepare("SELECT COUNT(*) n FROM news_events WHERE news_item_id='news:stale' AND action='archive'").get().n,1);
  } finally {db.sourceRaw.close();db.remoteRaw.close();db.targetRaw.close();}
});


test("forward canary advances across private windows, withdrawals and a failed commit", async () => {
  const db = databases();
  try {
    db.sourceRaw.exec(`DROP TABLE news_sources; DROP TABLE news_items;
      CREATE TABLE "user"(id TEXT PRIMARY KEY);`);
    db.sourceRaw.exec(migrations("migrations/0021_news_editorial.sql"));
    db.sourceRaw.exec(migrations("migrations/0022_news_media_content.sql"));
    const insert = db.sourceRaw.prepare("INSERT INTO news_items(id,status,published_at,editorial_title) VALUES(?,?,?,?)");
    const source = db.sourceRaw.prepare(`INSERT INTO news_sources(id,news_item_id,source_name,source_title,url,normalized_url,source_type)
      VALUES(?,?,'Ministerio',?,'https://example.org','https://example.org','official')`);
    const expected = [];
    for (let i = 0; i < 3017; i++) {
      const id = "n" + (9000 - i);
      const published = i > 199 && i % 17 === 0;
      insert.run(id, published ? "published" : "candidate", published ? "today" : null, published ? id : "PRIVATE");
      source.run("s" + id, id, published ? id : "PRIVATE");
      if (published) expected.push(id);
    }
    const withdrawn = expected.pop();
    for (const entityType of ["news_item","news_source"]) {
      const args = { operationId:"news-private-windows", direction:"d1-to-turso", entityType,
        sourceDb:db.source, targetDb:db.remote, pageSize:100, maxPagesPerRun:1, newsCanary:true,
        checkSourceBudget:allow, checkTargetBudget:allow };
      let page = await runPublicCatalogTransfer(args);
      assert.equal(page.rowsCopied, 0);
      assert.equal(page.cursor, "rowid:100");
      assert.equal(page.runStatus, "yielded");
      db.sourceRaw.prepare("UPDATE news_items SET status='archived' WHERE id=?").run(withdrawn);
      await assert.rejects(runPublicCatalogTransfer({...args,targetDb:{...db.remote,
        batch:async()=>{throw Error("SIMULATED_INTERRUPTION");}}}), /SIMULATED_INTERRUPTION/);
      let pages = 1;
      while (page.runStatus !== "complete") {
        assert.ok(++pages <= 31);
        page = await runPublicCatalogTransfer(args);
      }
      assert.equal(pages,31);
      assert.equal(page.rowsCopied,expected.length);
      const table = entityType === "news_item" ? "news_items" : "news_sources";
      const ids = db.remoteRaw.prepare("SELECT id FROM " + table + " ORDER BY id").all().map(r=>r.id);
      assert.deepEqual(ids,expected.map(id=>entityType === "news_item" ? id : "s"+id).sort());
      assert.deepEqual((await runPublicCatalogTransfer(args)).rowsCopied, expected.length);
    }
  } finally { db.sourceRaw.close(); db.remoteRaw.close(); db.targetRaw.close(); }
});
