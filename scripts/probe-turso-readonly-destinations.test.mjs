import assert from "node:assert/strict";
import test from "node:test";
import { probeTursoReadOnlyDestinations } from "./probe-turso-readonly-destinations.mjs";

test("public/private Turso diagnostic uses database-scoped read credentials and only SELECT 1", async () => {
  const calls = [];
  const clientFactory = options => ({
    async execute(sql) {
      calls.push({ url: options.url, token: options.authToken, sql });
      return { rows: [{ probe: 1 }] };
    },
    async close() {},
  });
  let time = 10;
  const report = await probeTursoReadOnlyDestinations({
    env: {
      GITHUB_REPOSITORY: "possee41/docentetuc",
      GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
      GITHUB_SHA: "a".repeat(40),
      GITHUB_RUN_ID: "123",
      TURSO_PUBLIC_DATABASE_URL: "libsql://public.example",
      TURSO_PRIVATE_DATABASE_URL: "libsql://private.example",
      TURSO_PUBLIC_READ_AUTH_TOKEN: "public-read-token",
      TURSO_PRIVATE_READ_AUTH_TOKEN: "private-read-token",
    },
    clientFactory,
    now: () => time++,
  });

  assert.equal(report.destinationsSeparated, true);
  assert.equal(report.public.connected, true);
  assert.equal(report.private.connected, true);
  assert.deepEqual(calls.map(call => call.sql), ["SELECT 1 AS probe", "SELECT 1 AS probe"]);
  assert.deepEqual(new Set(calls.map(call => call.token)), new Set(["public-read-token", "private-read-token"]));
  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, /public-read-token|private-read-token|libsql:\/\/public|libsql:\/\/private/);
  assert.equal(report.execution.mutationAttempted, false);
});

test("Turso diagnostic fails closed when a read-only DB token is absent", async () => {
  const report = await probeTursoReadOnlyDestinations({
    env: {
      TURSO_PUBLIC_DATABASE_URL: "libsql://public.example",
      TURSO_PRIVATE_DATABASE_URL: "libsql://private.example",
    },
    clientFactory: () => { throw new Error("must not connect without both tokens"); },
  });
  assert.equal(report.public.reason, "READONLY_CREDENTIALS_UNAVAILABLE");
  assert.equal(report.private.reason, "READONLY_CREDENTIALS_UNAVAILABLE");
  assert.equal(report.destinationsSeparated, true);
});
