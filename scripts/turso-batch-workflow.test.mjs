import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow=readFileSync(new URL("../.github/workflows/turso-public-catalog-migrate.yml",import.meta.url),"utf8");
const block=(name,next)=>workflow.slice(workflow.indexOf(`  ${name}:`),workflow.indexOf(`  ${next}:`));
const cloudflare=block("cloudflare-preflight","turso-preflight");
const turso=block("turso-preflight","paired-preflight");
const paired=block("paired-preflight","catalog-transfer");
const transfer=block("catalog-transfer","full-d1-migration");
const migration=workflow.slice(workflow.indexOf("  full-d1-migration:"));

test("reuses read-environment secrets and applies only a same-run paired preflight",()=>{
  assert.match(cloudflare,/environment: turso-news-canary-cloudflare-read/);
  assert.match(cloudflare,/secrets\.CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(cloudflare,/D1_READ_TOKEN|TURSO_SYNC_AUTH_TOKEN/);
  assert.match(turso,/environment: turso-news-canary-turso-read/);
  assert.match(turso,/secrets\.TURSO_PLATFORM_READ_TOKEN/);
  assert.doesNotMatch(turso,/D1_READ_TOKEN|TURSO_SYNC_AUTH_TOKEN/);
  assert.match(paired,/verify-provider-preflight-pair\.mjs/);
  assert.match(paired,/github\.sha/);
  assert.match(transfer,/environment: turso-news-canary-apply/);
  assert.doesNotMatch(transfer,/secrets\.CLOUDFLARE_API_TOKEN|secrets\.TURSO_PLATFORM_READ_TOKEN/);
  assert.match(migration,/inputs\.execute == true/);
  assert.match(migration,/D1_TURSO_EXECUTE: \$\{\{ inputs\.execute \}\}/);
  assert.match(migration,/secrets\.CLOUDFLARE_API_TOKEN \|\| secrets\.D1_EXPORT_TOKEN/);
  assert.match(migration,/D1_WRITER_FREEZE_REPORT_FILE/);
  assert.match(workflow,/options: \[designaciones, capacitaciones, padrones, comunicados\]/);
  assert.match(workflow,/inputs\.execute == true/);
  assert.match(transfer,/name: Transfer bounded catalog batch/);
  assert.match(transfer,/TURSO_READ_AUTH_TOKEN: \$\{\{ secrets\.TURSO_READ_AUTH_TOKEN \}\}/);
  assert.match(transfer,/node scripts\/probe-turso-read-only\.mjs[\s\S]*?name: Transfer bounded catalog batch/);
});
