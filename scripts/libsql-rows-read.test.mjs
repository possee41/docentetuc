import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createClient } from "@libsql/client";

test("@libsql/client 0.18 exposes rows but no physical rowsRead counter", async () => {
  const client=createClient({url:"file::memory:"});
  try{
    await client.execute("CREATE TABLE metric_probe(id INTEGER PRIMARY KEY)");
    await client.execute("INSERT INTO metric_probe VALUES (1)");
    const result=await client.execute("SELECT * FROM metric_probe WHERE id>? ORDER BY id LIMIT ?",[0,100]);
    assert.deepEqual(result.rows.map(row=>row.id),[1]);
    assert.equal("rowsRead" in result,false);
    assert.equal("rows_read" in result,false);
    assert.deepEqual(Object.keys(result).sort(),["columnTypes","columns","lastInsertRowid","rows","rowsAffected"].sort());
  }finally{client.close();}
});

test("las consultas de conciliación Turso recorren claves primarias con LIMIT", async () => {
  const client=createClient({url:"file::memory:"});
  try{
    const schema=["0001_public_catalog.sql","0002_full_public_catalog.sql"].map(file=>
      readFileSync(new URL(`../turso/migrations/${file}`,import.meta.url),"utf8")).join("\n");
    await client.executeMultiple(schema);
    for(const table of ["news_items","news_sources"]){
      const result=await client.execute(`EXPLAIN QUERY PLAN SELECT id FROM ${table} WHERE id>? ORDER BY id LIMIT ?`,["",100]);
      const detail=result.rows.map(row=>String(row.detail)).join(" ");
      assert.match(detail,/SEARCH .*USING (?:COVERING )?INDEX .*\(id>\?\)/);
    }
  }finally{client.close();}
});
