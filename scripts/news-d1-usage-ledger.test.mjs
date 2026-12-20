import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { priorD1Usage } from "./news-d1-usage-ledger.mjs";

const day="2026-12-04",nowRun={id:100,created_at:`${day}T12:00:00Z`,updated_at:`${day}T12:01:00Z`,run_attempt:1,status:"in_progress"};
function ghFor(receipt,{jobs={total_count:1,jobs:[{name:"transfer-page",conclusion:"failure",
  steps:[{name:"Copy one resumable public News page",conclusion:"failure"}]}]}}={}){
  return args=>{
    if(args[0]==="api"&&args[1].includes("actions/workflows"))return JSON.stringify({total_count:2,workflow_runs:[nowRun,
      {id:99,created_at:`${day}T10:00:00Z`,updated_at:`${day}T10:03:00Z`,run_attempt:1,status:"completed"}]});
    if(args[0]==="api"&&args[1].includes("/jobs?"))return JSON.stringify(jobs);
    if(args[0]==="run"&&args[1]==="download"){
      const dir=args[args.indexOf("--dir")+1];writeFileSync(join(dir,"d1-receipt.json"),JSON.stringify(receipt));return "";
    }
    throw Error("unexpected gh call");
  };
}

test("bloquea reintentos históricos del workflow de migración cuya medición puede ser incompleta",()=>{
  const workflows=[{file:"turso-public-catalog-migrate.yml",jobName:"full-d1-migration",stepName:"Extract or resume bounded D1 pages"}];
  const gh=()=>JSON.stringify({total_count:2,workflow_runs:[nowRun,
    {id:99,created_at:`${day}T10:00:00Z`,updated_at:`${day}T10:03:00Z`,run_attempt:2,status:"completed"}]});
  assert.throws(()=>priorD1Usage({runId:"100",day,workflows,gh}),/D1_OPERATION_HISTORY_AMBIGUOUS/);
});

test("ignora un run confirmado con cero jobs sin descontar uso D1",()=>{
  assert.deepEqual(priorD1Usage({runId:"100",day,gh:ghFor(null,{jobs:{total_count:0,jobs:[]}})}),
    {rowsRead:0,rowsWritten:0,tursoRowsReserved:0,tursoRowsReadReserved:0,tursoStorageBytesReserved:0,tursoBytesSyncedReserved:0});
});

test("sigue bloqueando un historial positivo que omite el job Apply esperado",()=>{
  assert.throws(()=>priorD1Usage({runId:"100",day,gh:ghFor(null,{jobs:{total_count:1,jobs:[{name:"identity",conclusion:"success",steps:[]}]}})}),
    /D1_OPERATION_HISTORY_INCOMPLETE/);
});

test("acepta runs históricos completos anteriores al job dedicado del probe D1",()=>{
  const workflows=[{file:"turso-public-catalog-migrate.yml",jobs:[{
    jobName:"d1-analytics-probe",stepName:"Issue exactly one fixed read-only D1 query",receiptKind:"probe",
  }]}];
  const jobs={total_count:2,jobs:[
    {name:"identity",conclusion:"success",steps:[]},
    {name:"full-d1-migration",conclusion:"skipped",steps:[]},
  ]};
  assert.deepEqual(priorD1Usage({runId:"100",day,workflows,gh:ghFor(null,{jobs})}),
    {rowsRead:0,rowsWritten:0,tursoRowsReserved:0,tursoRowsReadReserved:0,tursoStorageBytesReserved:0,tursoBytesSyncedReserved:0});
});

test("bloquea una respuesta de jobs inconsistente aunque su lista esté vacía",()=>{
  assert.throws(()=>priorD1Usage({runId:"100",day,gh:ghFor(null,{jobs:{total_count:1,jobs:[]}})}),
    /D1_OPERATION_HISTORY_INCOMPLETE/);
});

test("suma consumo verificado aunque la reconciliación posterior falle",()=>{
  assert.deepEqual(priorD1Usage({runId:"100",day,gh:ghFor({runId:"99",day,complete:true,rowsRead:321,rowsWritten:0,tursoReadReservation:500})}),
    {rowsRead:321,rowsWritten:0,tursoRowsReserved:0,tursoRowsReadReserved:500,tursoStorageBytesReserved:0,tursoBytesSyncedReserved:0});
});

test("un recibo con medición completa reserva recursos aunque el lote haya fallado",()=>{
  assert.deepEqual(priorD1Usage({runId:"100",day,gh:ghFor({runId:"99",day,complete:false,meteringComplete:true,
    rowsRead:321,rowsWritten:0,tursoRowsReserved:120,tursoRowsReadReserved:80,tursoStorageBytesReserved:400,tursoBytesSyncedReserved:400})}),
  {rowsRead:321,rowsWritten:0,tursoRowsReserved:120,tursoRowsReadReserved:80,tursoStorageBytesReserved:400,tursoBytesSyncedReserved:400});
});

test("un recibo incompleto de una operación fallida bloquea la estimación acumulada",()=>{
  assert.throws(()=>priorD1Usage({runId:"100",day,gh:ghFor({runId:"99",day,complete:false,rowsRead:0,rowsWritten:0})}),/D1_OPERATION_RECEIPT_INVALID/);
});

test("un resultado desconocido se contabiliza como estimación conservadora, no como medición",()=>{
  const receipt={runId:"99",day,meteringComplete:false,unknownOutcome:true,rowsRead:1_000,estimatedRowsRead:99_000,
    rowsWritten:0,d1ResponseBytes:90_000,estimatedResponseBytes:12_000_000,d1Requests:3};
  assert.equal(priorD1Usage({runId:"100",day,gh:ghFor(receipt)}).rowsRead,100_000);
  assert.throws(()=>priorD1Usage({runId:"100",day,gh:ghFor({...receipt,unknownOutcome:false})}),/D1_OPERATION_RECEIPT_INVALID/);
});

test("incluye recibos físicos de extracción reanudable de la migración completa",()=>{
  const workflows=[{file:"turso-public-catalog-migrate.yml",jobs:[{jobName:"full-d1-migration",stepName:"Extract or resume bounded D1 pages"}]}];
  const gh=args=>{
    if(args[0]==="api"&&args[1].includes("actions/workflows"))return JSON.stringify({total_count:2,workflow_runs:[nowRun,
      {id:99,created_at:`${day}T10:00:00Z`,updated_at:`${day}T10:03:00Z`,run_attempt:1,status:"completed"}]});
    if(args[0]==="api"&&args[1].includes("/jobs?"))return JSON.stringify({total_count:1,jobs:[{name:"full-d1-migration",conclusion:"failure",
      steps:[{name:"Extract or resume bounded D1 pages",conclusion:"success"}]}]});
    if(args[0]==="run"&&args[1]==="download"){
      const dir=args[args.indexOf("--dir")+1];
      writeFileSync(join(dir,"d1-receipt.json"),JSON.stringify({runId:"99",day,meteringComplete:true,rowsRead:98_765,rowsWritten:0,
        d1ResponseBytes:4_000_000,d1Requests:1_000,privateRowsIncluded:false}));
      return "";
    }
    throw Error("unexpected gh call");
  };
  assert.deepEqual(priorD1Usage({runId:"100",day,workflows,gh}),
    {rowsRead:98_765,rowsWritten:0,tursoRowsReserved:0,tursoRowsReadReserved:0,tursoStorageBytesReserved:0,tursoBytesSyncedReserved:0});
});

test("conserva una lectura mínima del probe D1 aunque la métrica del proveedor informe cero",()=>{
  const workflows=[{file:"turso-public-catalog-migrate.yml",jobs:[{
    jobName:"d1-analytics-probe",stepName:"Issue exactly one fixed read-only D1 query",receiptKind:"probe",
  }]}];
  const gh=args=>{
    if(args[0]==="api"&&args[1].includes("actions/workflows"))return JSON.stringify({total_count:2,workflow_runs:[nowRun,
      {id:99,created_at:`${day}T10:00:00Z`,updated_at:`${day}T10:03:00Z`,run_attempt:1,status:"completed"}]});
    if(args[0]==="api"&&args[1].includes("/jobs?"))return JSON.stringify({total_count:1,jobs:[{name:"d1-analytics-probe",
      conclusion:"success",steps:[{name:"Issue exactly one fixed read-only D1 query",conclusion:"success"}]}]});
    if(args[0]==="run"&&args[1]==="download"){
      assert.equal(args[args.indexOf("--name")+1],"d1-analytics-probe-99");
      const dir=args[args.indexOf("--dir")+1];
      writeFileSync(join(dir,"d1-analytics-probe.json"),JSON.stringify({
        schemaVersion:1,status:"ok",checkedAt:`${day}T10:01:00Z`,targetDatabaseId:"baaf5886-0123-4948-96da-aa7106424549",
        query:{sql:"SELECT 1 AS analytics_probe",rowsReturned:1,value:1},
        metering:{requests:1,rowsRead:0,rowsWritten:0,rowsReadReserved:1},
        execution:{mode:"d1-analytics-probe",readOnly:true,d1Queries:1,tursoQueries:0,sqlStatements:1,mutationAttempted:false},
      }));
      return "";
    }
    throw Error("unexpected gh call");
  };
  assert.deepEqual(priorD1Usage({runId:"100",day,workflows,gh}),
    {rowsRead:1,rowsWritten:0,tursoRowsReserved:0,tursoRowsReadReserved:0,tursoStorageBytesReserved:0,tursoBytesSyncedReserved:0});
});

test("suma la medición real del probe si supera la reserva mínima",()=>{
  const workflows=[{file:"turso-public-catalog-migrate.yml",jobs:[{
    jobName:"d1-analytics-probe",stepName:"Issue exactly one fixed read-only D1 query",receiptKind:"probe",
  }]}];
  const gh=args=>{
    if(args[0]==="api"&&args[1].includes("actions/workflows"))return JSON.stringify({total_count:2,workflow_runs:[nowRun,
      {id:99,created_at:`${day}T10:00:00Z`,updated_at:`${day}T10:03:00Z`,run_attempt:1,status:"completed"}]});
    if(args[0]==="api"&&args[1].includes("/jobs?"))return JSON.stringify({total_count:1,jobs:[{name:"d1-analytics-probe",
      conclusion:"failure",steps:[{name:"Issue exactly one fixed read-only D1 query",conclusion:"failure"}]}]});
    if(args[0]==="run"&&args[1]==="download"){
      const dir=args[args.indexOf("--dir")+1];
      writeFileSync(join(dir,"d1-analytics-probe.json"),JSON.stringify({
        schemaVersion:1,status:"read-reservation-exceeded",checkedAt:`${day}T10:01:00Z`,
        targetDatabaseId:"baaf5886-0123-4948-96da-aa7106424549",
        query:{sql:"SELECT 1 AS analytics_probe",rowsReturned:1,value:1},
        metering:{requests:1,rowsRead:2,rowsWritten:0,rowsReadReserved:1},
        execution:{mode:"d1-analytics-probe",readOnly:true,d1Queries:1,tursoQueries:0,sqlStatements:1,mutationAttempted:false},
      }));
      return "";
    }
    throw Error("unexpected gh call");
  };
  assert.equal(priorD1Usage({runId:"100",day,workflows,gh}).rowsRead,2);
});
