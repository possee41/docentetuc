import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow=readFileSync(new URL("../.github/workflows/turso-public-catalog-migrate.yml",import.meta.url),"utf8");
const block=(name,next)=>workflow.slice(workflow.indexOf(`  ${name}:`),workflow.indexOf(`  ${next}:`));
const cloudflare=block("cloudflare-preflight","turso-preflight");
const turso=block("turso-preflight","paired-preflight");
const paired=block("paired-preflight","catalog-transfer");
const diagnose=block("diagnose","catalog-transfer");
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

test("diagnose is Apply-protected and cannot enter a write job",()=>{
  assert.match(workflow,/options: \[diagnose, catalog, migrate, rollback-before-cutover, rollback-after-cutover\]/);
  assert.match(workflow,/MODE" == "diagnose"[\s\S]*?EXECUTE" == "false"/);
  assert.match(paired,/if: inputs\.mode != 'diagnose'/);
  assert.match(diagnose,/if: \$\{\{ !cancelled\(\) && needs\.identity\.result == 'success'/);
  assert.equal((diagnose.match(/if: \$\{\{ !cancelled\(\)/g) || []).length,3);
  assert.doesNotMatch(diagnose,/if: !cancelled\(\)/);
  assert.doesNotMatch(diagnose,/if: always\(\)/);
  assert.match(diagnose,/inputs\.execute == false/);
  assert.match(diagnose,/environment: turso-news-canary-apply/);
  assert.match(diagnose,/D1_TURSO_EXECUTE: 'false'/);
  assert.match(diagnose,/D1_EXPORT_TOKEN: \$\{\{ secrets\.D1_EXPORT_TOKEN \}\}/);
  assert.match(diagnose,/TURSO_PRIVATE_AUTH_TOKEN: \$\{\{ secrets\.TURSO_PRIVATE_AUTH_TOKEN \}\}/);
  assert.match(diagnose,/TURSO_PUBLIC_AUTH_TOKEN: \$\{\{ secrets\.TURSO_READ_AUTH_TOKEN \}\}/);
  assert.match(diagnose,/CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.D1_EXPORT_TOKEN \}\}/);
  assert.match(diagnose,/diagnose-d1-turso-migration\.mjs/);
  assert.doesNotMatch(diagnose,/wrangler d1 export|d1:migrate-to-turso|run-public-catalog-turso-transfer|executeMultiple|\.batch\(/);
  assert.doesNotMatch(diagnose,/needs:.*paired-preflight/);
  assert.match(workflow,/inputs\.mode == 'migrate' \|\| inputs\.mode == 'rollback-before-cutover' \|\| inputs\.mode == 'rollback-after-cutover'/);
});
