import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const FDCI_QUOTA_TARGET = Object.freeze({
  accountId: '6bbc3dae7e111660f0c835677ceffb69',
  worker: 'docentetuc-web-juntas-canary-1-2',
  d1Id: '0979f2c2-0e96-4b5c-811b-adcccc2dbd6d',
  doNamespaceId: 'fd5a575222df418ca357f59e87ab3183',
});
export const FDCI_QUOTA_LIMITS = Object.freeze({
  workers: { requestsPerUtcDay: 100_000, cpuMsPerInvocation: 10 },
  d1: { rowsReadPerUtcDay: 5_000_000, rowsWrittenPerUtcDay: 100_000, storageBytesTotal: 5_000_000_000 },
  durableObjects: { requestsPerUtcDay: 100_000, durationGbSecondsPerUtcDay: 13_000,
    sqliteRowsReadPerUtcDay: 5_000_000, sqliteRowsWrittenPerUtcDay: 100_000, storageBytesTotal: 5_000_000_000 },
  observability: { legacyEventsPerUtcDay: 200_000, startsAt: '2026-12-01T00:00:00.000Z',
    ingestionBytesPerUtcDay: 500_000_000, retentionDays: 7 },
});
export const FDCI_CANARY_BUDGET = Object.freeze({
  estimatedTotal: { d1ApiCalls: 127, d1RowsRead: 8_888, d1RowsWritten: 2_892,
    d1DdlEffects: '16 migration/restore DDL statements; reconcile actual effects from D1 metadata',
    workerRequests: 26, doRequests: 25, graphqlAnalyticsQueries: 12, publicMeasurementGets: 2,
    d1PreflightReadQueries: 6, d1PreflightRowsReadAssumption: 496 },
  restorationReserve: { d1ApiCallsMinimum: 66, d1RowsRead: 5_000, d1RowsWritten: 1_218,
    d1DdlOperations: 8, workerRequests: 5, doRequests: 5,
    note: 'One full restore pass plus one state-reconciled resume; 2,500 D1 reads reserved per pass.' },
  workBeforeRestoration: { d1ApiCallsEstimated: 61, workerRequestsMaximum: 21, doRequestsMaximum: 20,
    d1RowsReadEstimated: 3_888, d1RowsWrittenEstimated: 1_674, publicMeasurementGetsExactly: 2 },
  safetyReserveFraction: 0.20,
});

export function observabilityQuotaPolicy(now = new Date()) {
  const instant = now instanceof Date ? now : new Date(now);
  assert.ok(Number.isFinite(instant.getTime()), 'A valid UTC date is required for Observability quota selection');
  const startsAt = new Date(FDCI_QUOTA_LIMITS.observability.startsAt);
  const usesEvents = instant < startsAt;
  const unit = usesEvents ? 'events' : 'bytes';
  const limit = usesEvents ? FDCI_QUOTA_LIMITS.observability.legacyEventsPerUtcDay
    : FDCI_QUOTA_LIMITS.observability.ingestionBytesPerUtcDay;
  const field = usesEvents ? 'observabilityEventsRemaining' : 'observabilityBytesRemaining';
  const metric = usesEvents ? 'observabilityEvents' : 'observabilityIngestionBytes';
  const safetyReserve = Math.ceil(limit * FDCI_CANARY_BUDGET.safetyReserveFraction);
  const planned = usesEvents ? FDCI_CANARY_BUDGET.estimatedTotal.workerRequests : 0;
  return Object.freeze({ unit, field, metric, limit, planned, safetyReserve,
    minimumRemaining: planned + safetyReserve, startsAt: startsAt.toISOString() });
}

const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';
const EVIDENCE_DEFAULT = resolve('.wrangler/fdci-quota-evidence');
const GRAPHQL_LIMIT = 10_000;
const DATASETS = Object.freeze({
  workers: `query { viewer { accounts(filter:{accountTag:"${FDCI_QUOTA_TARGET.accountId}"}) {
    workersInvocationsAdaptive(limit:${GRAPHQL_LIMIT},filter:{datetime_geq:"{{start}}",datetime_leq:"{{end}}"}) {
      sum { requests errors subrequests } quantiles { cpuTimeP50 cpuTimeP99 }
      dimensions { datetime scriptName status }
    }
  } } }`,
  d1: `query { viewer { accounts(filter:{accountTag:"${FDCI_QUOTA_TARGET.accountId}"}) {
    d1AnalyticsAdaptiveGroups(limit:${GRAPHQL_LIMIT},filter:{date_geq:"{{date}}",date_leq:"{{date}}"}) {
      sum { rowsRead rowsWritten readQueries writeQueries } dimensions { date databaseId }
    }
  } } }`,
  d1Storage: `query { viewer { accounts(filter:{accountTag:"${FDCI_QUOTA_TARGET.accountId}"}) {
    d1StorageAdaptiveGroups(limit:${GRAPHQL_LIMIT},filter:{date_geq:"{{date}}",date_leq:"{{date}}"}) {
      max { databaseSizeBytes } dimensions { date databaseId }
    }
  } } }`,
  doRequests: `query { viewer { accounts(filter:{accountTag:"${FDCI_QUOTA_TARGET.accountId}"}) {
    durableObjectsInvocationsAdaptiveGroups(limit:${GRAPHQL_LIMIT},filter:{date_geq:"{{date}}",date_leq:"{{date}}"}) {
      sum { requests }
    }
  } } }`,
  doPeriodic: `query { viewer { accounts(filter:{accountTag:"${FDCI_QUOTA_TARGET.accountId}"}) {
    durableObjectsPeriodicGroups(limit:${GRAPHQL_LIMIT},filter:{date_geq:"{{date}}",date_leq:"{{date}}"}) {
      sum { cpuTime }
    }
  } } }`,
  doStorage: `query { viewer { accounts(filter:{accountTag:"${FDCI_QUOTA_TARGET.accountId}"}) {
    durableObjectsStorageGroups(limit:${GRAPHQL_LIMIT},filter:{date_geq:"{{date}}",date_leq:"{{date}}"}) {
      max { storedBytes }
    }
  } } }`,
});

const dateAtUtcStart = now => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
const dateOnly = iso => iso.slice(0, 10);
const roundUp = value => Math.ceil(value);
function redact(value, secret) {
  if (typeof value === 'string') return secret ? value.replaceAll(secret, '[REDACTED]') : value;
  if (Array.isArray(value)) return value.map(item => redact(item, secret));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, redact(child, secret)]));
  return value;
}

function resourceStatus({ used, limit, planned, restoreReserve, restoreReserveMinimum = null, safetyReserveFraction }) {
  if (![used, limit, planned].every(Number.isFinite))
    return { observed: used ?? null, limit: limit ?? null, planned: planned ?? null,
      restorationReserve: restoreReserve ?? null, margin: null, status: 'INDETERMINADO' };
  const safetyReserve = roundUp(limit * safetyReserveFraction);
  if (!Number.isFinite(restoreReserve)) {
    const marginLowerBound = Number.isFinite(restoreReserveMinimum)
      ? limit - used - planned - restoreReserveMinimum - safetyReserve : null;
    return { observed: used, limit, planned, restorationReserve: null, restorationReserveMinimum: restoreReserveMinimum,
      safetyReserve, margin: null, marginLowerBound,
      status: Number.isFinite(marginLowerBound) && marginLowerBound < 0 ? 'NO_APTO' : 'INDETERMINADO' };
  }
  const margin = limit - used - planned - restoreReserve - safetyReserve;
  return { observed: used, limit, planned, restorationReserve: restoreReserve, safetyReserve,
    remainingBeforePlan: limit - used, margin, status: margin >= 0 ? 'APTO' : 'NO_APTO' };
}

export function evaluateFdciQuota({ observed, freshness = 'unknown', now = new Date() }) {
  const plan = FDCI_CANARY_BUDGET;
  const observabilityPolicy = observabilityQuotaPolicy(now);
  const unavailable = reason => ({ observed: null, limit: null, planned: null, restorationReserve: null,
    margin: null, status: 'INDETERMINADO', reason });
  const metrics = {
    workersRequests: resourceStatus({ used: observed?.workersRequests, limit: FDCI_QUOTA_LIMITS.workers.requestsPerUtcDay,
    planned: plan.workBeforeRestoration.workerRequestsMaximum, restoreReserve: plan.restorationReserve.workerRequests,
      safetyReserveFraction: plan.safetyReserveFraction }),
    d1RowsRead: resourceStatus({ used: observed?.d1RowsRead, limit: FDCI_QUOTA_LIMITS.d1.rowsReadPerUtcDay,
      planned: plan.workBeforeRestoration.d1RowsReadEstimated, restoreReserve: observed?.restorationD1RowsRead,
      restoreReserveMinimum: plan.restorationReserve.d1RowsRead,
      safetyReserveFraction: plan.safetyReserveFraction }),
    d1RowsWritten: resourceStatus({ used: observed?.d1RowsWritten, limit: FDCI_QUOTA_LIMITS.d1.rowsWrittenPerUtcDay,
      planned: plan.workBeforeRestoration.d1RowsWrittenEstimated, restoreReserve: observed?.restorationD1RowsWritten,
      restoreReserveMinimum: plan.restorationReserve.d1RowsWritten,
      safetyReserveFraction: plan.safetyReserveFraction }),
    doRequests: resourceStatus({ used: observed?.doRequests, limit: FDCI_QUOTA_LIMITS.durableObjects.requestsPerUtcDay,
      planned: plan.workBeforeRestoration.doRequestsMaximum, restoreReserve: plan.restorationReserve.doRequests,
      safetyReserveFraction: plan.safetyReserveFraction }),
    doDurationGbSeconds: resourceStatus({ used: observed?.doDurationGbSeconds,
      limit: FDCI_QUOTA_LIMITS.durableObjects.durationGbSecondsPerUtcDay,
      planned: observed?.plannedDoDurationGbSeconds, restoreReserve: observed?.restorationDoDurationGbSeconds,
      safetyReserveFraction: plan.safetyReserveFraction }),
    d1StorageBytes: resourceStatus({ used: observed?.d1StorageBytes, limit: FDCI_QUOTA_LIMITS.d1.storageBytesTotal,
      planned: observed?.plannedD1StorageBytes, restoreReserve: observed?.restorationD1StorageBytes,
      safetyReserveFraction: plan.safetyReserveFraction }),
    doStorageBytes: resourceStatus({ used: observed?.doStorageBytes,
      limit: FDCI_QUOTA_LIMITS.durableObjects.storageBytesTotal, planned: observed?.plannedDoStorageBytes,
      restoreReserve: observed?.restorationDoStorageBytes, safetyReserveFraction: plan.safetyReserveFraction }),
    doSqliteRowsRead: resourceStatus({ used: observed?.doSqliteRowsRead,
      limit: FDCI_QUOTA_LIMITS.durableObjects.sqliteRowsReadPerUtcDay,
      planned: observed?.plannedDoSqliteRowsRead, restoreReserve: observed?.restorationDoSqliteRowsRead,
      safetyReserveFraction: plan.safetyReserveFraction }),
    doSqliteRowsWritten: resourceStatus({ used: observed?.doSqliteRowsWritten,
      limit: FDCI_QUOTA_LIMITS.durableObjects.sqliteRowsWrittenPerUtcDay,
      planned: observed?.plannedDoSqliteRowsWritten, restoreReserve: observed?.restorationDoSqliteRowsWritten,
      safetyReserveFraction: plan.safetyReserveFraction }),
    observabilityIngestionBytes: unavailable('Check Billable Usage; not exposed by these GraphQL datasets.'),
    observabilityStoredBytes: unavailable('Free includes seven-day retention; current ingestion/storage must be checked in Billable Usage.'),
    workerCpuAggregate: unavailable('No documented aggregate field in the queried Workers invocation dataset.'),
  };
  if (observabilityPolicy.unit === 'events') {
    delete metrics.observabilityIngestionBytes;
    metrics.observabilityEvents = unavailable('Workers Free daily log event usage must be checked in the Cloudflare dashboard.');
  }
  const missing = Object.entries(metrics).filter(([, value]) => value.status === 'INDETERMINADO').map(([key]) => key);
  const failures = Object.entries(metrics).filter(([, value]) => value.status === 'NO_APTO').map(([key]) => key);
  const requiredManual = ['Workers & Pages → docentetuc-web-juntas-canary-1-2 → Observability → Invocation Logs: CPU nativa por invocación en ms',
    'Durable Objects → Metrics: namespace SQLite rows read/written, target namespace storage and GB-s'];
  requiredManual.push(observabilityPolicy.unit === 'events'
    ? `Hasta ${observabilityPolicy.startsAt}: confirmar eventos Workers Free restantes de ${observabilityPolicy.limit} diarios en Workers Logs/Usage`
    : `Desde ${observabilityPolicy.startsAt}: confirmar bytes restantes de ${observabilityPolicy.limit} diarios en Observability → Billable Usage`);
  const status = failures.length ? 'NO_APTO' : (missing.length || freshness !== 'verified' ? 'INDETERMINADO' : 'APTO');
  return { status, timestamp: now.toISOString(), periodStartUtc: dateAtUtcStart(now), periodEndUtc: now.toISOString(),
    metrics, missing, freshness, observabilityPolicy,
    observability: { status: 'manual-required', ...observabilityPolicy,
      source: observabilityPolicy.unit === 'events' ? 'Cloudflare Dashboard → Workers → Logs/Usage'
        : 'Cloudflare Dashboard → Observability → Billable Usage',
      retentionDays: FDCI_QUOTA_LIMITS.observability.retentionDays, observed: null },
    sampling: 'Adaptive GraphQL datasets can be sampled; no sample interval was proven by this query.',
    workerInvocationCpuLimitMs: FDCI_QUOTA_LIMITS.workers.cpuMsPerInvocation,
    workerCpuAggregate: observed?.workerCpuAggregate ?? null,
    workerCpuP50MaxBucketRaw: observed?.workerCpuP50MaxBucketRaw ?? null,
    workerCpuP99MaxBucketRaw: observed?.workerCpuP99MaxBucketRaw ?? null,
    workerCpuPercentileUnit: null, workerCpuInvocationLimitComparison: 'INDETERMINADO',
    budget: plan, failures, requiredManual };
}

export function createFdciCanaryQuotaInspector({ token, fetchImpl = globalThis.fetch,
  evidenceDir = EVIDENCE_DEFAULT, clock = () => new Date() }) {
  assert.equal(typeof token, 'string');
  assert.ok(token.length > 0 && !/[\r\n]/.test(token), 'A Cloudflare API token is required');
  assert.equal(typeof fetchImpl, 'function');
  let sequence = 0;

  async function graphql(label, query) {
    const requestBody = JSON.stringify({ query });
    let response;
    try { response = await fetchImpl(GRAPHQL_URL, { method: 'POST', redirect: 'manual',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' }, body: requestBody }); }
    catch { throw new Error(`Cloudflare GraphQL ${label} transport failed; stopping without retry.`); }
    if (!response || !Number.isInteger(response.status)) throw new Error(`Cloudflare GraphQL ${label} returned no HTTP response.`);
    let rawBody;
    try { rawBody = await response.text(); } catch { throw new Error(`Cloudflare GraphQL ${label} response could not be read.`); }
    let original;
    try { original = JSON.parse(rawBody); } catch { /* Preserve the invalid body before failing closed. */ }
    const record = { timestamp: clock().toISOString(), phase: label, endpoint: GRAPHQL_URL, method: 'POST',
      request: { query }, http: { status: response.status, statusText: response.statusText },
      response: redact(original ?? null, token), rawBody: token ? rawBody.replaceAll(token, '[REDACTED]') : rawBody };
    try { await mkdir(evidenceDir, { recursive: true }); await writeFile(join(evidenceDir,
      `graphql-${String(++sequence).padStart(2, '0')}-${randomUUID()}.json`), JSON.stringify(record),
      { encoding: 'utf8', flag: 'wx', mode: 0o600 }); }
    catch { throw new Error('Cloudflare GraphQL evidence could not be saved; stopping inspection.'); }
    if (response.status !== 200 || response.redirected || (response.url && response.url !== GRAPHQL_URL))
      throw new Error(`Cloudflare GraphQL ${label} returned HTTP ${response.status} or redirected.`);
    if (!original || (original.errors !== undefined && original.errors !== null &&
        (!Array.isArray(original.errors) || original.errors.length > 0)) || !original.data)
      throw new Error(`Cloudflare GraphQL ${label} returned errors or incomplete data.`);
    const accounts = original.data.viewer?.accounts;
    if (!Array.isArray(accounts) || accounts.length !== 1 || !accounts[0] || typeof accounts[0] !== 'object')
      throw new Error(`Cloudflare GraphQL ${label} returned an incomplete account result.`);
    return accounts[0];
  }

  return Object.freeze({
    async inspect() {
      const now = clock();
      const observabilityPolicy = observabilityQuotaPolicy(now);
      const start = dateAtUtcStart(now), end = now.toISOString(), date = dateOnly(start);
      const queryFor = (key) => DATASETS[key].replaceAll('{{start}}', start).replaceAll('{{end}}', end).replaceAll('{{date}}', date);
      const worker = await graphql('workers', queryFor('workers'));
      const d1 = await graphql('d1', queryFor('d1'));
      const d1Storage = await graphql('d1-storage', queryFor('d1Storage'));
      const doRequests = await graphql('durable-object-requests', queryFor('doRequests'));
      const doPeriodic = await graphql('durable-object-periodic', queryFor('doPeriodic'));
      const doStorage = await graphql('durable-object-storage', queryFor('doStorage'));
      const workerRows = worker.workersInvocationsAdaptive;
      const d1Rows = d1.d1AnalyticsAdaptiveGroups;
      const d1StorageRows = d1Storage.d1StorageAdaptiveGroups;
      const doRequestRows = doRequests.durableObjectsInvocationsAdaptiveGroups;
      const doPeriodicRows = doPeriodic.durableObjectsPeriodicGroups;
      const doStorageRows = doStorage.durableObjectsStorageGroups;
      const missing = [];
      for (const [name, rows] of Object.entries({ workers: workerRows, d1: d1Rows, d1Storage: d1StorageRows,
        doRequests: doRequestRows, doPeriodic: doPeriodicRows, doStorage: doStorageRows })) {
        if (!Array.isArray(rows) || rows.length === 0 || rows.length >= GRAPHQL_LIMIT) missing.push(name);
      }
      const requireValues = (rows, path, label) => {
        if (!Array.isArray(rows) || rows.length === 0 || rows.some(row => !Number.isFinite(path(row)) || path(row) < 0)) {
          missing.push(label); return null;
        }
        return rows.reduce((total, row) => total + path(row), 0);
      };
      const workerCanaryRows = Array.isArray(workerRows) ? workerRows.filter(row => row.dimensions?.scriptName === FDCI_QUOTA_TARGET.worker) : [];
      const d1CanaryRows = Array.isArray(d1Rows) ? d1Rows.filter(row => row.dimensions?.databaseId === FDCI_QUOTA_TARGET.d1Id) : [];
      const workerRequests = requireValues(workerRows, row => row.sum?.requests, 'workersRequests');
      const workerCanaryRequests = workerCanaryRows.length
        ? requireValues(workerCanaryRows, row => row.sum?.requests, 'canaryWorkerRequests') : null;
      const d1RowsRead = requireValues(d1Rows, row => row.sum?.rowsRead, 'd1RowsRead');
      const d1RowsWritten = requireValues(d1Rows, row => row.sum?.rowsWritten, 'd1RowsWritten');
      const d1CanaryRowsRead = d1CanaryRows.length
        ? requireValues(d1CanaryRows, row => row.sum?.rowsRead, 'canaryD1RowsRead') : null;
      const d1CanaryRowsWritten = d1CanaryRows.length
        ? requireValues(d1CanaryRows, row => row.sum?.rowsWritten, 'canaryD1RowsWritten') : null;
      const d1StorageBytes = requireValues(d1StorageRows, row => row.max?.databaseSizeBytes, 'd1StorageBytes');
      const doRequestCount = requireValues(doRequestRows, row => row.sum?.requests, 'doRequests');
      const doCpuUs = requireValues(doPeriodicRows, row => row.sum?.cpuTime, 'doCpuTime');
      const doStorageGroupMaxBytes = requireValues(doStorageRows, row => row.max?.storedBytes, 'doStorageGroupMaxBytes');
      const workerP50 = workerCanaryRows.length && workerCanaryRows.every(row => Number.isFinite(row.quantiles?.cpuTimeP50))
        ? Math.max(...workerCanaryRows.map(row => row.quantiles.cpuTimeP50)) : null;
      const workerP99 = workerCanaryRows.length && workerCanaryRows.every(row => Number.isFinite(row.quantiles?.cpuTimeP99))
        ? Math.max(...workerCanaryRows.map(row => row.quantiles.cpuTimeP99)) : null;
      if (!workerCanaryRows.length) missing.push('canaryWorkerMetrics');
      // The published DO GraphQL examples expose CPU time, not billing duration, SQLite row totals,
      // or a verified namespace dimension. Never substitute one for another or infer a zero.
      missing.push('canaryDoNamespaceMetrics', 'doDurationGbSeconds', 'doSqliteRowsRead', 'doSqliteRowsWritten', 'doStorageAccountTotal',
        'observabilityStoredBytes', 'workerCpuAggregate');
      missing.push(observabilityPolicy.metric);
      const observed = { workersRequests: workerRequests, d1RowsRead, d1RowsWritten, d1StorageBytes,
        doRequests: doRequestCount, doStorageBytes: null, doStorageGroupMaxBytes, doCpuTimeRaw: doCpuUs,
        workerCpuP50MaxBucketRaw: workerP50, workerCpuP99MaxBucketRaw: workerP99,
        canary: { workerRequests: workerCanaryRequests, d1RowsRead: d1CanaryRowsRead,
          d1RowsWritten: d1CanaryRowsWritten, do: null } };
      const freshness = 'unverified';
      const assessment = evaluateFdciQuota({ observed, freshness, now });
      assessment.missing = [...new Set([...assessment.missing, ...missing])];
      assessment.status = assessment.failures.length ? 'NO_APTO' : 'INDETERMINADO';
      assessment.observed = observed;
      assessment.observability = { ...assessment.observability,
        source: observabilityPolicy.unit === 'events' ? 'Cloudflare Dashboard → Workers → Logs/Usage'
          : 'Cloudflare Dashboard → Observability → Billable Usage' };
      assessment.accountScope = { workers: 'account-wide', d1: 'account-wide', durableObjects: 'account-wide' };
      assessment.canaryScope = { worker: FDCI_QUOTA_TARGET.worker, d1Id: FDCI_QUOTA_TARGET.d1Id,
        durableObjectNamespaceId: FDCI_QUOTA_TARGET.doNamespaceId, durableObjectMetrics: null };
      assessment.dataQuality = { graphQlDatasetLimit: GRAPHQL_LIMIT, adaptiveSampling: 'unknown',
        sourceWatermark: null, freshness: 'unverified', metricDelay: 'not exposed by these responses' };
      assessment.graphqlQueries = sequence;
      return assessment;
    },
  });
}
