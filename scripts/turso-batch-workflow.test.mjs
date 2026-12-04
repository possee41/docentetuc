import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow=readFileSync(new URL("../.github/workflows/turso-public-catalog-migrate.yml",import.meta.url),"utf8");

test("un solo Apply protegido contiene ambas cuotas y conserva SHA, artifactos y catálogo explícitos",()=>{
  assert.match(workflow,/environment: turso-news-canary-apply/);
  assert.doesNotMatch(workflow,/environment: turso-news-canary-(?:cloudflare|turso)-read/);
  assert.match(workflow,/secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(workflow,/secrets\.TURSO_PLATFORM_READ_TOKEN/);
  assert.match(workflow,/verify-provider-preflight-pair\.mjs/);
  assert.match(workflow,/github\.sha/);
  assert.doesNotMatch(workflow,/candidate_sha:/);
  assert.match(workflow,/options: \[designaciones, capacitaciones, padrones, comunicados\]/);
  assert.match(workflow,/if: inputs\.execute == true/);
});
