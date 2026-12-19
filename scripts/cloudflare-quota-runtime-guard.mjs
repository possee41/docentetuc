import { pathToFileURL } from "node:url";

const internalWorkerRequest = url => url.hostname.endsWith(".workers.dev") && url.pathname.startsWith("/api/internal/");
const directD1Query = url => url.hostname === "api.cloudflare.com" && /\/client\/v4\/accounts\/[a-f0-9]{32}\/d1\/database\/[a-f0-9-]{36}\/query$/i.test(url.pathname);
const d1Path = pathname => /\/api\/internal\/(?:public-source-import|sime-import|fdci-import|juntas-checkpoint|news-discovery)(?:\/|$)/.test(pathname);
const safeLimit = (value, name, max) => {
  if (!/^\d+$/.test(String(value ?? ""))) throw Error(`${name}_REQUIRED`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) throw Error(`${name}_INVALID`);
  return parsed;
};

function d1Metrics(url, requestBody, payload) {
  if (directD1Query(url)) {
    if (!Array.isArray(payload?.result)) throw Error("D1_GUARD_METRICS_MISSING");
    return payload.result.reduce((total, item) => {
      const read = item?.meta?.rows_read, written = item?.meta?.rows_written ?? item?.meta?.changes;
      if (!Number.isSafeInteger(read) || read < 0 || !Number.isSafeInteger(written) || written < 0)
        throw Error("D1_GUARD_METRICS_MISSING");
      total.rowsRead += read; total.rowsWritten += written;
      return total;
    }, { rowsRead: 0, rowsWritten: 0 });
  }
  const mode = requestBody?.mode;
  if (url.pathname.includes("/news-discovery")) {
    const candidates = requestBody?.articles;
    if (!Array.isArray(candidates) || candidates.length !== 1) throw Error("D1_GUARD_NEWS_BATCH_INVALID");
    // The News receiver accepts one candidate per call and has no D1 meta in
    // its acknowledgement. Reserve a conservative indexed-lookup allowance.
    return { rowsRead: 1_000, rowsWritten: 100 };
  }
  if (["start", "finish", "error"].includes(mode)) {
    const count = Array.isArray(requestBody?.health) ? requestBody.health.length : 1;
    return { rowsRead: 0, rowsWritten: count };
  }
  const read = payload?.rowsRead ?? payload?.result?.meta?.rows_read;
  const written = payload?.rowsWritten ?? payload?.result?.meta?.rows_written ?? payload?.result?.meta?.changes;
  if (url.pathname.includes("/juntas-checkpoint") && ["prior", "get"].includes(requestBody?.op) &&
      payload?.ok === true && Object.hasOwn(payload, "result"))
    return { rowsRead: payload.result === null ? 0 : 1, rowsWritten: 0 };
  if (!Number.isSafeInteger(read) || read < 0 || !Number.isSafeInteger(written) || written < 0)
    throw Error("D1_GUARD_METRICS_MISSING");
  return { rowsRead: read, rowsWritten: written };
}

export function assertBoundDirectD1Query(sql) {
  if (typeof sql !== "string" || sql.length > 100_000) throw Error("D1_GUARD_QUERY_INVALID");
  const normalized = sql.replace(/\s+/g, " ").trim();
  const table = normalized.match(/\b(?:FROM|INTO|UPDATE|JOIN)\s+["`\[]?([a-z_]+)/i)?.[1]?.toLowerCase();
  const keyPredicate = /\b(?:id|root_id|file_id|user_id|publication_id|news_item_id|normalized_url|source)\s*(?:=|>|>=|IN\s*\()/i.test(normalized);
  const boundedSmallTable = new Set(["juntas_import_checkpoint", "sync_state", "external_notice_cycle"]);
  if (/^SELECT\b/i.test(normalized)) {
    const hasLimit = /\bLIMIT\s+(?:\d{1,4}|json_extract\(\?\s*,\s*'\$'\))/i.test(normalized);
    if (!keyPredicate && !boundedSmallTable.has(table)) throw Error("D1_GUARD_QUERY_UNBOUNDED");
    if (/\bLIMIT\s+\d{5,}/i.test(normalized)) throw Error("D1_GUARD_QUERY_LIMIT_EXCEEDED");
    if (!hasLimit && !boundedSmallTable.has(table) &&
      !/\b(?:id|root_id|file_id|user_id|publication_id|news_item_id|normalized_url|source)\s*(?:=|IN\s*\()/i.test(normalized))
      throw Error("D1_GUARD_QUERY_UNBOUNDED");
    return;
  }
  if (/^(?:UPDATE|DELETE)\b/i.test(normalized) && !keyPredicate)
    throw Error("D1_GUARD_QUERY_UNBOUNDED");
  if (/^INSERT\b/i.test(normalized)) {
    const tuples = (normalized.match(/\)\s*,\s*\(/g) || []).length + 1;
    if (tuples > 100) throw Error("D1_GUARD_QUERY_LIMIT_EXCEEDED");
    return;
  }
  throw Error("D1_GUARD_QUERY_UNSUPPORTED");
}

export function createQuotaGuardedFetch(fetcher, env = process.env) {
  const maxRowsRead = safeLimit(env.D1_RUNTIME_MAX_ROWS_READ, "D1_RUNTIME_MAX_ROWS_READ", 500_000);
  const maxRowsWritten = safeLimit(env.D1_RUNTIME_MAX_ROWS_WRITTEN, "D1_RUNTIME_MAX_ROWS_WRITTEN", 50_000);
  const maxWorkerRequests = safeLimit(env.WORKER_RUNTIME_MAX_REQUESTS, "WORKER_RUNTIME_MAX_REQUESTS", 10_000);
  const maxRowsPerRequest = safeLimit(env.D1_RUNTIME_MAX_ROWS_PER_REQUEST || "5000", "D1_RUNTIME_MAX_ROWS_PER_REQUEST", 5000);
  const maxWritesPerRequest = safeLimit(env.D1_RUNTIME_MAX_WRITES_PER_REQUEST || "100", "D1_RUNTIME_MAX_WRITES_PER_REQUEST", 100);
  const counters = { workerRequests: 0, rowsRead: 0, rowsWritten: 0 };
  const guardedFetch = async (input, init = {}) => {
    let url;
    try { url = new URL(typeof input === "string" || input instanceof URL ? input : input.url); }
    catch { return fetcher(input, init); }
    const isWorker = internalWorkerRequest(url), isDirectD1 = directD1Query(url);
    if (!isWorker && !isDirectD1) return fetcher(input, init);
    if (isWorker && counters.workerRequests >= maxWorkerRequests) throw Error("WORKER_RUNTIME_BUDGET_EXCEEDED");
    const trackD1 = isDirectD1 || d1Path(url.pathname);
    if (trackD1 && (counters.rowsRead + maxRowsPerRequest > maxRowsRead ||
      counters.rowsWritten + maxWritesPerRequest > maxRowsWritten)) throw Error("D1_RUNTIME_BUDGET_EXHAUSTED");
    let directBody;
    if (isDirectD1) {
      try { directBody = JSON.parse(init.body || "{}"); } catch { throw Error("D1_GUARD_REQUEST_INVALID"); }
      assertBoundDirectD1Query(directBody.sql);
    }
    if (isWorker) counters.workerRequests++;
    const response = await fetcher(input, init);
    if (!trackD1 || !response.ok) return response;
    let payload;
    try { payload = await response.clone().json(); }
    catch { throw Error("D1_GUARD_ACK_INVALID"); }
    const requestBody = directBody || (() => { try { return JSON.parse(init.body || "{}"); } catch { throw Error("D1_GUARD_REQUEST_INVALID"); } })();
    const metrics = d1Metrics(url, requestBody, payload);
    if (metrics.rowsRead > maxRowsPerRequest || metrics.rowsWritten > maxWritesPerRequest)
      throw Error("D1_GUARD_SINGLE_REQUEST_LIMIT_EXCEEDED");
    if (counters.rowsRead + metrics.rowsRead > maxRowsRead || counters.rowsWritten + metrics.rowsWritten > maxRowsWritten)
      throw Error("D1_RUNTIME_BUDGET_EXCEEDED");
    counters.rowsRead += metrics.rowsRead;
    counters.rowsWritten += metrics.rowsWritten;
    return response;
  };
  return { fetch: guardedFetch, metrics: () => ({ ...counters }) };
}

if (process.env.D1_RUNTIME_GUARD_ENABLED === "true") {
  const guard = createQuotaGuardedFetch(globalThis.fetch.bind(globalThis));
  globalThis.fetch = guard.fetch;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  throw Error("QUOTA_GUARD_IS_A_NODE_PRELOAD");
