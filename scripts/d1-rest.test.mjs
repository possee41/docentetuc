import assert from "node:assert/strict";
import test from "node:test";
import { createD1Rest } from "./d1-rest.mjs";

const accountId="0123456789abcdef0123456789abcdef";
const databaseId="baaf5886-0123-4948-96da-aa7106424549";

test("request and batch caps precede HTTP; measured cost can stop the page after its response", async () => {
  let calls=0;
  const fetcher=async () => {
    calls++;
    return Response.json({success:true,result:[{success:true,results:[],meta:{rows_read:512,rows_written:0}}]});
  };
  const db=createD1Rest({accountId,databaseId,token:"x".repeat(24),fetcher,maxRequests:1,maxBatchStatements:1,
    checkBudget: metrics => {if(metrics.rowsRead>500) throw Error("over budget");}});
  const stmt=db.prepare("SELECT id FROM news_items LIMIT 1");
  await assert.rejects(db.batch([stmt,stmt]),/D1_BATCH_INVALID/);
  assert.equal(calls,0);
  await assert.rejects(stmt.all(),/over budget/);
  assert.equal(db.metricsAreComplete(),true);
  await assert.rejects(stmt.all(),/D1_REQUEST_LIMIT/);
  assert.deepEqual(db.metrics(),{requests:1,rowsRead:512,rowsWritten:0});
});

test("D1 REST batch sends a single atomic batch and aggregates provider metrics",async()=>{
  let calls=0,request;
  const db=createD1Rest({accountId,databaseId,token:"x".repeat(24),fetcher:async(_url,init)=>{
    calls++;request=JSON.parse(init.body);
    return new Response(JSON.stringify({success:true,result:[
      {success:true,results:[],meta:{rows_read:2,rows_written:1}},
      {success:true,results:[],meta:{rows_read:0,rows_written:2}},
    ]}),{status:200});
  }});
  await db.batch([db.prepare("UPDATE news_items SET status=? WHERE id=?").bind("archived","n1"),
    db.prepare("INSERT INTO news_events(id,details) VALUES(?,?)").bind("event-1",JSON.stringify({op:"rollback"}))]);
  assert.equal(calls,1);
  assert.equal(request.batch.length,2);
  assert.deepEqual(request.batch[0].params,["\"archived\"","\"n1\""]);
  assert.deepEqual(db.metrics(),{requests:1,rowsRead:2,rowsWritten:3});
});

test("D1 REST batch rejects an incomplete provider response without emitting details",async()=>{
  const db=createD1Rest({accountId,databaseId,token:"x".repeat(24),fetcher:async()=>new Response(JSON.stringify({success:true,result:[]}),{status:200})});
  await assert.rejects(db.batch([db.prepare("UPDATE news_items SET status=? WHERE id=?").bind("archived","n1")]),/D1_QUERY_FAILED/);
  assert.equal(db.metricsAreComplete(),false);
});
