import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workflow = await readFile(new URL("../.github/workflows/turso-public-catalog-migrate.yml", import.meta.url), "utf8");

test("migration reservation step receives the scoped workflow token used by gh", () => {
  const step = workflow.match(/- name: Add full-migration reservation[\s\S]*?(?=\n      - name:|\n  paired-preflight:)/)?.[0];
  assert.ok(step, "full migration reservation step exists");
  assert.match(step, /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  assert.match(workflow, /permissions:\s*\r?\n  contents:\s*read\r?\n  actions:\s*read/);
});

test("read-only diagnosis wires existing public sync token only to its SELECT probe and reads freeze from vars context", () => {
  const job = workflow.match(/^  diagnose:[\s\S]*?(?=^  catalog-transfer:)/m)?.[0];
  assert.ok(job, "diagnose job exists");
  assert.match(job, /TURSO_PUBLIC_AUTH_TOKEN:\s*\$\{\{\s*secrets\.TURSO_SYNC_AUTH_TOKEN\s*\}\}/);
  assert.match(job, /D1_TURSO_MIGRATION_FREEZE:\s*\$\{\{\s*vars\.D1_TURSO_MIGRATION_FREEZE\s*\}\}/);
  assert.match(job, /GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}/);
  assert.match(job, /TURSO_PRIVATE_AUTH_TOKEN:\s*\$\{\{\s*secrets\.TURSO_PRIVATE_AUTH_TOKEN\s*\}\}/);
});
