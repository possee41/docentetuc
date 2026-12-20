// D1 REST transport for an external Node runner. No Worker executes the SQL.
// The caller supplies an account-scoped D1 Read or D1 Write token. The database ID here
// selects the target; it is not an authorization boundary for that token.
/**
 * @param {{accountId: string, databaseId: string, token: string, fetcher?: typeof fetch,
 *   minRequestIntervalMs?: number, maxRequests?: number, maxBatchStatements?: number,
 *   checkBudget?: (metrics: {requests: number, rowsRead: number, rowsWritten: number}) => void}} options
 */
export function createD1Rest({ accountId, databaseId, token, fetcher = fetch, minRequestIntervalMs = 0, checkBudget,
  maxRequests = Infinity, maxBatchStatements = 1000 }) {
  if (!/^[a-f0-9]{32}$/i.test(accountId || "") ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(databaseId || "") ||
      typeof token !== "string" || token.length < 20 || !Number.isInteger(minRequestIntervalMs) ||
      minRequestIntervalMs < 0 || minRequestIntervalMs > 10_000) throw new Error("D1_CONFIGURATION_INVALID");
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  const metrics = { requests: 0, rowsRead: 0, rowsWritten: 0 };
  let meteredRequests=0;
  let nextRequestAt = 0;

  async function query(sql, params) {
    if (typeof sql !== "string" || !sql.trim() || !Array.isArray(params) ||
        params.some((value) => value !== null && typeof value !== "string" &&
          !(typeof value === "number" && Number.isFinite(value)))) throw new Error("D1_QUERY_INVALID");
    // The REST API documents string parameters only. JSON wrappers preserve
    // SQLite NULL and numeric types without interpolating untrusted values.
    if ((sql.match(/\?/g) || []).length !== params.length) throw new Error("D1_QUERY_INVALID");
    const body = { sql: sql.replaceAll("?", () => "json_extract(?,'$')"), params: params.map((value) => JSON.stringify(value)) };
    if (minRequestIntervalMs) {
      const at = Date.now(), wait = Math.max(0, nextRequestAt - at);
      nextRequestAt = Math.max(at, nextRequestAt) + minRequestIntervalMs;
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    if (metrics.requests >= maxRequests) throw Error("D1_REQUEST_LIMIT");
    const estimatedRead = /^\s*SELECT\b/i.test(sql) ? 1 : 0;
    checkBudget?.(metrics, { phase: "before", kind: "query", estimatedRead, estimatedWrite: 0 });
    metrics.requests++;
    let response;
    try {
      response = await fetcher(url, { method: "POST", headers: {
        Authorization: `Bearer ${token}`, "Content-Type": "application/json",
      }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    } catch { throw new Error("D1_NETWORK_ERROR"); }
    if (!response.ok) throw new Error(`D1_HTTP_${response.status}`);
    let envelope;
    try { envelope = await response.json(); } catch { throw new Error("D1_RESPONSE_INVALID"); }
    const result = envelope?.result;
    const meta = result?.[0]?.meta;
    if (envelope?.success !== true || !Array.isArray(result) || result.length !== 1 || result[0]?.success !== true ||
        (result[0].results !== undefined && !Array.isArray(result[0].results)) ||
        (/^\s*SELECT\b/i.test(sql) && !Array.isArray(result[0].results)) ||
        !Number.isSafeInteger(meta?.rows_read) || meta.rows_read < 0 ||
        !Number.isSafeInteger(meta?.rows_written) || meta.rows_written < 0) throw new Error("D1_QUERY_FAILED");
    metrics.rowsRead += meta.rows_read;
    metrics.rowsWritten += meta.rows_written;
    meteredRequests++;
    checkBudget?.(metrics, { phase: "after", kind: "query", estimatedRead: 0, estimatedWrite: 0 });
    return { ...result[0], results: result[0].results || [] };
  }

  const prepare = (sql) => {
    const statement = { sql, args: [], bind(...params) { statement.args = params; return statement; },
      all: () => query(sql, statement.args),
      first: async () => (await query(sql, statement.args)).results[0] || null,
      run: () => query(sql, statement.args),
    };
    return statement;
  };
  return { prepare,
    // D1 executes REST batches in one SQLite transaction. This makes a page
    // and its checkpoint atomic during reverse recovery; replay remains safe.
    batch: async (statements) => {
      if (!Array.isArray(statements) || statements.length < 1 || statements.length > Math.min(1000,maxBatchStatements)) throw new Error("D1_BATCH_INVALID");
      const batch = statements.map(statement => {
        const sql = statement?.sql;
        const params = statement?.args;
        if (typeof sql !== "string" || !sql.trim() || !Array.isArray(params) ||
            params.some(value => value !== null && typeof value !== "string" && !(typeof value === "number" && Number.isFinite(value))) ||
            (sql.match(/\?/g) || []).length !== params.length) throw new Error("D1_QUERY_INVALID");
        return { sql: sql.replaceAll("?", () => "json_extract(?,'$')"), params: params.map(value => JSON.stringify(value)) };
      });
      if (minRequestIntervalMs) {
        const at = Date.now(), wait = Math.max(0, nextRequestAt - at);
        nextRequestAt = Math.max(at, nextRequestAt) + minRequestIntervalMs;
        if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      }
      if (metrics.requests >= maxRequests) throw Error("D1_REQUEST_LIMIT");
      const estimatedWrite = statements.filter(statement => /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(statement.sql)).length;
      checkBudget?.(metrics, { phase: "before", kind: "batch", estimatedRead: 0, estimatedWrite });
      metrics.requests++;
      let response;
      try { response = await fetcher(url, { method: "POST", headers: {
        Authorization: `Bearer ${token}`, "Content-Type": "application/json",
      }, body: JSON.stringify({ batch }), signal: AbortSignal.timeout(20_000) }); }
      catch { throw new Error("D1_NETWORK_ERROR"); }
      if (!response.ok) throw new Error(`D1_HTTP_${response.status}`);
      let envelope;
      try { envelope = await response.json(); } catch { throw new Error("D1_RESPONSE_INVALID"); }
      const results = envelope?.result;
      if (envelope?.success !== true || !Array.isArray(results) || results.length !== statements.length ||
          results.some(item => item?.success !== true || !Number.isSafeInteger(item?.meta?.rows_read) || item.meta.rows_read < 0 ||
            !Number.isSafeInteger(item?.meta?.rows_written) || item.meta.rows_written < 0)) throw new Error("D1_QUERY_FAILED");
      for (const item of results) { metrics.rowsRead += item.meta.rows_read; metrics.rowsWritten += item.meta.rows_written; }
      meteredRequests++;
      checkBudget?.(metrics, { phase: "after", kind: "batch", estimatedRead: 0, estimatedWrite: 0 });
      return results.map(item => ({ ...item, results: item.results || [] }));
    },
    metrics: () => ({ ...metrics }),
    metricsAreComplete: () => meteredRequests===metrics.requests,
  };
}
