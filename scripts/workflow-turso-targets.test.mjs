import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = name => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");

test("el workflow FDCI usa el ejecutor auditado y rechaza producción D1", () => {
  const fdci = read("fdci-gateway-import.yml");
  assert.match(fdci, /scripts\/import-gate\.mjs preflight/);
  assert.match(fdci, /scripts\/import-gate\.mjs run/);
  assert.doesNotMatch(fdci, /scripts\/fdci-release\//);
  assert.match(fdci, /IMPORT_GATEWAY_DATABASE_NAME" = docentetuc-private-prod/);
  assert.match(fdci, /01a2452c-0001-7f7d-b98b-1f14f978b606/);
  assert.doesNotMatch(fdci, /baaf5886-0123-4948-96da-aa7106424549/);
});

test("el workflow de Juntas apunta a Turso y no conserva identidad D1", () => {
  const juntas = read("juntas-maintenance-production.yml");
  assert.match(juntas, /JUNTAS_DATABASE_BACKEND: turso/);
  assert.match(juntas, /JUNTAS_DATABASE_NAME: docentetuc-private-prod/);
  assert.match(juntas, /JUNTAS_DATABASE_ID: 01a2452c-0001-7f7d-b98b-1f14f978b606/);
  assert.doesNotMatch(juntas, /baaf5886-0123-4948-96da-aa7106424549/);
  assert.doesNotMatch(juntas, /docentetuc-db/);
});

test("News production usa la base privada Turso y no D1", () => {
  const news = read("news-discovery.yml");
  assert.match(news, /IMPORT_GATEWAY_DATABASE_NAME: docentetuc-private-prod/);
  assert.match(news, /IMPORT_GATEWAY_DATABASE_ID: 01a2452c-0001-7f7d-b98b-1f14f978b606/);
  assert.doesNotMatch(news, /baaf5886-0123-4948-96da-aa7106424549/);
});
