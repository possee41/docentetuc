import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

const sha="a".repeat(40),base={...process.env,GITHUB_REPOSITORY:"possee41/docentetuc",
  GITHUB_REF:"refs/heads/candidate/turso-stage7-consolidated-20261202",GITHUB_SHA:sha,CANDIDATE_SHA:sha};

test("el ejecutor genérico exige aprobación Apply antes de leer reportes o proveedores",()=>{
  const result=spawnSync(process.execPath,["scripts/run-public-catalog-turso-transfer.mjs"],{encoding:"utf8",env:{...base,
    PUBLIC_CATALOG_NAME:"designaciones",TURSO_CATALOG_APPLY_APPROVED:"false"}});
  assert.equal(result.status,1);
  assert.match(result.stderr,/CATALOG_TRANSFER_ENVIRONMENT_APPROVAL_REQUIRED/);
  assert.doesNotMatch(result.stdout+result.stderr,/Bearer\s+|libsql:|api\.cloudflare\.com/i);
});

test("el ejecutor genérico solo acepta los catálogos enumerados en código",()=>{
  const result=spawnSync(process.execPath,["scripts/run-public-catalog-turso-transfer.mjs"],{encoding:"utf8",env:{...base,
    PUBLIC_CATALOG_NAME:"all",TURSO_CATALOG_APPLY_APPROVED:"true"}});
  assert.equal(result.status,1);
  assert.match(result.stderr,/CATALOG_TRANSFER_IDENTITY_INVALID/);
});
