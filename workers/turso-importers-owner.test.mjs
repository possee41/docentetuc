import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { storeFdciBatch } from "./fdci-receiver.mjs";
import { storePublicSourceBatch } from "./public-source-receiver.mjs";
import { storeSimeBatch } from "./sime-receiver.mjs";
import { createTursoPublicDatabase } from "./turso-public-owner.mjs";

function dbFixture(){
  const raw=new DatabaseSync(":memory:");
  for(const migration of ["0001_public_catalog.sql","0002_full_public_catalog.sql","0003_public_catalog_source_health.sql","0004_catalog_transfer_state.sql"])
    raw.exec(readFileSync(new URL(`../turso/migrations/${migration}`,import.meta.url),"utf8"));
  const client={async execute({sql,args=[]}){const statement=raw.prepare(sql);if(/^\s*SELECT/i.test(sql)){const rows=statement.all(...args);return{rows,rowsRead:rows.length};}const result=statement.run(...args);return{rows:[],rowsAffected:Number(result.changes),rowsWritten:Number(result.changes)};},
    async batch(statements){raw.exec("BEGIN");try{const results=statements.map(({sql,args=[]})=>{const statement=raw.prepare(sql);if(/^\s*SELECT/i.test(sql))return{rows:statement.all(...args),rowsRead:0};const result=statement.run(...args);return{rows:[],rowsAffected:Number(result.changes),rowsWritten:Number(result.changes)};});raw.exec("COMMIT");return results;}catch(error){raw.exec("ROLLBACK");throw error;}},close(){}};
  return{raw,db:createTursoPublicDatabase(client)};
}

test("SIME, FDCI y Juntas pueden importar directamente al esquema canónico Turso",async()=>{
  const {raw,db}=dbFixture();
  try{
    const sime={id:"sime:10",externalId:"10",kind:"vacante",category:"Vacante",title:"SIME sintética",summary:"",level:"",area:"",junta:"",location:"",shift:"",character:"",startsAt:null,endsAt:null,status:"OPEN",officialUrl:"https://sime.educaciontuc.gov.ar/10",metadata:"{}",contentHash:"a".repeat(64),sourceUpdatedAt:null,sourcePublishedAt:null,registrationOpenAt:null,registrationCloseAt:null,expiresAt:null,normalizedStatus:"ACTIVE"};
    const simeResult=await storeSimeBatch(db,[sime]);assert.equal(simeResult.created,1);assert.equal(raw.prepare("SELECT source FROM publications WHERE id='sime:10'").get().source,"SIME");
    const fdci={id:"fdci:course:22",externalId:"22",kind:"capacitacion",category:"Curso",title:"FDCI sintética",summary:"",level:"",area:"",location:"",character:"",circuit:"UNKNOWN",sourceCircuitRaw:"",circuitInferenceSource:"unknown",circuitConfidence:0,startsAt:null,endsAt:null,status:"ACTIVE",officialUrl:"https://capacitaciondocente.educaciontuc.gov.ar/22",metadata:"{}",contentHash:"b".repeat(64),sourceUpdatedAt:null,registrationOpenAt:null,registrationCloseAt:null,expiresAt:null,normalizedStatus:"ACTIVE"};
    const fdciResult=await storeFdciBatch(db,[fdci],null,null,{canonicalTurso:true});assert.equal(fdciResult.created,1);assert.equal(raw.prepare("SELECT source FROM publications WHERE id='fdci:course:22'").get().source,"Capacitación Docente");
    const junta={id:"padrones:88",source:"Padrones y Comunicados",externalId:"88",kind:"junta",category:"Padrones",title:"Padrón sintético",summary:"",level:"",area:"",junta:"Capital",location:"",shift:"",character:"",startsAt:null,endsAt:null,status:"vigente",officialUrl:"https://padrones.educaciontuc.gov.ar/88",metadata:"{}",contentHash:"c".repeat(64),sourceUpdatedAt:null,sourcePublishedAt:null,registrationOpenAt:null,registrationCloseAt:null,expiresAt:null,normalizedStatus:"ACTIVE"};
    const source={name:"Padrones y Comunicados"};
    const first=await storePublicSourceBatch(db,source,[junta],{canonicalTurso:true});assert.equal(first.created,1);
    const changed={...junta,title:"Padrón actualizado",contentHash:"d".repeat(64)};
    const second=await storePublicSourceBatch(db,source,[changed],{canonicalTurso:true});assert.equal(second.updated,1);
    assert.equal(raw.prepare("SELECT title FROM publications WHERE id='padrones:88'").get().title,"Padrón actualizado");
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM juntas_document_revisions WHERE publication_id='padrones:88'").get().n,2);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM publications").get().n,3);
  }finally{raw.close();}
});
