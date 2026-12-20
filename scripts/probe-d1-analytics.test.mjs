import assert from "node:assert/strict";
import test from "node:test";
import { D1_ANALYTICS_PROBE_SQL, probeD1Analytics } from "./probe-d1-analytics.mjs";

const accountId = "6bbc3dae7e111660f0c835677ceffb69";
const databaseId = "baaf5886-0123-4948-96da-aa7106424549";
const token = "synthetic-cloudflare-token-long-enough";

test("el probe de Analytics emite únicamente la SELECT fija y conserva métricas reales", async () => {
  const requests = [];
  const report = await probeD1Analytics({ accountId, databaseId, token, now: () => "2026-12-08T12:00:00.000Z",
    fetcher: async (input, init) => {
      requests.push({ url: new URL(input), init });
      return Response.json({ success: true, result: [{ success: true,
        meta: { rows_read: 0, rows_written: 0 }, results: [{ analytics_probe: 1 }] }] });
    },
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url.href,
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`);
  assert.equal(requests[0].init.method, "POST");
  assert.equal(JSON.parse(requests[0].init.body).sql, D1_ANALYTICS_PROBE_SQL);
  assert.deepEqual(JSON.parse(requests[0].init.body).params, []);
  assert.equal(report.targetDatabaseId, databaseId);
  assert.deepEqual(report.metering, { requests: 1, rowsRead: 0, rowsWritten: 0, rowsReadReserved: 1 });
  assert.equal(report.execution.sqlStatements, 1);
  assert.equal(report.execution.mutationAttempted, false);
  assert.equal(JSON.stringify(report).includes(token), false);
});

test("el probe conserva métricas reales aunque excedan la reserva o sean anómalas", async () => {
  const overRead = await probeD1Analytics({ accountId, databaseId, token,
    fetcher: async () => Response.json({ success: true, result: [{ success: true,
      meta: { rows_read: 2, rows_written: 0 }, results: [{ analytics_probe: 1 }] }] }),
  });
  assert.equal(overRead.status, "read-reservation-exceeded");
  assert.equal(overRead.metering.rowsRead, 2);

  const unexpectedWrite = await probeD1Analytics({ accountId, databaseId, token,
    fetcher: async () => Response.json({ success: true, result: [{ success: true,
      meta: { rows_read: 0, rows_written: 1 }, results: [{ analytics_probe: 1 }] }] }),
  });
  assert.equal(unexpectedWrite.status, "unexpected-write-metric");
  assert.equal(unexpectedWrite.metering.rowsWritten, 1);
});

test("el probe rechaza cualquier cuenta o base distinta del destino D1 autorizado", async () => {
  await assert.rejects(probeD1Analytics({ accountId: "b".repeat(32), databaseId, token,
    fetcher: async () => { throw Error("must not send request"); },
  }), /D1_ANALYTICS_PROBE_TARGET_MISMATCH/);
  await assert.rejects(probeD1Analytics({ accountId, databaseId: "baaf5886-0123-4948-96da-aa7106424548", token,
    fetcher: async () => { throw Error("must not send request"); },
  }), /D1_ANALYTICS_PROBE_TARGET_MISMATCH/);
});
