import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/d1-independence-audit.yml", import.meta.url), "utf8");
const pullRequest = workflow.split(/^  pull_request:\r?$/m)[1]?.split(/^  push:\r?$/m)[0] || "";

test("candidate PR audit has no path filter that can suppress the required check", () => {
  assert.match(pullRequest, /^\s+branches:\s*$/m);
  assert.match(pullRequest, /^\s+- ['"]?candidate\/turso-stage7-consolidated-20261202['"]?\s*$/m);
  assert.doesNotMatch(pullRequest, /^\s+paths(?:-ignore)?:/m);
  assert.match(workflow, /^  audit:\s*$/m);
});

test("candidate audit runs the operational, strict-freeze, and Worker configuration regressions", () => {
  for (const testFile of [
    "scripts/diagnose-d1-turso-migration.test.mjs",
    "scripts/verify-d1-operational-readiness.test.mjs",
    "scripts/verify-d1-writer-freeze.test.mjs",
    "scripts/d1-writer-workflow-freeze.test.mjs",
    "scripts/run-d1-batch-extraction.test.mjs",
    "scripts/production-launch.test.mjs",
  ]) assert.ok(workflow.includes(testFile), `workflow must run ${testFile}`);
  assert.match(workflow, /^\s+run: pnpm build\s*$/m);
});
