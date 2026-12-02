import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";

const databaseUrl = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_READ_AUTH_TOKEN;
if (!databaseUrl || !authToken) throw new Error("TURSO_TEST_CREDENTIALS_REQUIRED");

const transfer = { requests: 0, requestBytes: 0, responseBytes: 0 };
const originalFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  transfer.requests++;
  let requestInput = input, requestInit = init;
  const body = init?.body;
  if (body instanceof ReadableStream) {
    const [outgoing, measuring] = body.tee();
    requestInit = { ...init, body: outgoing };
    transfer.requestBytes += (await new Response(measuring).arrayBuffer()).byteLength;
  } else if (typeof body === "string") transfer.requestBytes += Buffer.byteLength(body);
  else if (body instanceof ArrayBuffer) transfer.requestBytes += body.byteLength;
  else if (ArrayBuffer.isView(body)) transfer.requestBytes += body.byteLength;
  else if (body instanceof Blob) transfer.requestBytes += body.size;
  else if (input instanceof Request && !body) {
    transfer.requestBytes += (await input.clone().arrayBuffer()).byteLength;
  }
  const response = await originalFetch(requestInput, requestInit);
  transfer.responseBytes += (await response.clone().arrayBuffer()).byteLength;
  return response;
};

const { createClient } = await import("@libsql/client/web");
const { readTursoPublicCatalog, TURSO_PUBLIC_APP_QUERY } = await import("../lib/turso-public-catalog.ts");
const fixture = JSON.parse(await readFile(new URL("../fixtures/turso-public-catalog.synthetic.json", import.meta.url), "utf8"));
const client = createClient({ url: databaseUrl, authToken });
const samples = [];
let transaction;
let report;
try {
  const started = performance.now();
  const catalog = await readTursoPublicCatalog({ TURSO_DATABASE_URL: databaseUrl, TURSO_READ_AUTH_TOKEN: authToken });
  const catalogMs = performance.now() - started;
  assert.equal(catalog.publications.length, fixture.publications.length, "PUBLICATION_COUNT_MISMATCH");
  assert.equal(catalog.sync.length, fixture.sync.length, "SYNC_STATE_COUNT_MISMATCH");

  const actualPublication = JSON.parse(catalog.publications[0]);
  assert.deepEqual(actualPublication, fixture.publications[0], "PUBLICATION_FIXTURE_MISMATCH");
  assert.deepEqual(catalog.sync[0], fixture.sync[0], "SYNC_FIXTURE_MISMATCH");

  const appBytes = Buffer.byteLength(JSON.stringify(catalog));
  for (let index = 0; index < 5; index++) {
    const t0 = performance.now();
    const result = await client.execute(TURSO_PUBLIC_APP_QUERY);
    samples.push({ elapsedMs: Number((performance.now() - t0).toFixed(3)), resultRows: result.rows.length,
      rowsAffected: result.rowsAffected });
    assert.equal(result.rows.length, fixture.publications.length + fixture.sync.length);
  }

  let writeProbeRejected = false;
  try {
    transaction = await client.transaction("write");
    await transaction.execute({ sql: "UPDATE publications SET title=title WHERE id=?", args: [fixture.publications[0].id] });
    await transaction.rollback();
    transaction = undefined;
  } catch {
    if (transaction) await transaction.rollback().catch(() => {});
    transaction = undefined;
    writeProbeRejected = true;
  }
  assert.equal(writeProbeRejected, true, "READ_TOKEN_ALLOWED_WRITE_TRANSACTION");
  const readableAfterProbe = await client.execute("SELECT COUNT(*) AS n FROM publications");
  assert.equal(Number(readableAfterProbe.rows[0].n), fixture.publications.length, "READ_SERVICE_DID_NOT_RECOVER_AFTER_WRITE_PROBE");

  let outageRejected = false;
  try {
    await readTursoPublicCatalog({ TURSO_DATABASE_URL: "https://127.0.0.1:1", TURSO_READ_AUTH_TOKEN: authToken });
  } catch {
    outageRejected = true;
  }
  assert.equal(outageRejected, true, "INVALID_ENDPOINT_DID_NOT_FAIL_CLOSED");

  const storage = await client.execute("PRAGMA page_count");
  const pageSize = await client.execute("PRAGMA page_size");
  const pageCount = Number(storage.rows[0]?.page_count ?? 0);
  const pageSizeBytes = Number(pageSize.rows[0]?.page_size ?? 0);
  const sorted = [...samples.map((sample) => sample.elapsedMs)].sort((a, b) => a - b);
  const digest = createHash("sha256").update(JSON.stringify(catalog)).digest("hex");
  report = {
    generatedAt: new Date().toISOString(),
    database: "docentetuc-public-test",
    fixture: { publications: catalog.publications.length, syncRows: catalog.sync.length, sha256: digest },
    performance: { catalogReadMs: Number(catalogMs.toFixed(3)), repeatedQuerySamples: samples,
      medianQueryMs: sorted[Math.floor(sorted.length / 2)], pageCount, pageSizeBytes,
      approximateDatabaseBytes: pageCount * pageSizeBytes },
    resultConsumption: { rowsReturnedPerCatalogRead: catalog.publications.length + catalog.sync.length,
      rowsAffectedByReadQueries: 0, appPayloadBytes: appBytes,
      httpRequestsObserved: transfer.requests, httpRequestBytesObserved: transfer.requestBytes,
      httpResponseBytesObserved: transfer.responseBytes,
      billingRowsReadAndWritten: "Not exposed by @libsql/client ResultSet; query account usage dashboard after this run" },
    permissions: { readQueriesSucceeded: true, readTokenWriteTransactionRejected: writeProbeRejected,
      readSucceededAfterRejectedWrite: true },
    failureHandling: { invalidEndpointFailsClosed: outageRejected, automaticD1Fallback: false },
  };
  await writeFile(new URL("../turso-test-report.json", import.meta.url), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify(report));
} finally {
  if (transaction) await transaction.rollback().catch(() => {});
  client.close();
}
