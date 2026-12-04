import { localD1TestDirectory } from "../scripts/local-d1-test-directory.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { forwardNewsWindow } from "./turso-catalog-transfer.mjs";

const require = createRequire(import.meta.url);
const { Miniflare } = require("../node_modules/.pnpm/miniflare@4.20260515.0/node_modules/miniflare");

test("D1 local bounds the actual REST page plan and physical counters across catalog sizes", async t => {
  const mf = new Miniflare({ modules:true, script:"export default {}", d1Persist: localD1TestDirectory(t), d1Databases:["DB"] });
  try {
    const db = await mf.getD1Database("DB");
    await db.prepare("CREATE TABLE publications(id TEXT PRIMARY KEY)").run();
    await db.prepare('CREATE TABLE "user"(id TEXT PRIMARY KEY)').run();
    for (const migration of ["0021_news_editorial", "0022_news_media_content"]) {
      const ddl = readFileSync(new URL("../migrations/" + migration + ".sql", import.meta.url), "utf8");
      for (const stmt of ddl.replace(/^--.*$/gm, "").split(";").filter(s=>s.trim())) await db.prepare(stmt).run();
    }
    for (const [start,end] of [[1,1000],[1001,10000]]) {
      await db.prepare(`WITH RECURSIVE seq(i) AS (VALUES(?) UNION ALL SELECT i+1 FROM seq WHERE i<?)
        INSERT INTO news_items(id,status,published_at) SELECT 'item'||i,
        CASE WHEN i%11=0 THEN 'published' ELSE 'candidate' END,'today' FROM seq`).bind(start,end).run();
      await db.prepare(`INSERT INTO news_sources(id,news_item_id,source_name,source_title,url,normalized_url,source_type)
        SELECT 's'||id,id,'synthetic','synthetic','https://example.org','https://example.org','official'
        FROM news_items WHERE rowid BETWEEN ? AND ?`).bind(start,end).run();
      for (const entity of ["news_item","news_source"]) {
        for (const cursor of ["","rowid:" + (end-100)]) {
          const query = forwardNewsWindow(entity,cursor,100);
          const sql = query.sql.replaceAll("?", () => "json_extract(?,'$')");
          const args = query.args.map(value=>JSON.stringify(value));
          const plan = (await db.prepare("EXPLAIN QUERY PLAN " + sql).bind(...args).all()).results.map(r=>r.detail);
          assert.ok(plan.some(s=>s.includes("INTEGER PRIMARY KEY")), plan.join("; "));
          assert.ok(plan.every(s=>!s.includes("TEMP B-TREE")), plan.join("; "));
          if (cursor) assert.ok(plan.some(s=>s.includes("(rowid>?)")), plan.join("; "));
          if (entity==="news_source") assert.ok(plan.some(s=>s.includes("sqlite_autoindex_news_items_1") && s.includes("id=?")));
          const page = await db.prepare(sql).bind(...args).all();
          assert.equal(page.results.length,100);
          assert.ok(page.meta.rows_read > 0 && page.meta.rows_read <= 1024, JSON.stringify(page.meta));
          assert.equal(page.meta.rows_written,0);
          for (const row of page.results.filter(r=>r.id===null)) {
            assert.ok(Object.entries(row).every(([k,v])=>k==="scan_position" || v===null));
          }
          t.diagnostic(JSON.stringify({end,entity,cursor,plan,rowsRead:page.meta.rows_read}));
        }
      }
    }
  } finally { await mf.dispose(); }
});
