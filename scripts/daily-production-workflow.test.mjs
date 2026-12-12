import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/daily-production-sources.yml", import.meta.url), "utf8");

test("cada fuente diaria usa su propia aprobación inmutable y la rama predeterminada", () => {
  assert.match(workflow, /github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/);
  assert.match(workflow, /DAILY_DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  for (const key of ["DAILY_PRODUCTION_SIME_APPROVED_SHA", "DAILY_PRODUCTION_INFD_APPROVED_SHA",
    "DAILY_PRODUCTION_CENET_APPROVED_SHA"]) {
    assert.match(workflow, new RegExp(`vars\\.${key}`), key);
    // The inline validator reads process.env by the same per-source name.
    assert.match(workflow, new RegExp(`${key}: \\$\\{\\{ vars\\.${key} \\}\\}`), key);
  }
  // Historical revisions must not be pinned in code; approval comes from a variable.
  for (const historical of ["7cd0f8321728ca4296484d850ddc59e92bd2ede9", "e7fc12fe3454f865b53c0c45f36b5568653dc02c"])
    assert.equal(workflow.includes(historical), false, historical);
});

test("SIME puede habilitarse sin INFoD ni CeNET suspendidos", () => {
  const sime = workflow.match(/DAILY_PRODUCTION_SIME_ENABLED == 'true'/g) ?? [];
  assert.ok(sime.length >= 1);
  assert.doesNotMatch(workflow, /DAILY_PRODUCTION_SIME_ENABLED[^\n]*DAILY_PRODUCTION_INFD_ENABLED/);
  assert.doesNotMatch(workflow, /DAILY_PRODUCTION_SIME_ENABLED[^\n]*DAILY_PRODUCTION_CENET_ENABLED/);
  assert.match(workflow, /DAILY_PRODUCTION_INFD_ENABLED == 'true'/);
  assert.match(workflow, /DAILY_PRODUCTION_CENET_ENABLED == 'true'/);
});

test("un SHA ausente no habilita ninguna ejecución", () => {
  assert.match(workflow, /if \(!\/\^\[a-f0-9\]\{40\}\$\/\.test\(approved \|\| ''\)/);
  assert.match(workflow, /approved !== process\.env\.DAILY_APPROVED_SHA/);
  assert.match(workflow, /approved !== process\.env\.IMPORT_GATEWAY_APPROVED_SHA/);
});
