import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow=readFileSync(new URL("../.github/workflows/turso-public-catalog-migrate.yml",import.meta.url),"utf8");
const block=(name,next)=>workflow.slice(workflow.indexOf(`  ${name}:`),workflow.indexOf(`  ${next}:`));
const cloudflare=block("cloudflare-preflight","turso-preflight");
const turso=block("turso-preflight","paired-preflight");
const paired=block("paired-preflight","catalog-transfer");
const transfer=workflow.slice(workflow.indexOf("  catalog-transfer:"));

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
  assert.match(workflow,/options: \[designaciones, capacitaciones, padrones, comunicados\]/);
  assert.match(workflow,/if: inputs\.execute == true/);
  assert.match(transfer,/name: Transfer bounded catalog batch/);
});
