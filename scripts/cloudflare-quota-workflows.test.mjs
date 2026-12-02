import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = name => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");
const group = "cloudflare-account-resource-writes";
const callers = [
  ["comunicados-daily-production.yml", "maintain"],
  ["daily-production-sources.yml", "sync"],
  ["sime-import.yml", "import"],
  ["fdci-import.yml", "import"],
  ["infd-import.yml", "import"],
  ["cenet-import.yml", "import"],
  ["juntas-import.yml", "import"],
  ["news-discovery.yml", "canary"],
  ["news-discovery.yml", "production"],
  ["juntas-maintenance-production.yml", "maintain"],
];

test("resource-changing source workflows share one non-cancelling account concurrency group", () => {
  for (const [file] of callers) {
    const text = workflow(file);
    assert.match(text, new RegExp(`group: ${group}`), file);
    assert.match(text, /cancel-in-progress:\s*false/, file);
  }
});

test("each source operation depends on the reusable Analytics quota gate", () => {
  for (const [file, job] of callers) {
    const text = workflow(file);
    const jobBlock = text.split(`  ${job}:`)[1]?.split(/^  [\w-]+:/m)[0] || "";
    assert.match(jobBlock, /needs:\s*(?:\[.*quota.*\]|quota)/s, `${file}:${job}`);
  }
  assert.match(workflow("cloudflare-quota-gate.yml"), /environment:\s*juntas-production/);
  assert.match(workflow("cloudflare-quota-gate.yml"), /cloudflare-resource-analytics-report\.mjs/);
});

test("quota/report jobs only use the read token in the Analytics report step", () => {
  const gate = workflow("cloudflare-quota-gate.yml");
  assert.match(gate, /CLOUDFLARE_API_TOKEN:\s*\$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
  assert.doesNotMatch(gate, /wrangler\s+(?:deploy|d1 execute)|scripts\/import-/);
  const report = workflow("cloudflare-account-analytics-read.yml");
  assert.match(report, /branches:\s*\[codex\/cloudflare-analytics-check-20261202\]/);
  assert.match(report, /workflow_dispatch/);
});
