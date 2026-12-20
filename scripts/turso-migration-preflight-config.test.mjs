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

test("read-only diagnosis uses separate provider-read jobs and never uses Apply credentials", () => {
  const job = workflow.match(/^  diagnose:[\s\S]*?(?=^  export-verification-freeze:)/m)?.[0];
  assert.ok(job, "diagnose job exists");
  const cloudflare = workflow.match(/^  diagnose-cloudflare-readonly:[\s\S]*?(?=^  diagnose-turso-readonly:)/m)?.[0];
  const turso = workflow.match(/^  diagnose-turso-readonly:[\s\S]*?(?=^  diagnose:)/m)?.[0];
  assert.ok(cloudflare, "Cloudflare provider-read job exists");
  assert.ok(turso, "Turso provider-read job exists");
  assert.match(cloudflare, /environment:\s*turso-news-canary-cloudflare-read/);
  assert.match(cloudflare, /CLOUDFLARE_API_TOKEN:\s*\$\{\{\s*secrets\.CLOUDFLARE_API_TOKEN\s*\}\}/);
  assert.match(cloudflare, /D1_ACCOUNT_ID:\s*\$\{\{\s*vars\.D1_READ_ACCOUNT_ID\s*\}\}/);
  assert.match(cloudflare, /D1_DATABASE_ID:\s*\$\{\{\s*vars\.D1_READ_DATABASE_ID\s*\}\}/);
  assert.match(turso, /environment:\s*turso-news-canary-turso-read/);
  assert.match(turso, /TURSO_PUBLIC_READ_AUTH_TOKEN:\s*\$\{\{\s*secrets\.TURSO_PUBLIC_READ_AUTH_TOKEN\s*\}\}/);
  assert.match(turso, /TURSO_PRIVATE_READ_AUTH_TOKEN:\s*\$\{\{\s*secrets\.TURSO_PRIVATE_READ_AUTH_TOKEN\s*\}\}/);
  assert.match(turso, /TURSO_PUBLIC_DATABASE_URL:\s*\$\{\{\s*vars\.TURSO_PUBLIC_READ_DATABASE_URL\s*\}\}/);
  assert.match(turso, /TURSO_PRIVATE_DATABASE_URL:\s*\$\{\{\s*vars\.TURSO_PRIVATE_READ_DATABASE_URL\s*\}\}/);
  assert.match(job, /D1_TURSO_MIGRATION_FREEZE:\s*\$\{\{\s*vars\.D1_TURSO_MIGRATION_FREEZE\s*\}\}/);
  assert.doesNotMatch(`${cloudflare}\n${turso}\n${job}`, /secrets\.(?:D1_EXPORT_TOKEN|D1_READ_TOKEN|TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN)/);
  assert.doesNotMatch(job, /environment:\s*turso-news-canary-apply/);
});
