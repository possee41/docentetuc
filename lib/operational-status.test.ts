import assert from "node:assert/strict";
import test from "node:test";
import { buildNewsOperationalStatus } from "./admin-console.ts";
import {
  classifyOperationalCode, classifyOperationalCodes, classifyOperationalLastRun, fetchOperationalLedgers,
  ledgerFailureStatus, mergeOperationalTimestamps, parseOperationalLedger, resetOperationalLedgerCache,
  type OperationalLedgerRun, type OperationalLedgerSnapshot,
} from "./operational-status.ts";

const TOKEN = "ghp_TEST_TOKEN_0123456789ABCDEFGHIJ";
const NOW = new Date("2026-12-19T18:00:00.000Z");

function ledgerPayload(source: "sime" | "infd" | "cenet" | "news", data: Record<string, unknown> = {}) {
  return {
    sha256: "ledger-checksum-ignored",
    data: {
      format: 1,
      repository: "possee41/docentetuc",
      source,
      lastAttemptAt: "2026-12-19T14:56:10.697Z",
      lastSuccessAt: "2026-12-19T13:00:00.000Z",
      pending: 1,
      owner: "PRIVATE_OWNER",
      queue: { "sime:146663": { title: "PRIVATE_TITLE", url: "https://private.invalid/item", metadata: { email: "private@example.invalid" } } },
      ...data,
    },
  };
}

test("parseOperationalLedger extrae solo campos permitidos y no atribuye errores de mantenimiento vencidos", () => {
  const snapshot = parseOperationalLedger("sime", ledgerPayload("sime", {
    codeSha: "sha-ignored",
    lastRun: {
      owner: "50501680383-1", at: "2026-12-19T14:56:10.697Z", completed: false, code: "DAILY_SOURCE_INCOMPLETE",
      processed: 0, pending: 1, created: 0, updated: 0, unchanged: 0,
      rawError: "PRIVATE_RAW_ERROR",
    },
    simeMaintenance: {
      attemptedAt: "2026-12-18T15:41:49.726Z",
      boardErrors: [{ board: 1, code: "TIMEOUT" }],
      deferredErrors: [{ board: 2, code: "PRIVATE BAD CODE" }],
      boards: { 1: true, 2: true, 3: true, 4: true },
    },
    recoveryReview: { previousChecksum: "PRIVATE_CHECKSUM" },
  }));
  assert.ok(snapshot);
  assert.deepEqual(snapshot, {
    source: "sime",
    lastAttemptAt: "2026-12-19T14:56:10.697Z",
    lastSuccessAt: "2026-12-19T13:00:00.000Z",
    pending: 1,
    collectionComplete: null,
    lastRun: {
      at: "2026-12-19T14:56:10.697Z", completed: false, code: "DAILY_SOURCE_INCOMPLETE",
      processed: 0, pending: 1, errorCodes: [],
    },
    newsFeedErrorCodes: [],
  });
  const serialized = JSON.stringify(snapshot);
  for (const secret of [TOKEN, "PRIVATE_TITLE", "PRIVATE_OWNER", "private@example.invalid", "PRIVATE_RAW_ERROR", "PRIVATE_CHECKSUM", "https://private.invalid"]) {
    assert.equal(serialized.includes(secret), false, `No debe exponer ${secret}`);
  }

  const fresh = parseOperationalLedger("sime", ledgerPayload("sime", {
    lastRun: {
      at: "2026-12-19T14:56:10.697Z", completed: false, code: "DAILY_SYNC_INCOMPLETE",
      processed: 48, pending: 1,
    },
    simeMaintenance: {
      attemptedAt: "2026-12-19T14:56:10.697Z",
      boardErrors: [{ board: 1, code: "timeout" }],
      deferredErrors: ["DNS_ERROR"],
    },
  }));
  assert.deepEqual(fresh?.lastRun?.errorCodes, ["TIMEOUT", "DNS_ERROR"]);

  assert.equal(parseOperationalLedger("sime", { data: { format: 2, repository: "possee41/docentetuc", source: "sime" } }), null);
  assert.equal(parseOperationalLedger("sime", { data: { format: 1, repository: "other/repo", source: "sime" } }), null);
  assert.equal(parseOperationalLedger("sime", { data: { format: 1, repository: "possee41/docentetuc", source: "infd" } }), null);

  const news = parseOperationalLedger("news", ledgerPayload("news", {
    newsCollectionComplete: false,
    newsFeeds: {
      ministry: { status: "ERROR", errorType: "TIMEOUT", error: "PRIVATE_LEDGER_ERROR", etag: "PRIVATE_ETAG" },
      atep: { status: "OK", errorType: null },
      infod: { status: "ERROR", errorType: "PRIVATE_TOKEN" },
    },
  }));
  assert.equal(news?.collectionComplete, false);
  assert.deepEqual(news?.newsFeedErrorCodes, ["TIMEOUT", "FEED_ERROR"]);
  const serializedNews = JSON.stringify(news);
  for (const secret of ["PRIVATE_LEDGER_ERROR", "PRIVATE_ETAG", "PRIVATE_TOKEN", "PRIVATE_TITLE"]) {
    assert.equal(serializedNews.includes(secret), false, `No debe exponer ${secret}`);
  }
});

test("clasifica fallos externos, internos y recorridos parciales esperados con causa confirmada solo por datos controlados", () => {
  assert.deepEqual(
    { condition: classifyOperationalCode("TIMEOUT").condition, confirmed: classifyOperationalCode("TIMEOUT").confirmed },
    { condition: "external_error", confirmed: true },
  );
  assert.equal(classifyOperationalCode("HTTP_503").condition, "external_error");
  assert.equal(classifyOperationalCode("DAILY_STATE_INVALID").condition, "internal_error");
  assert.equal(classifyOperationalCode("DAILY_STATE_INVALID").confirmed, true);
  assert.equal(classifyOperationalCode("SIME_DAILY_LIMIT_REACHED").condition, "expected_partial");
  assert.equal(classifyOperationalCode("SIME_DAILY_LIMIT_REACHED").confirmed, true);
  assert.equal(classifyOperationalCode("DAILY_SYNC_INCOMPLETE").condition, "unknown");
  assert.equal(classifyOperationalCode("DAILY_SYNC_INCOMPLETE").confirmed, false);
  assert.equal(classifyOperationalCode("private message").code, null);
  assert.equal(classifyOperationalCodes(["TIMEOUT", "DNS_ERROR"]).condition, "external_error");
  assert.equal(classifyOperationalCodes(["SIME_DAILY_LIMIT_REACHED"]).condition, "expected_partial");
  assert.equal(classifyOperationalCodes(["DAILY_STATE_INVALID", "TIMEOUT"]).condition, "internal_error");

  const run = (overrides: Partial<OperationalLedgerRun>): OperationalLedgerRun => ({
    at: "2026-12-19T14:56:10.697Z", completed: false, code: null, processed: 0, pending: 0, errorCodes: [], ...overrides,
  });

  const sourceFailure = classifyOperationalLastRun("sime", run({ code: "DAILY_SOURCE_INCOMPLETE", processed: 0, pending: 1 }));
  assert.equal(sourceFailure?.condition, "external_error");
  assert.equal(sourceFailure?.confirmed, true);
  assert.equal(sourceFailure?.code, "DAILY_SOURCE_INCOMPLETE");
  assert.match(sourceFailure?.message || "", /no procesó publicaciones/);

  const expectedPartial = classifyOperationalLastRun("sime", run({ code: "DAILY_SYNC_INCOMPLETE", processed: 48, pending: 1 }));
  assert.equal(expectedPartial?.condition, "expected_partial");
  assert.equal(expectedPartial?.confirmed, true);
  assert.match(expectedPartial?.message || "", /48 procesadas y 1 pendientes/);

  const boardFailure = classifyOperationalLastRun("sime", run({ code: "DAILY_SYNC_INCOMPLETE", processed: 48, pending: 1, errorCodes: ["TIMEOUT"] }));
  assert.equal(boardFailure?.condition, "external_error");
  assert.equal(boardFailure?.code, "TIMEOUT");
  assert.match(boardFailure?.message || "", /DAILY_SYNC_INCOMPLETE/);

  const internalFailure = classifyOperationalLastRun("sime", run({ code: "DAILY_STATE_INVALID", processed: 1, pending: 0 }));
  assert.equal(internalFailure?.condition, "internal_error");
  assert.equal(internalFailure?.confirmed, true);

  const boundedIncomplete = classifyOperationalLastRun("sime", run({ completed: false, processed: 10, pending: 5 }));
  assert.equal(boundedIncomplete?.condition, "expected_partial");
  assert.equal(boundedIncomplete?.confirmed, true);

  assert.equal(classifyOperationalLastRun("sime", run({ completed: true, code: null })), null);
});

test("los timestamps reales eligen el registro más reciente y conservan la fuente", () => {
  const primary = { attempt: "2026-12-18T15:44:19.422Z", success: "2026-12-16T04:19:28.288Z", sourceName: "Estado público sync_state" };
  const ledger = parseOperationalLedger("sime", ledgerPayload("sime"));
  assert.ok(ledger);
  const merged = mergeOperationalTimestamps(primary, ledger);
  assert.equal(merged.lastAttemptAt, "2026-12-19T14:56:10.697Z");
  assert.equal(merged.lastAttemptSource, "Ledger operativo de la automatización (GitHub)");
  assert.equal(merged.lastSuccessAt, "2026-12-19T13:00:00.000Z");
  assert.equal(merged.lastSuccessSource, "Ledger operativo de la automatización (GitHub)");

  const olderLedger = { ...ledger, lastAttemptAt: "2026-12-17T00:00:00.000Z", lastSuccessAt: "2026-12-15T00:00:00.000Z" };
  const keepPrimary = mergeOperationalTimestamps(primary, olderLedger);
  assert.equal(keepPrimary.lastAttemptAt, primary.attempt);
  assert.equal(keepPrimary.lastAttemptSource, "Estado público sync_state");
  assert.equal(keepPrimary.lastSuccessAt, primary.success);
  assert.equal(keepPrimary.lastSuccessSource, "Estado público sync_state");

  const empty = mergeOperationalTimestamps({ attempt: null, success: null, sourceName: "Estado público sync_state" }, undefined);
  assert.deepEqual(empty, { lastAttemptAt: null, lastAttemptSource: "Sin registro", lastSuccessAt: null, lastSuccessSource: "Sin registro" });
});

test("fetchOperationalLedgers solo consulta ledgers fijos sin credenciales, cachea y no expone secretos", async () => {
  resetOperationalLedgerCache();
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes("daily-state-production-sime/")) return new Response(JSON.stringify(ledgerPayload("sime", {
      lastRun: { at: "2026-12-19T14:56:10.697Z", completed: false, code: "DAILY_SOURCE_INCOMPLETE", processed: 0, pending: 1 },
      simeMaintenance: { attemptedAt: "2026-12-18T15:41:49.726Z", boardErrors: [{ board: 1, code: "TIMEOUT" }] },
    })), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.includes("daily-state-production-news/")) return new Response(JSON.stringify(ledgerPayload("news", {
      newsCollectionComplete: true,
      newsFeeds: { ministry: { status: "ERROR", errorType: "TIMEOUT", error: "PRIVATE_RAW_ERROR" }, atep: { status: "OK" } },
    })), { status: 200, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify(ledgerPayload(url.includes("-infd/") ? "infd" : "cenet", { pending: 0 })), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const result = await fetchOperationalLedgers({ GITHUB_AUTOMATION_TOKEN: TOKEN }, NOW, fetcher);
    assert.equal(calls.length, 4);
    assert.deepEqual(Object.keys(result).sort(), ["cenet", "infd", "news", "sime"]);
    assert.equal(result.sime?.pending, 1);
    assert.equal(result.infd?.pending, 0);
    assert.deepEqual(result.sime?.lastRun?.errorCodes, []);
    assert.deepEqual(result.news?.newsFeedErrorCodes, ["TIMEOUT"]);
    for (const { url, init } of calls) {
      assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/possee41\/docentetuc\/daily-state-production-(sime|infd|cenet|news)\/\1\.json$/);
      assert.equal(url.includes(TOKEN), false);
      assert.equal(init?.method, "GET");
      assert.equal(init?.redirect, "manual");
      const headers = new Headers(init?.headers);
      assert.equal(headers.has("authorization"), false);
      assert.equal(JSON.stringify(init?.headers || {}).includes(TOKEN), false);
      assert.equal(String(init?.body || "").includes(TOKEN), false);
    }
    const serialized = JSON.stringify(result);
    for (const secret of [TOKEN, "PRIVATE_TITLE", "PRIVATE_OWNER", "PRIVATE_RAW_ERROR", "private@example.invalid"]) {
      assert.equal(serialized.includes(secret), false, `No debe exponer ${secret}`);
    }

    const cached = await fetchOperationalLedgers({ GITHUB_AUTOMATION_TOKEN: TOKEN }, new Date(NOW.getTime() + 10_000), fetcher);
    assert.equal(calls.length, 4, "los ledgers exitosos se reutilizan desde caché");
    assert.equal(cached.sime?.pending, 1);
  } finally {
    resetOperationalLedgerCache();
  }
});

test("fetchOperationalLedgers no consulta sin token válido ni en modo sintético y degrada ante fallos acotados", async () => {
  resetOperationalLedgerCache();
  const calls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("-sime/")) return new Response("{}", { status: 503 });
    if (url.includes("-infd/")) return new Response("{}", { status: 200, headers: { "Content-Length": "4000000" } });
    if (url.includes("-cenet/")) return new Response("not-json", { status: 200 });
    return new Response(JSON.stringify(ledgerPayload("news")), { status: 200 });
  }) as typeof fetch;
  try {
    assert.deepEqual(await fetchOperationalLedgers({}, NOW, fetcher), {});
    assert.deepEqual(await fetchOperationalLedgers({ GITHUB_AUTOMATION_TOKEN: "too-short" }, NOW, fetcher), {});
    assert.deepEqual(await fetchOperationalLedgers({ GITHUB_AUTOMATION_TOKEN: TOKEN, AUTOMATION_EXECUTION_MODE: "local_synthetic" }, NOW, fetcher), {});
    assert.equal(calls.length, 0);

    const degraded = await fetchOperationalLedgers({ GITHUB_AUTOMATION_TOKEN: TOKEN }, NOW, fetcher);
    assert.equal(calls.length, 4);
    assert.deepEqual(Object.keys(degraded), ["news"]);
    assert.equal(JSON.stringify(degraded).includes(TOKEN), false);
  } finally {
    resetOperationalLedgerCache();
  }
});

test("ledgerFailureStatus prioriza el último lastRun y no sobreinterpreta códigos del estado público", () => {
  const ledger = parseOperationalLedger("sime", ledgerPayload("sime", {
    lastRun: { at: "2026-12-19T14:56:10.697Z", completed: false, code: "DAILY_SOURCE_INCOMPLETE", processed: 0, pending: 1 },
  }));
  const fallback = {
    code: null, status: "PARTIAL", healthState: "degraded", healthSubtype: "stale", healthReason: "Sin éxito reciente.",
    lastAttemptAt: "2026-12-18T15:44:19.422Z", lastSuccessAt: "2026-12-16T04:19:28.288Z", pendingCount: 1,
  };
  const fromLedger = ledgerFailureStatus("sime", ledger || undefined, fallback);
  assert.equal(fromLedger.condition, "external_error");
  assert.equal(fromLedger.conditionDetail.includes("DAILY_SOURCE_INCOMPLETE"), true);
  assert.equal(fromLedger.lastFailure?.confirmed, true);
  assert.equal(fromLedger.lastFailure?.code, "DAILY_SOURCE_INCOMPLETE");
  assert.equal(fromLedger.lastFailure?.source, "Ledger operativo de la automatización (GitHub)");
  assert.equal(fromLedger.lastFailure?.at, "2026-12-19T14:56:10.697Z");

  const publicFallback = ledgerFailureStatus("cenet", undefined, {
    ...fallback, code: "NETWORK_ERROR", status: "NETWORK_ERROR", healthSubtype: "external",
  });
  assert.equal(publicFallback.condition, "external_error");
  assert.equal(publicFallback.lastFailure?.confirmed, false);
  assert.equal(publicFallback.lastFailure?.source, "Estado público sync_state");
  assert.match(publicFallback.conditionDetail, /requiere confirmación del ledger/);

  const partialFallback = ledgerFailureStatus("infd", undefined, { ...fallback, pendingCount: null });
  assert.equal(partialFallback.condition, "expected_partial");
  assert.equal(partialFallback.lastFailure, null);

  const newerAttempt: OperationalLedgerSnapshot = {
    source: "infd", lastAttemptAt: "2026-12-19T16:00:00.000Z", lastSuccessAt: "2026-12-19T15:00:00.000Z",
    pending: 0, collectionComplete: null, lastRun: null, newsFeedErrorCodes: [],
  };
  const attemptAfterSuccess = ledgerFailureStatus("infd", newerAttempt, {
    ...fallback, status: "OK", healthState: "operational", healthSubtype: "ok", healthReason: "Última ejecución exitosa reciente.",
  });
  assert.equal(attemptAfterSuccess.condition, "unknown");
  assert.equal(attemptAfterSuccess.lastFailure?.confirmed, false);
  assert.equal(attemptAfterSuccess.lastFailure?.source, "Ledger operativo de la automatización (GitHub)");
});

test("estado operativo de Noticias informa intento real, pendientes del ledger y causa externa sin filtrar datos privados", () => {
  const newsSync = {
    lastAttemptAt: "2026-12-18T10:00:00.000Z",
    lastSuccessfulAt: "2026-12-18T09:00:00.000Z",
    status: "partial",
    pendingCandidates: 3,
    sourcesJson: JSON.stringify([
      { key: "ministry", name: "PRIVATE_NAME", title: "PRIVATE_NEWS_TITLE", status: "ERROR", errorType: "TIMEOUT", error: "PRIVATE_RAW_ERROR" },
      { key: "atep", status: "OK", errorType: null },
      { key: "ctera", status: "ERROR", errorType: "private message" },
    ]),
  };
  const ledger = parseOperationalLedger("news", ledgerPayload("news", {
    lastAttemptAt: "2026-12-19T16:00:00.000Z",
    lastSuccessAt: "2026-12-19T15:00:00.000Z",
    pending: 1,
    newsFeeds: {
      ministry: { status: "ERROR", errorType: "TIMEOUT", error: "PRIVATE_LEDGER_ERROR" },
      atep: { status: "OK", errorType: null },
    },
  }));
  assert.ok(ledger);
  const status = buildNewsOperationalStatus(newsSync, ledger, NOW);
  assert.equal(status.lastAttemptAt, "2026-12-19T16:00:00.000Z");
  assert.equal(status.lastAttemptSource, "Ledger operativo de la automatización (GitHub)");
  assert.equal(status.lastSuccessAt, "2026-12-19T15:00:00.000Z");
  assert.equal(status.lastSuccessSource, "Ledger operativo de la automatización (GitHub)");
  assert.equal(status.pendingCount, 1);
  assert.equal(status.pendingSource, "Ledger operativo de la automatización (GitHub)");
  assert.equal(status.condition, "external_error");
  assert.equal(status.lastFailure?.confirmed, true);
  assert.deepEqual(status.lastFailure?.codes, ["TIMEOUT", "FEED_ERROR"]);
  assert.match(status.conditionDetail, /2 de 3 fuentes con error/);
  assert.equal(status.lastFailure?.source, "Estado de Noticias y fuentes operativas");
  const serialized = JSON.stringify(status);
  for (const secret of ["PRIVATE_NAME", "PRIVATE_NEWS_TITLE", "PRIVATE_RAW_ERROR", "PRIVATE_LEDGER_ERROR", "private message"]) {
    assert.equal(serialized.includes(secret), false, `No debe exponer ${secret}`);
  }

  const withoutLedger = buildNewsOperationalStatus(newsSync, undefined, new Date("2026-12-18T12:00:00.000Z"));
  assert.equal(withoutLedger.pendingCount, 3);
  assert.equal(withoutLedger.pendingSource, "Estado de Noticias (base privada)");
  assert.equal(withoutLedger.lastAttemptSource, "Estado de Noticias (base privada)");
  assert.equal(withoutLedger.condition, "external_error");
  assert.equal(withoutLedger.lastFailure?.confirmed, true);

  const ledgerOnlyFailure = buildNewsOperationalStatus({
    lastAttemptAt: "2026-12-19T16:00:00.000Z", lastSuccessfulAt: "2026-12-19T15:00:00.000Z", status: "success", pendingCandidates: 0, sourcesJson: "[]",
  }, {
    source: "news", lastAttemptAt: "2026-12-19T17:00:00.000Z", lastSuccessAt: "2026-12-19T15:00:00.000Z",
    pending: 2, collectionComplete: false, lastRun: null, newsFeedErrorCodes: [],
  }, NOW);
  assert.equal(ledgerOnlyFailure.condition, "unknown");
  assert.equal(ledgerOnlyFailure.lastFailure?.confirmed, false);
  assert.equal(ledgerOnlyFailure.lastAttemptSource, "Ledger operativo de la automatización (GitHub)");
  assert.equal(ledgerOnlyFailure.pendingCount, 2);
});
