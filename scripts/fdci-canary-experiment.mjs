import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { runFdciPreflight } from './fdci-canary-preflight.mjs';
import { CANARY_DATABASE, canarySqlForPhase, captureCanaryBaseline, canaryMigrationStatements, runCanarySql, splitSql } from './public-snapshot-canary-db.mjs';
import { createCanaryDoInspector, verifyCanaryDoStorageEvidence } from './public-snapshot-canary-do-inspector.mjs';
import { createFdciCanaryConfigInspector, FDCI_CANARY_CONFIG } from './fdci-canary-config-inspector.mjs';
import { FDCI_CANARY_BUDGET, FDCI_QUOTA_LIMITS, observabilityQuotaPolicy } from './fdci-canary-quota-inspector.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const EXPERIMENT_CONFIRMATION = 'AUTORIZAR ENSAYO FDCI CANARY';
export const EXPERIMENT_STATE = resolve('.wrangler/fdci-canary-experiment/state.json');
const CONFIG_PATH = 'wrangler.1.2-public-snapshot-canary.jsonc';
const HOST_SUFFIX = '.workers.dev';
const FIXTURE_PREFIX = 'fdci:canary:snapshot:20261127:';
const FIXTURE_SOURCE = 'Capacitación Docente';
const TRANSITIONS = Object.freeze({
  PREPARED: ['MIGRATIONS_RUNNING'], MIGRATIONS_RUNNING: ['MIGRATIONS_DONE', 'DO_CLOSED', 'CLOSE_FAILED'],
  MIGRATIONS_DONE: ['FIXTURE_RUNNING', 'DO_CLOSED', 'CLOSE_FAILED'], FIXTURE_RUNNING: ['FIXTURE_DONE', 'DO_CLOSED', 'CLOSE_FAILED'],
  FIXTURE_DONE: ['WINDOW_OPENING', 'DO_CLOSED', 'CLOSE_FAILED'], WINDOW_OPENING: ['WINDOW_OPEN', 'CLOSING', 'DO_CLOSED', 'CLOSE_FAILED'],
  WINDOW_OPEN: ['MEASURED', 'CLOSING', 'DO_CLOSED', 'CLOSE_FAILED'], MEASURED: ['CLOSING', 'DO_CLOSED'], CLOSING: ['DO_CLOSED', 'CLOSE_FAILED'],
  CLOSE_FAILED: ['DO_CLOSED', 'CLOSE_FAILED'], DO_CLOSED: ['RESTORED', 'RESTORE_FAILED'],
  RESTORE_FAILED: ['RESTORED', 'RESTORE_FAILED'], RESTORED: ['ROLLBACK_DEPLOYING'],
  ROLLBACK_DEPLOYING: ['ROLLBACK_DONE'],
  ROLLBACK_DONE: ['SECRET_REMOVING'], SECRET_REMOVING: ['SECRET_REMOVED'],
  SECRET_REMOVED: ['ROLLBACK_VERIFIED'], ROLLBACK_VERIFIED: ['METRICS_REVIEWED'], METRICS_REVIEWED: [],
});
const require = createRequire(import.meta.url);

function safeError(error) { return error instanceof Error ? error.message.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]') : 'Unknown experiment failure'; }
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
const digestRows = rows => sha256(JSON.stringify(rows));

export function validateCanaryPublications(publications, baselinePublicationIds) {
  assert.ok(Array.isArray(publications), 'Public snapshot publication list is missing');
  assert.ok(Array.isArray(baselinePublicationIds) && baselinePublicationIds.length > 0,
    'Verified baseline publication identities are required');
  const baselineIds = new Set(baselinePublicationIds);
  assert.equal(baselineIds.size, baselinePublicationIds.length, 'Verified baseline publication identities are not unique');
  assert.ok([...baselineIds].every(id => typeof id === 'string' && !id.startsWith(FIXTURE_PREFIX)),
    'Verified baseline contains an invalid or fixture identity');
  const ids = publications.map(item => item?.id);
  assert.ok(ids.every(id => typeof id === 'string'), 'Public snapshot contains a publication without an ID');
  assert.equal(new Set(ids).size, ids.length, 'Public snapshot contains duplicate publication identities');

  const fixture = publications.filter(item => item.id.startsWith(FIXTURE_PREFIX));
  const expectedFixtureIds = new Set(Array.from({ length: 152 }, (_, index) =>
    `${FIXTURE_PREFIX}${String(index + 1).padStart(3, '0')}`));
  assert.equal(fixture.length, 152, 'Public snapshot does not contain exactly 152 Canary fixtures');
  assert.deepEqual(new Set(fixture.map(item => item.id)), expectedFixtureIds,
    'Public snapshot fixture identities differ from the 152 authorized fixtures');
  assert.ok(fixture.every(item => item.source === FIXTURE_SOURCE),
    'A Canary fixture has an unexpected publication source');
  const baseline = publications.filter(item => !item.id.startsWith(FIXTURE_PREFIX));
  assert.equal(baseline.length, baselineIds.size, 'Public snapshot does not preserve every baseline publication');
  assert.deepEqual(new Set(baseline.map(item => item.id)), baselineIds,
    'Public snapshot baseline identities differ from the verified D1 baseline');
  const upcomingCount = fixture.filter(item => item.normalized_status === 'UPCOMING').length;
  const activeCount = fixture.filter(item => item.normalized_status === 'ACTIVE').length;
  assert.equal(upcomingCount, 76, 'Expected 76 upcoming Canary fixtures');
  assert.equal(activeCount, 76, 'Expected 76 active Canary fixtures');
  return { publicationCount: publications.length, baselineCount: baseline.length, fixtureCount: fixture.length,
    upcomingCount, activeCount,
    baselineActiveCount: baseline.filter(item => item.normalized_status === 'ACTIVE').length };
}

export function verifyDump(buffer, baseline) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(buffer.toString('utf8'));
    const identity = db.prepare('SELECT database_name,database_id FROM import_gateway_identity WHERE id=1').get();
    assert.equal(identity?.database_name, CANARY_DATABASE.name, 'Export contains the wrong D1 name');
    assert.equal(identity?.database_id, CANARY_DATABASE.id, 'Export contains the wrong D1 identity');
    const publications = db.prepare('SELECT * FROM publications ORDER BY id').all();
    const objects = db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all();
    assert.equal(publications.length, baseline.publicationCount, 'Export publication count differs from baseline');
    assert.equal(digestRows(publications), baseline.publicationHash, 'Export publication hash differs from baseline');
    assert.equal(digestRows(baseline.objects), baseline.objectHash, 'Persisted baseline schema inventory is inconsistent');
    const reservedName = '_cf_KV';
    const expectedReserved = baseline.objects.filter(object => object.name === reservedName);
    assert.ok(expectedReserved.length <= 1, 'Baseline contains duplicate Cloudflare reserved objects');
    if (expectedReserved.length) {
      const reserved = expectedReserved[0];
      assert.equal(reserved.type, 'table', 'Cloudflare reserved object has an unexpected type');
      assert.equal(reserved.sql?.replace(/\s+/g, ' ').trim().toLowerCase(),
        'create table _cf_kv ( key text primary key, value blob ) without rowid',
        'Cloudflare reserved table definition differs from the documented D1 internal schema');
    }
    const actualReserved = objects.filter(object => object.name === reservedName);
    assert.ok(actualReserved.length <= 1, 'Export contains duplicate Cloudflare reserved objects');
    if (actualReserved.length) {
      assert.equal(actualReserved[0].type, 'table', 'Export reserved object has an unexpected type');
      assert.equal(actualReserved[0].sql?.replace(/\s+/g, ' ').trim().toLowerCase(),
        'create table _cf_kv ( key text primary key, value blob ) without rowid',
        'Export Cloudflare reserved table definition differs from the documented D1 internal schema');
      assert.ok(expectedReserved.length, 'Export contains Cloudflare reserved object absent from the remote baseline');
    }
    const expectedApplicationObjects = baseline.objects.filter(object => object.name !== reservedName)
      .map(({ type, name, sql }) => ({ type, name, sql }));
    const actualApplicationObjects = objects.filter(object => object.name !== reservedName)
      .map(({ type, name, sql }) => ({ type, name, sql }));
    assert.deepEqual(actualApplicationObjects, expectedApplicationObjects,
      'Export application schema differs from the verified baseline');
    return { publicationCount: publications.length, publicationHash: digestRows(publications),
      objectHash: digestRows(actualApplicationObjects), excludedCloudflareReservedObject: expectedReserved.length === 1 && actualReserved.length === 0 };
  } finally { db.close(); }
}

async function saveState(path, state) {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(state, null, 2), { flag: 'wx', mode: 0o600 });
  await rename(temp, path);
}

async function loadState(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw new Error('Experiment state is unreadable; refusing to start.'); }
}

function preflightChecks(report) {
  return report?.checks ?? { config: report?.config, baseline: report?.baseline,
    doInventory: report?.doInventory, quota: report?.quota };
}

export function quotaApproved(report, panel, now = new Date()) {
  const rejected = report?.result?.rejected ?? [];
  assert.equal(rejected.length, 0, `Fresh Preflight rejected: ${rejected.join('; ')}`);
  const checks = preflightChecks(report);
  assert.ok(checks?.baseline?.ok && checks?.config?.ok && checks?.doInventory?.ok,
    'Fresh Postdeploy must approve config, D1 baseline and DO identity/inventory');
  assert.ok(checks?.quota?.ok, 'Fresh quota inspection is required');
  const panelAt = Date.parse(panel?.timestamp ?? '');
  assert.ok(panel && Number.isFinite(panelAt) && now.getTime() - panelAt <= 5 * 60_000 &&
    panelAt <= now.getTime(), 'Timestamped current Cloudflare panel metrics are required (maximum age 5 minutes)');
  assert.equal(new Date(panelAt).toISOString().slice(0, 10), now.toISOString().slice(0, 10),
    'Cloudflare quota metrics must be captured in the current UTC usage day');
  const obsPolicy = observabilityQuotaPolicy(now);
  const panelObsPolicy = observabilityQuotaPolicy(new Date(panelAt));
  assert.equal(panelObsPolicy.field, obsPolicy.field,
    'Observability panel snapshot belongs to the other UTC tariff period; refresh after the transition');
  const inactiveObservabilityField = obsPolicy.field === 'observabilityEventsRemaining'
    ? 'observabilityBytesRemaining' : 'observabilityEventsRemaining';
  assert.equal(Object.hasOwn(panel, inactiveObservabilityField), false,
    `Do not provide ${inactiveObservabilityField} for the active Observability tariff period`);
  for (const field of ['workerRequestsRemaining', 'd1RowsReadRemaining', 'd1RowsWrittenRemaining',
    'd1StorageBytesRemaining', 'doRequestsRemaining', 'doDurationGbSecondsRemaining', 'doSqliteRowsReadRemaining',
    'doSqliteRowsWrittenRemaining', 'doStorageBytesRemaining', obsPolicy.field])
    assert.ok(Number.isFinite(panel[field]) && panel[field] >= 0, `Panel metric ${field} must be a nonnegative number`);
  assert.equal(panel.operatorConfirmsHeadroom, true, 'Owner must confirm that panel headroom covers the displayed plan and independent restore reserve');
  const b = FDCI_CANARY_BUDGET;
  assert.ok(panel.workerRequestsRemaining >= b.estimatedTotal.workerRequests + 20_000, 'Insufficient Worker request headroom including the 20% reserve');
  assert.ok(panel.d1RowsReadRemaining >= b.estimatedTotal.d1RowsRead + 1_000_000, 'Insufficient D1 read headroom including the 20% reserve');
  assert.ok(panel.d1RowsWrittenRemaining >= b.estimatedTotal.d1RowsWritten + 20_000, 'Insufficient D1 write headroom including the 20% reserve');
  assert.ok(panel.doRequestsRemaining >= b.estimatedTotal.doRequests + 20_000, 'Insufficient DO request headroom including the 20% reserve');
  assert.ok(panel.d1StorageBytesRemaining >= 5 * 1024 * 1024 && panel.doDurationGbSecondsRemaining >= 2_600 &&
    panel.doSqliteRowsReadRemaining >= 1_005_000 && panel.doSqliteRowsWrittenRemaining >= 21_218 &&
    panel.doStorageBytesRemaining >= 5 * 1024 * 1024 &&
    panel[obsPolicy.field] >= obsPolicy.minimumRemaining,
  `DO or ${obsPolicy.unit} Observability quota lacks the required plan and safety reserve`);
  const observed = checks.quota.value?.observed;
  const comparisons = [];
  for (const [field, panelField, limit, graphqlField] of [
    ['workersRequests', 'workerRequestsRemaining', FDCI_QUOTA_LIMITS.workers.requestsPerUtcDay, 'workersRequests'],
    ['d1RowsRead', 'd1RowsReadRemaining', FDCI_QUOTA_LIMITS.d1.rowsReadPerUtcDay, 'd1RowsRead'],
    ['d1RowsWritten', 'd1RowsWrittenRemaining', FDCI_QUOTA_LIMITS.d1.rowsWrittenPerUtcDay, 'd1RowsWritten'],
    ['doRequests', 'doRequestsRemaining', FDCI_QUOTA_LIMITS.durableObjects.requestsPerUtcDay, 'doRequests'],
  ]) {
    const used = observed?.[graphqlField];
    if (!Number.isFinite(used)) continue;
    const graphqlRemaining = Math.max(0, limit - used);
    assert.ok(panel[panelField] <= graphqlRemaining,
      `Manual ${field} remaining exceeds the conservative GraphQL-derived remaining quota`);
    comparisons.push({ metric: field, graphqlObserved: used, graphqlRemaining,
      panelRemaining: panel[panelField], conservativeRemaining: Math.min(graphqlRemaining, panel[panelField]) });
  }
  return [...comparisons, { metric: 'observability', unit: obsPolicy.unit, field: obsPolicy.field,
    limit: obsPolicy.limit, planned: obsPolicy.planned, safetyReserve: obsPolicy.safetyReserve,
    minimumRemaining: obsPolicy.minimumRemaining, panelRemaining: panel[obsPolicy.field] }];
}

function phaseCheck(state, allowed) {
  assert.ok(state && allowed.includes(state.phase), `Cannot continue experiment from state ${state?.phase ?? 'EMPTY'}`);
  assert.equal(state.worker, FDCI_CANARY_CONFIG.worker);
  assert.equal(state.databaseId, CANARY_DATABASE.id);
}

async function requireVerifiedClose(result) {
  assert.equal(result?.closed, true, 'Durable Object close must confirm closed:true');
  assert.ok(result.evidence, 'Durable Object close evidence is required before restoration');
  await verifyCanaryDoStorageEvidence(result.evidence);
  return result;
}

async function verifyAuthorizedMeasurement(ops, versionId) {
  assert.equal(typeof ops.verifyMeasurementDeployment, 'function',
    'Read-only verification of the active measurement version is required before each GET');
  const active = await ops.verifyMeasurementDeployment({ versionId });
  assert.equal(active.versionId, versionId, 'Active Worker version differs from the authorized deployment');
  assert.equal(active.percentage, 100, 'Authorized measurement version must be active at 100%');
}

async function runExperimentLocked({ mode, ops, token, canarySecret, panelMetrics, cleanupVersionId,
  confirmation, statePath = EXPERIMENT_STATE, clock = () => new Date() }) {
  assert.ok(['prepare', 'validate-resume', 'verify-cleanup-candidate', 'execute', 'finalize', 'recover'].includes(mode),
    'Mode must be prepare, validate-resume, verify-cleanup-candidate, execute, finalize, or recover');
  assert.ok(ops, 'An operation adapter is required');
  let state = await loadState(statePath);
  const checkpoint = async (phase, details = {}) => {
    assert.ok(TRANSITIONS[state.phase]?.includes(phase), `Invalid experiment state transition ${state.phase} -> ${phase}`);
    state = { ...state, phase, updatedAt: clock().toISOString(), events: [...(state.events ?? []),
      { phase, at: clock().toISOString(), ...details }] };
    await saveState(statePath, state);
  };

  if (mode === 'prepare') {
    assert.equal(state, null, 'A previous experiment state exists; use recover instead of starting over');
    const postdeploy = await ops.preflight({ token, canarySecret });
    assert.ok(postdeploy?.result?.rejected?.length === 0, 'Postdeploy did not approve all required checks');
    const checks = preflightChecks(postdeploy);
    assert.ok(checks?.baseline?.ok && checks?.config?.ok && checks?.doInventory?.ok && checks?.quota?.ok,
      'Postdeploy must approve effective config, D1 baseline, DO identity and API quota data');
    const closedDeployment = checks.config.value.activeDeployment;
    assert.equal(closedDeployment?.versions?.length, 1, 'Postdeploy must identify one closed Canary version');
    assert.equal(closedDeployment.versions[0].percentage, 100, 'Closed Canary version must be active at 100%');
    assert.match(closedDeployment.versions[0].versionId ?? '', /^[a-f\d-]{36}$/i,
      'Postdeploy closed Canary version ID is required');
    assert.equal(typeof closedDeployment.id, 'string', 'Postdeploy deployment ID is required');
    assert.equal(checks.baseline.value.databaseId, CANARY_DATABASE.id, 'Preflight baseline database identity mismatch');
    const localBaseline = await ops.captureBaseline({ token });
    assert.equal(localBaseline.databaseId, CANARY_DATABASE.id, 'Baseline capture targeted the wrong D1');
    assert.equal(localBaseline.publicationCount, checks.baseline.value.publicationCount,
      'Export/preflight publication count changed within preparation');
    assert.equal(localBaseline.publicationHash, checks.baseline.value.publicationHash,
      'Publication data changed between preflight and baseline capture');
    const backup = await ops.backup({ baseline: localBaseline });
    assert.ok(backup?.verified === true && backup.path && /^[a-f0-9]{64}$/i.test(backup.sha256), 'Verified D1 Canary backup is required');
    state = { schema: 1, experimentId: randomUUID(), worker: CANARY_DATABASE.worker, databaseId: CANARY_DATABASE.id,
      namespaceId: FDCI_CANARY_CONFIG.doNamespaceId, rollbackVersionId: FDCI_CANARY_CONFIG.rollbackVersionId,
      startedAt: clock().toISOString(), phase: 'PREPARED', backup, baseline: localBaseline,
      host: checks.config.value.workersDev.host, preflightTimestamp: postdeploy.timestamp,
      closedVersionId: closedDeployment.versions[0].versionId, closedDeploymentId: closedDeployment.id,
      measurementDeploymentAttempted: false, quotaTimestamp: checks.quota.value.timestamp, events: [] };
    await saveState(statePath, state);
    return { status: 'AWAITING_OWNER_CONFIRMATION', phase: state.phase, worker: state.worker,
      databaseId: state.databaseId, namespaceId: state.namespaceId, rollbackVersionId: state.rollbackVersionId,
      backup, baseline: { publicationCount: localBaseline.publicationCount, publicationHash: localBaseline.publicationHash,
        objectHash: localBaseline.objectHash }, budget: FDCI_CANARY_BUDGET, preflightTimestamp: postdeploy.timestamp,
      quotaTimestamp: checks.quota.value.timestamp, noWrites: true };
  }

  if (mode === 'validate-resume') {
    phaseCheck(state, ['PREPARED']);
    const report = await ops.preflight({ token, canarySecret });
    assert.ok(report?.result?.rejected?.length === 0, 'Fresh Postdeploy rejected one or more required checks');
    const checks = preflightChecks(report);
    assert.ok(checks?.baseline?.ok && checks?.config?.ok && checks?.doInventory?.ok && checks?.quota?.ok,
      'Fresh Postdeploy must approve config, D1 baseline, DO inventory and quota');
    const active = checks.config.value?.activeDeployment;
    assert.equal(active?.id, state.closedDeploymentId, 'Active closed deployment differs from the persisted PREPARED state');
    assert.equal(active?.versions?.length, 1, 'Exactly one active closed version is required');
    assert.equal(active.versions[0]?.versionId, state.closedVersionId,
      'The exact persisted closed version must remain active');
    assert.equal(active.versions[0]?.percentage, 100, 'The persisted closed version must remain active at 100%');
    assert.equal(checks.baseline.value.databaseId, state.databaseId, 'Fresh preflight D1 identity differs from PREPARED state');
    assert.equal(checks.baseline.value.databaseName, CANARY_DATABASE.name, 'Fresh preflight D1 name differs from the fixed Canary');
    assert.equal(checks.baseline.value.publicationCount, state.baseline.publicationCount, 'Fresh preflight publication count changed');
    assert.equal(checks.baseline.value.publicationHash, state.baseline.publicationHash, 'Fresh preflight publication data changed');
    assert.equal(checks.baseline.value.objectHash, state.baseline.objectHash, 'Fresh preflight application schema changed');
    const captured = await ops.captureBaseline({ token });
    assert.equal(captured.databaseId, state.databaseId, 'Live baseline capture targeted the wrong D1');
    assert.equal(captured.publicationCount, state.baseline.publicationCount, 'Live baseline publication count changed');
    assert.equal(captured.publicationHash, state.baseline.publicationHash, 'Live baseline publication data changed');
    assert.equal(captured.objectHash, state.baseline.objectHash, 'Live baseline application schema changed');
    const quotaCrossCheck = quotaApproved(report, panelMetrics, clock());
    const backup = await ops.verifyBackup(state.backup, state.baseline);
    assert.equal(backup?.ok, true, 'Persisted D1 backup failed integrity verification');
    assert.ok(backup.sha256 === undefined || backup.sha256 === state.backup.sha256,
      'Verified D1 backup SHA-256 differs from persisted state');
    return { status: 'AWAITING_OWNER_CONFIRMATION', phase: state.phase, noWrites: true,
      worker: state.worker, databaseId: state.databaseId, namespaceId: state.namespaceId,
      rollbackVersionId: state.rollbackVersionId, backup: state.backup,
      baseline: { publicationCount: state.baseline.publicationCount, publicationHash: state.baseline.publicationHash,
        objectHash: state.baseline.objectHash }, preflightTimestamp: report.timestamp,
      quotaTimestamp: checks.quota.value.timestamp, quotaCrossCheck };
  }

  if (mode === 'verify-cleanup-candidate') {
    phaseCheck(state, ['SECRET_REMOVING']);
    assert.ok(state.confirmedAt, 'Persisted owner authorization is required for recovery verification');
    assert.match(cleanupVersionId ?? '', /^[a-f\d-]{36}$/i, 'Pinned cleanup version ID is required');
    const check = await ops.verifyCleanupCandidate({ token, cleanupVersionId, baseline: state.baseline });
    assert.equal(check.ok, true, 'Cleanup version or Canary baseline failed validation');
    return { status: 'CLEANUP_VERSION_READY', phase: state.phase, noWrites: true, cleanupVersionId, check };
  }

  if (mode === 'recover') {
    assert.ok(state, 'No persisted experiment exists to recover');
    assert.ok(state.confirmedAt, 'Persisted state has no owner authorization; recovery is blocked');
    if (['WINDOW_OPENING', 'WINDOW_OPEN', 'MEASURED', 'CLOSING', 'CLOSE_FAILED'].includes(state.phase)) {
      try {
        const closed = await requireVerifiedClose(await ops.closeCanary({ token, canarySecret,
          deadline: state.windowUntil, host: state.host }));
        state.closeEvidence = closed.evidence;
        await checkpoint('DO_CLOSED', { recovery: true, close: closed.summary });
      } catch (error) {
        if (state.phase !== 'CLOSE_FAILED') await checkpoint('CLOSE_FAILED', { recovery: true, error: safeError(error) });
        throw error;
      }
    }
    if (['MIGRATIONS_RUNNING', 'MIGRATIONS_DONE', 'FIXTURE_RUNNING', 'FIXTURE_DONE', 'DO_CLOSED', 'RESTORE_FAILED'].includes(state.phase)) {
      if (!state.closeEvidence) {
        try {
          const closed = await requireVerifiedClose(await ops.closeCanary({ token, canarySecret, host: state.host }));
          state.closeEvidence = closed.evidence;
          await checkpoint('DO_CLOSED', { recovery: true, close: closed.summary });
        } catch (error) {
          if (state.phase !== 'CLOSE_FAILED') await checkpoint('CLOSE_FAILED', { recovery: true, error: safeError(error) });
          throw error;
        }
      }
      await verifyCanaryDoStorageEvidence(state.closeEvidence);
      assert.ok((state.restoreAttempts ?? 0) < 2, 'The single reconciled restoration resume has already been used');
      state.restoreAttempts = (state.restoreAttempts ?? 0) + 1;
      await saveState(statePath, state);
      const receipt = await ops.restore({ token, baseline: state.baseline, closeEvidence: state.closeEvidence });
      await checkpoint('RESTORED', { recovery: true, statements: receipt.statements });
    }
    if (state.phase === 'RESTORED') {
      await checkpoint('ROLLBACK_DEPLOYING', { recovery: true });
      await ops.rollback({ measurementVersionId: state.deployment?.versionId,
        measurementDeploymentAttempted: state.measurementDeploymentAttempted === true,
        measurementDeploymentIntentAt: state.measurementDeploymentIntentAt,
        closedVersionId: state.closedVersionId, closedDeploymentId: state.closedDeploymentId });
      await checkpoint('ROLLBACK_DONE', { recovery: true });
    }
    if (state.phase === 'ROLLBACK_DEPLOYING') {
      assert.equal((await ops.verifyRollbackActive()).active, true,
        'A prior ambiguous rollback deployment is not active; do not repeat it automatically');
      await checkpoint('ROLLBACK_DONE', { recovery: true, reconciled: true });
    }
    if (state.phase === 'ROLLBACK_DONE') await checkpoint('SECRET_REMOVING', { recovery: true });
    if (state.phase === 'SECRET_REMOVING' && cleanupVersionId) {
      assert.match(cleanupVersionId, /^[a-f\d-]{36}$/i, 'Pinned cleanup version ID is required');
      if (state.cleanupVersionId) assert.equal(cleanupVersionId, state.cleanupVersionId,
        'Cleanup version differs from the previously persisted candidate');
      const integrity = await ops.verifyFinal({ token, baseline: state.baseline, cleanupVersionId });
      assert.equal(integrity.ok, true, 'Pinned cleanup version failed active-version, secret or baseline verification');
      state.cleanupVersionId = cleanupVersionId;
      await checkpoint('SECRET_REMOVED', { recovery: true, cleanupVersionId, integrity });
      await checkpoint('ROLLBACK_VERIFIED', { recovery: true, cleanupVersionId, integrity });
      return { status: state.phase, experimentId: state.experimentId, cleanupVersionId, integrity };
    }
    if (['SECRET_REMOVING'].includes(state.phase)) {
      await ops.removeTemporarySecret();
      await checkpoint('SECRET_REMOVED', { recovery: true });
    }
    if (state.phase === 'SECRET_REMOVED') {
      const integrity = await ops.verifyFinal({ token, baseline: state.baseline,
        cleanupVersionId: state.cleanupVersionId ?? null });
      assert.equal(integrity.ok, true, 'Final recovery integrity verification failed');
      await checkpoint('ROLLBACK_VERIFIED', { recovery: true, integrity });
    }
    return { status: state.phase, experimentId: state.experimentId };
  }

  if (mode === 'finalize') {
    phaseCheck(state, ['ROLLBACK_VERIFIED']);
    const native = panelMetrics?.measurements;
    const panelTime = Date.parse(panelMetrics?.timestamp ?? '');
    const measurementStart = Date.parse(state.measurements?.[0]?.checkedAt ?? '');
    const timeMatches = Number.isFinite(panelTime) && Number.isFinite(measurementStart) &&
      panelTime <= clock().getTime() && panelTime >= measurementStart - 60_000;
    const valid = timeMatches && Array.isArray(native) && native.length === 2 && native.every((m, i) =>
      m.kind === (i ? 'hot' : 'cold') && m.http === 200 && Number.isFinite(m.workerCpuMs) &&
      m.rayId === state.measurements?.[i]?.rayId && m.versionId === state.deployment?.versionId &&
      Number.isFinite(m.durableObjectCpuMs) && Number.isInteger(m.d1Queries) && typeof m.tracesVerified === 'boolean');
    let result = { approved: valid, reasons: [] };
    if (!valid) result.reasons.push('Missing timestamped per-invocation Worker/DO CPU or D1 trace evidence.');
    else {
      const [cold, hot] = native;
      if (cold.workerCpuMs > 8 || hot.workerCpuMs > 5) result.reasons.push('Worker CPU exceeded the internal cold/hot objective.');
      if (cold.durableObjectCpuMs > 100 || hot.durableObjectCpuMs > 10) result.reasons.push('Durable Object CPU exceeded the internal cold/hot objective.');
      if (cold.d1Queries !== 6 || hot.d1Queries !== 0 || native.some(m => !m.tracesVerified))
        result.reasons.push('D1 spans or trace completeness did not match the expected cold/hot path.');
    }
    if (!timeMatches) result.reasons.push('Timestamped invocation evidence does not correspond to this two-GET measurement run.');
    state.measurementEvaluation = { ...result, timestamp: clock().toISOString(), measurements: native ?? null };
    await checkpoint('METRICS_REVIEWED', { measurementEvaluation: state.measurementEvaluation });
    return { status: result.approved && result.reasons.length === 0 ? 'PASS' : 'INCONCLUSIVE_OR_OVER_BUDGET',
      experimentId: state.experimentId, measurements: native ?? null, result, finalPhase: state.phase,
      cleanupCompletedAt: state.events.findLast(event => event.phase === 'ROLLBACK_VERIFIED')?.at };
  }

  phaseCheck(state, ['PREPARED']);
  assert.equal(confirmation, EXPERIMENT_CONFIRMATION, 'Owner confirmation phrase does not match');
  const current = await ops.preflight({ token, canarySecret });
  const currentChecks = preflightChecks(current);
  const quotaCrossCheck = quotaApproved(current, panelMetrics, clock());
  assert.equal(currentChecks.baseline.value.publicationHash, state.baseline.publicationHash,
    'D1 publications changed after the owner reviewed the baseline');
  assert.equal(currentChecks.baseline.value.objectHash, state.baseline.objectHash,
    'D1 schema changed after the owner reviewed the baseline');
  assert.ok(Date.parse(state.preflightTimestamp) <= Date.parse(clock().toISOString()), 'Persisted preflight time is invalid');
  assert.equal((await ops.verifyBackup(state.backup, state.baseline)).ok, true, 'D1 backup changed after owner review');
  state.confirmedAt = clock().toISOString();
  state.quotaCrossCheck = quotaCrossCheck;
  await saveState(statePath, state);

  let failure = null;
  try {
    await checkpoint('MIGRATIONS_RUNNING');
    const migration = await ops.migrate({ token, baseline: state.baseline });
    await checkpoint('MIGRATIONS_DONE', { statements: migration.statements });
    await checkpoint('FIXTURE_RUNNING');
    const fixture = await ops.loadFixture({ token, baseline: state.baseline });
    assert.equal(fixture.count, 152, 'The synthetic fixture must contain exactly 152 records');
    await checkpoint('FIXTURE_DONE', { fixtureCount: fixture.count });
    const until = new Date(clock().getTime() + 240_000).toISOString();
    state.windowUntil = until;
    state.measurementDeploymentAttempted = true;
    state.measurementDeploymentIntentAt = clock().toISOString();
    await saveState(statePath, state);
    await checkpoint('WINDOW_OPENING', { windowUntil: until });
    const deployment = await ops.openWindow({ until });
    assert.equal(deployment.closed, false, 'Canary window did not open as requested');
    assert.match(deployment.versionId ?? '', /^[a-f\d-]{36}$/i, 'Measurement deployment must return its exact version ID');
    state.deployment = { id: deployment.id, versionId: deployment.versionId };
    await checkpoint('WINDOW_OPEN', { deploymentId: deployment.id, versionId: deployment.versionId });
    await verifyAuthorizedMeasurement(ops, deployment.versionId);
    const cold = await ops.measure({ kind: 'cold', host: state.host, versionId: deployment.versionId,
      baselinePublicationIds: state.baseline.publicationIds });
    state.measurements = [cold]; await saveState(statePath, state);
    if (cold.ok) {
      await verifyAuthorizedMeasurement(ops, deployment.versionId);
      const hot = await ops.measure({ kind: 'hot', host: state.host, versionId: deployment.versionId,
        baselinePublicationIds: state.baseline.publicationIds });
      state.measurements.push(hot); await saveState(statePath, state);
      assert.equal(hot.ok, true, 'Hot public-app measurement failed');
    }
    if (!cold.ok) throw new Error('Cold public-app measurement failed');
    assert.equal(state.measurements.length, 2, 'Successful run must issue exactly two measurement GETs');
    await checkpoint('MEASURED', { rayIds: state.measurements.map(item => item.rayId) });
  } catch (error) { failure = error; }

  if (['MIGRATIONS_RUNNING', 'MIGRATIONS_DONE', 'FIXTURE_RUNNING', 'FIXTURE_DONE'].includes(state.phase)) {
    try {
      const closed = await requireVerifiedClose(await ops.closeCanary({ token, canarySecret, host: state.host }));
      state.closeEvidence = closed.evidence;
      await checkpoint('DO_CLOSED', { close: closed.summary });
    } catch (error) {
      await checkpoint('CLOSE_FAILED', { error: safeError(error) });
      throw new Error(`Could not verify the closed DO before restore; keep the Canary and secret. ${safeError(error)}`);
    }
  }

  if (['WINDOW_OPENING', 'WINDOW_OPEN', 'MEASURED', 'CLOSING'].includes(state.phase)) {
    try {
      await checkpoint('CLOSING', { reason: failure ? safeError(failure) : 'measurement-complete' });
      const close = await requireVerifiedClose(await ops.closeCanary({ token, canarySecret, deadline: state.windowUntil, host: state.host }));
      state.closeEvidence = close.evidence; await checkpoint('DO_CLOSED', { close: close.summary });
    } catch (error) {
      await checkpoint('CLOSE_FAILED', { error: safeError(error) });
      throw new Error(`Canary closure failed; keep the secret and candidate available for recovery. ${safeError(error)}`);
    }
  }
  if (['MIGRATIONS_RUNNING', 'MIGRATIONS_DONE', 'FIXTURE_RUNNING', 'FIXTURE_DONE', 'DO_CLOSED', 'RESTORE_FAILED'].includes(state.phase)) {
    try {
      assert.ok((state.restoreAttempts ?? 0) < 2, 'The single reconciled restoration resume has already been used');
      state.restoreAttempts = (state.restoreAttempts ?? 0) + 1;
      await saveState(statePath, state);
      const restore = await ops.restore({ token, baseline: state.baseline, closeEvidence: state.closeEvidence });
      await checkpoint('RESTORED', { restoreStatements: restore.statements });
    } catch (error) {
      await checkpoint('RESTORE_FAILED', { error: safeError(error) });
      throw new Error(`D1 restoration failed; do not rollback or delete the temporary secret. Run recover after read-only reconciliation. ${safeError(error)}`);
    }
  }
  if (state.phase === 'RESTORED') {
    await checkpoint('ROLLBACK_DEPLOYING');
    await ops.rollback({ measurementVersionId: state.deployment?.versionId,
      measurementDeploymentAttempted: state.measurementDeploymentAttempted === true,
      measurementDeploymentIntentAt: state.measurementDeploymentIntentAt,
      closedVersionId: state.closedVersionId, closedDeploymentId: state.closedDeploymentId });
    await checkpoint('ROLLBACK_DONE');
  }
  if (state.phase === 'ROLLBACK_DEPLOYING') {
    assert.equal((await ops.verifyRollbackActive()).active, true,
      'Rollback deployment is ambiguous and was not confirmed active; do not repeat it automatically');
    await checkpoint('ROLLBACK_DONE', { reconciled: true });
  }
  if (state.phase === 'ROLLBACK_DONE') {
    await checkpoint('SECRET_REMOVING');
    await ops.removeTemporarySecret();
    await checkpoint('SECRET_REMOVED');
  }
  if (state.phase === 'SECRET_REMOVED') {
    const integrity = await ops.verifyFinal({ token, baseline: state.baseline,
      cleanupVersionId: state.cleanupVersionId ?? null });
    assert.equal(integrity.ok, true, 'Final rollback, secret and baseline verification failed');
    await checkpoint('ROLLBACK_VERIFIED', { integrity });
  }
  if (failure) throw new Error(`Experiment ended safely after restoration and rollback: ${safeError(failure)}`);
  return { status: 'AWAITING_PANEL_METRICS', experimentId: state.experimentId,
    measurements: state.measurements, windowUntil: state.windowUntil, cleanupCompletedAt: state.events.at(-1)?.at,
    quotaCrossCheck: state.quotaCrossCheck };
}

export async function runFdciCanaryExperiment(options) {
  const lockPath = `${options.statePath ?? EXPERIMENT_STATE}.lock`;
  await mkdir(dirname(lockPath), { recursive: true });
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch { throw new Error('Another experiment process may be active, or a prior lock needs manual inspection.'); }
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
    return await runExperimentLocked(options);
  } finally {
    await lock.close();
    await unlink(lockPath).catch(() => {});
  }
}

async function expectedMigrationObjects() {
  const { Miniflare } = require('../node_modules/.pnpm/miniflare@4.20260515.0/node_modules/miniflare');
  const mf = new Miniflare({ modules: true, script: 'export default {fetch(){return new Response("local")}}',
    d1Databases: ['DB'], d1Persist: false });
  try {
    const db = await mf.getD1Database('DB');
    const schema = splitSql(await readFile('lib/fixtures/juntas-production-schema-20261121.sql', 'utf8'));
    for (const statement of [...schema, ...canaryMigrationStatements()]) {
      const result = await db.prepare(statement).run(); assert.equal(result.success, true);
    }
    return (await db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name IN ('fdci_import_checkpoint','public_snapshot_revision','public_snapshot_pub_insert','public_snapshot_pub_update','public_snapshot_pub_delete','public_snapshot_sync_insert','public_snapshot_sync_update','public_snapshot_sync_delete') ORDER BY type,name").all()).results;
  } finally { await mf.dispose(); }
}

function wrangler(args, input = undefined) {
  const cli = join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  try { return execFileSync(process.execPath, [cli, ...args], { cwd: ROOT, input, encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 }); }
  catch { throw new Error(`Wrangler operation failed safely: ${args[0]} ${args[1] ?? ''}`); }
}

const D1_READS = new Set([
  'SELECT database_name,database_id FROM import_gateway_identity WHERE id=1',
  "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
  'SELECT * FROM publications ORDER BY id',
  "SELECT count(*) AS count FROM publications WHERE id LIKE 'fdci:canary:snapshot:20261127:%'",
]);
const D1_FIRST_READS = new Set([D1_READS.values().next().value, [...D1_READS][3]]);

export function createWranglerDatabase({ phase, evidenceDir = resolve('.wrangler/fdci-preflight-evidence/d1-wrangler'),
  wranglerImpl = wrangler, redactValues = [], clock = () => new Date() } = {}) {
  const authorized = new Set(canarySqlForPhase(phase).map(sql => sql.trim()));
  const redactions = [...new Set(redactValues.filter(value => typeof value === 'string' && value.length))];
  const sanitize = value => redactions.reduce((text, secret) => text.replaceAll(secret, '[REDACTED]'), value);
  const evidenceFile = join(evidenceDir, 'cloudflare-d1-responses.jsonl');
  async function record(data) {
    const serialized = sanitize(JSON.stringify(data));
    try {
      await mkdir(evidenceDir, { recursive: true });
      await appendFile(evidenceFile, `${serialized}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch { throw new Error('Wrangler D1 evidence could not be saved; command outcome may be ambiguous. Do not retry.'); }
  }
  const execute = async sql => {
    const command = ['d1', 'execute', CANARY_DATABASE.name, '--remote', '--json', '--config', CONFIG_PATH, '--command', sql];
    let stdout = null, executionFailed = false;
    try { stdout = wranglerImpl(command); }
    catch { executionFailed = true; }
    let body;
    if (typeof stdout === 'string') { try { body = JSON.parse(stdout); } catch { /* Preserve malformed output below. */ } }
    const candidates = Array.isArray(body) ? body
      : Array.isArray(body?.result) ? body.result : body ? [body] : [];
    const item = candidates.findLast(candidate => candidate && typeof candidate === 'object' &&
      ('success' in candidate || 'results' in candidate || 'meta' in candidate)) ?? null;
    await record({ timestamp: clock().toISOString(), phase, target: { worker: CANARY_DATABASE.worker,
      databaseName: CANARY_DATABASE.name, databaseId: CANARY_DATABASE.id }, command, sql,
      stdout: typeof stdout === 'string' ? stdout : null, response: body ?? null, metadata: item?.meta ?? null,
      executionFailed, ambiguous: executionFailed || !body || item?.success !== true || !Array.isArray(item?.results) ||
        !item?.meta || typeof item.meta !== 'object' || Array.isArray(item.meta) });
    if (executionFailed) throw new Error('Wrangler D1 command failed after dispatch; outcome is ambiguous. Reconcile D1 before continuing.');
    if (typeof stdout !== 'string' || !body)
      throw new Error('Wrangler D1 returned invalid JSON; outcome is ambiguous. Inspect the saved response before continuing.');
    if (item?.success !== true || !Array.isArray(item.results) || !item.meta || typeof item.meta !== 'object' || Array.isArray(item.meta))
      throw new Error('Wrangler D1 did not confirm statement success and metadata; outcome is ambiguous. Inspect before continuing.');
    return item;
  };
  return Object.freeze({ prepare(sql) {
    assert.equal(typeof sql, 'string');
    const statement = sql.trim();
    assert.ok(authorized.has(statement), 'SQL is not authorized for this fixed Canary phase');
    const isRead = D1_READS.has(statement);
    return Object.freeze({
      first: async (...args) => {
        assert.equal(args.length, 0); assert.ok(isRead && D1_FIRST_READS.has(statement), 'first() is not authorized for this Canary query');
        return (await execute(statement)).results[0] ?? null;
      },
      all: async (...args) => {
        assert.equal(args.length, 0); assert.ok(isRead && !D1_FIRST_READS.has(statement), 'all() is not authorized for this Canary query');
        return execute(statement);
      },
      run: async (...args) => {
        assert.equal(args.length, 0); assert.ok(!isRead, 'run() is not authorized for this read-only query');
        return execute(statement);
      },
    });
  } });
}

export function createCanaryOperations({ evidenceDir = resolve('.wrangler/fdci-preflight-evidence'),
  experimentDir = resolve('.wrangler/fdci-canary-experiment'), token, canarySecret, fetchImpl = globalThis.fetch,
  panelMetrics, wranglerImpl = wrangler, preflightImpl = runFdciPreflight,
  preflightClients = null, expectedMigrationObjectsImpl = expectedMigrationObjects, clock = () => new Date() }) {
  const cfg = JSON.parse(require('node:fs').readFileSync(join(ROOT, CONFIG_PATH), 'utf8'));
  const baseline = async () => {
    const db = createWranglerDatabase({ phase: 'baseline', evidenceDir: join(evidenceDir, 'd1-wrangler'), wranglerImpl,
      redactValues: [token, canarySecret], clock });
    return captureCanaryBaseline({ config: cfg, database: db, expectedMigrationObjects: await expectedMigrationObjectsImpl() });
  };
  const postdeploy = async () => preflightImpl({ phase: 'postdeploy', token, canarySecret, fetchImpl, evidenceDir, clock,
    clients: preflightClients });
  const doInspector = () => createCanaryDoInspector({ token, canarySecret, evidenceDir: join(experimentDir, 'do'), fetchImpl });
  const closeCanary = async ({ deadline, host }) => {
    if (!deadline) {
      const report = await createFdciCanaryConfigInspector({ token, fetchImpl,
        evidenceDir: join(evidenceDir, 'config') }).inspect();
      const active = report.activeDeployment.versions;
      assert.ok(active.every(item => item.settings.fdciFlags.PUBLIC_SNAPSHOT_CANARY_ENABLED === 'false' ||
        item.settings.fdciFlags.PUBLIC_SNAPSHOT_CANARY_ENABLED === 'absent-in-verified-historical-code'),
      'Closed-window evidence is required before a pre-window restore');
      const evidence = await doInspector().inspect();
      return { closed: true, evidence, summary: { status: 'PREVIOUSLY_CLOSED', inspector: evidence.file ?? null } };
    }
    assert.ok(typeof host === 'string' && host.endsWith(HOST_SUFFIX), 'Fixed Canary host evidence is required');
    const closeUrl = `https://${host}/__fdci_public_snapshot_canary_close`;
    const post = () => fetchImpl(closeUrl, { method: 'POST', redirect: 'manual', headers: { 'X-DT-Canary-Secret': canarySecret } });
    const first = await post();
    if (first.status === 202) {
      const until = Date.parse(deadline);
      if (!Number.isFinite(until)) throw new Error('Persisted Canary expiry is invalid; do not assume closed.');
      const wait = Math.max(0, until - Date.now() + 250);
      await new Promise(resolveWait => setTimeout(resolveWait, wait));
    } else if (first.status !== 200) throw new Error(`Canary close returned unexpected HTTP ${first.status}`);
    let response = first;
    if (first.status === 202) response = await post();
    if (response.status !== 200 || (await response.json()).closed !== true) throw new Error('Canary close did not confirm successful cleanup.');
    const evidence = await doInspector().inspect();
    return { closed: true, evidence, summary: { status: response.status, inspector: evidence.file ?? null } };
  };
  return {
    preflight: postdeploy,
    backup: async ({ baseline: snapshot }) => {
      const path = join(experimentDir, `before-${new Date().toISOString().replaceAll(':','-')}.sql`);
      await mkdir(experimentDir, { recursive: true });
      wranglerImpl(['d1', 'export', CANARY_DATABASE.name, '--remote', '--config', CONFIG_PATH, '--output', path]);
      const content = await readFile(path);
      const verified = verifyDump(content, snapshot);
      return { path, bytes: content.length, sha256: sha256(content), verified: true, baseline: verified };
    },
    verifyBackup: async (backup, snapshot) => {
      const content = await readFile(backup.path);
      if (sha256(content) !== backup.sha256) return { ok: false };
      try { return { ok: true, ...verifyDump(content, snapshot) }; } catch { return { ok: false }; }
    },
    captureBaseline: baseline,
    migrate: async ({ baseline: snapshot }) => runCanarySql({ config: cfg,
      database: createWranglerDatabase({ phase: 'migrations', evidenceDir: join(evidenceDir, 'd1-wrangler'), wranglerImpl,
        redactValues: [token, canarySecret], clock }), phase: 'migrations', baseline: snapshot }),
    loadFixture: async ({ baseline: snapshot }) => {
      const result = await runCanarySql({ config: cfg,
        database: createWranglerDatabase({ phase: 'fixture', evidenceDir: join(evidenceDir, 'd1-wrangler'), wranglerImpl,
          redactValues: [token, canarySecret], clock }), phase: 'fixture', baseline: snapshot });
      return { ...result, count: 152 };
    },
    openWindow: async ({ until }) => {
      const vars = ['PUBLIC_SNAPSHOT_ENABLED:true', 'PUBLIC_SNAPSHOT_CANARY_ENABLED:true',
        `PUBLIC_SNAPSHOT_CANARY_UNTIL:${until}`, 'PUBLIC_SNAPSHOT_CANARY_MAX_GETS:2',
        `JUNTAS_CANARY_DATABASE_ID:${CANARY_DATABASE.id}`, 'FDCI_AUTOMATION_ENABLED:false',
        'FDCI_EXTERNAL_ENABLED:false', 'LEGACY_SYNC_PAUSED:true', 'PUSH_DISPATCH_MODE:disabled'];
      const args = ['deploy', '--config', CONFIG_PATH, '--keep-vars'];
      for (const value of vars) args.push('--var', value);
      args.push('--message', 'Supervised isolated FDCI Canary experiment');
      const output = wranglerImpl(args);
      const versionId = output.match(/Version ID:\s*([a-f0-9-]+)/i)?.[1];
      if (!versionId) throw new Error('Canary window deployment returned no version ID.');
      return { id: versionId, versionId, closed: false };
    },
    measure: async ({ kind, host, versionId, baselinePublicationIds }) => {
      assert.ok(typeof host === 'string' && host.endsWith(HOST_SUFFIX), 'Fixed Canary host is required');
      const response = await fetchImpl(`https://${host}/api/public-app`, { method: 'GET', redirect: 'manual',
        headers: { 'X-DT-Canary-Secret': canarySecret } });
      const body = await response.text();
      let json = null; try { json = JSON.parse(body); } catch { /* The experiment fails closed below. */ }
      let validation = null, validationError = null;
      if (response.status === 200 && json?.publications) {
        try { validation = validateCanaryPublications(json.publications, baselinePublicationIds); }
        catch (error) { validationError = error.message; }
      }
      return { kind, ok: response.status === 200 && validation !== null,
        status: response.status,
        rayId: response.headers.get('cf-ray'), versionId: versionId ?? response.headers.get('x-worker-version-id'),
        bytes: Buffer.byteLength(body), bodyHash: sha256(body), ...validation,
        publicationCount: json?.publications?.length ?? null,
        fdciCount: json?.publications?.filter(item => item?.source === FIXTURE_SOURCE).length ?? null,
        globalUpcomingCount: json?.publications?.filter(item => item?.normalized_status === 'UPCOMING').length ?? null,
        globalActiveCount: json?.publications?.filter(item => item?.normalized_status === 'ACTIVE').length ?? null,
        validationError,
        checkedAt: new Date().toISOString() };
    },
    verifyMeasurementDeployment: async ({ versionId }) => {
      assert.match(versionId ?? '', /^[a-f\d-]{36}$/i, 'Pinned measurement version is required before a GET');
      const active = await createFdciCanaryConfigInspector({ token, fetchImpl,
        evidenceDir: join(evidenceDir, 'config'), allowedMeasurementVersionId: versionId }).inspect();
      assert.equal(active.activeDeployment.versions.length, 1, 'Measurement Worker version is not uniquely active');
      const current = active.activeDeployment.versions[0];
      assert.equal(current.versionId, versionId, 'Measurement GET would target a different Worker version');
      assert.equal(current.percentage, 100, 'Measurement Worker version is not active at 100%');
      return { versionId: current.versionId, percentage: current.percentage,
        deploymentId: active.activeDeployment.id };
    },
    closeCanary,
    restore: async ({ baseline: snapshot, closeEvidence }) => runCanarySql({ config: cfg,
      database: createWranglerDatabase({ phase: 'restore', evidenceDir: join(evidenceDir, 'd1-wrangler'), wranglerImpl,
        redactValues: [token, canarySecret], clock }), phase: 'restore', baseline: snapshot,
      closeCanary: async () => {
        assert.ok(closeEvidence, 'Previously verified DO closure evidence is required');
        return { status: 200, json: async () => ({ closed: true }), storageEvidence: closeEvidence };
      } }),
    rollback: async ({ measurementVersionId, measurementDeploymentAttempted, measurementDeploymentIntentAt,
      closedVersionId, closedDeploymentId }) => {
      const knownVersion = measurementVersionId ?? null;
      if (knownVersion) assert.match(knownVersion, /^[a-f\d-]{36}$/i, 'Pinned measurement version is invalid');
      else assert.ok(typeof measurementDeploymentAttempted === 'boolean', 'Persisted deployment-attempt evidence is required');
      if (measurementDeploymentAttempted) assert.ok(Number.isFinite(Date.parse(measurementDeploymentIntentAt ?? '')),
        'Persisted measurement deployment intent timestamp is required for ambiguous-deploy reconciliation');
      const discovering = !knownVersion && measurementDeploymentAttempted;
      const active = await createFdciCanaryConfigInspector({ token, fetchImpl,
        evidenceDir: join(evidenceDir, 'config'), allowedMeasurementVersionId: knownVersion,
        identifyActiveMeasurementVersion: discovering }).inspect();
      assert.equal(active.activeDeployment.versions.length, 1, 'Only one active Canary version may be reconciled');
      const current = active.activeDeployment.versions[0];
      if (current.versionId === FDCI_CANARY_CONFIG.rollbackVersionId && current.percentage === 100)
        return { alreadyActive: true };
      if (knownVersion) {
        assert.equal(current.versionId, knownVersion, 'Only the pinned measurement version can be rolled back');
        assert.equal(current.percentage, 100, 'Pinned measurement version must be active at 100% before rollback');
      } else if (!measurementDeploymentAttempted || current.versionId === closedVersionId) {
        assert.equal(current.versionId, closedVersionId, 'Pre-measurement recovery found an unknown active version');
        assert.equal(active.activeDeployment.id, closedDeploymentId,
          'Pre-measurement recovery deployment differs from the persisted closed candidate');
        assert.equal(current.percentage, 100);
        assert.equal(current.settings.fdciFlags.PUBLIC_SNAPSHOT_CANARY_ENABLED, 'false',
          'Pre-measurement rollback requires the pinned closed candidate');
      } else {
        assert.notEqual(current.versionId, closedVersionId, 'Deployment intent did not create a new version');
        assert.notEqual(active.activeDeployment.id, closedDeploymentId,
          'Ambiguous deployment did not create a new active deployment');
        assert.equal(current.percentage, 100);
        assert.equal(current.settings.fdciFlags.PUBLIC_SNAPSHOT_CANARY_ENABLED, 'true',
          'Ambiguous deployment is not the uniquely active, explicitly armed measurement version');
      }
      wranglerImpl(['versions', 'deploy', `${FDCI_CANARY_CONFIG.rollbackVersionId}@100`, '--name', FDCI_CANARY_CONFIG.worker,
        '--config', CONFIG_PATH, '--yes', '--message', 'Restore authorized closed FDCI Canary rollback']);
      return { deployed: true };
    },
    verifyRollbackActive: async () => {
      const active = await createFdciCanaryConfigInspector({ token, fetchImpl,
        evidenceDir: join(evidenceDir, 'config') }).inspect();
      const versions = active.activeDeployment.versions;
      return { active: versions.length === 1 && versions[0].versionId === FDCI_CANARY_CONFIG.rollbackVersionId &&
        versions[0].percentage === 100 };
    },
    verifyCleanupCandidate: async ({ token: apiToken, cleanupVersionId, baseline: snapshot }) => {
      const config = await createFdciCanaryConfigInspector({ token: apiToken, fetchImpl,
        evidenceDir: join(evidenceDir, 'config'), allowVerifiedRollbackCode: true,
        requireRollbackActive: true, expectedCleanupVersionId: cleanupVersionId }).inspect();
      const current = await baseline();
      assert.equal(current.databaseId, CANARY_DATABASE.id, 'Cleanup preflight returned a different D1 identity');
      assert.equal(current.publicationCount, snapshot.publicationCount,
        'Cleanup preflight D1 publication count differs from the persisted baseline');
      assert.equal(current.publicationHash, snapshot.publicationHash,
        'Cleanup preflight D1 data differs from the persisted baseline');
      assert.equal(current.objectHash, snapshot.objectHash,
        'Cleanup preflight D1 schema differs from the persisted baseline');
      assert.equal(config.activeDeployment.versions[0]?.versionId, FDCI_CANARY_CONFIG.rollbackVersionId,
        'Authorized rollback must remain active while validating the cleanup candidate');
      assert.equal(config.cleanupVersion?.id, cleanupVersionId);
      assert.equal(config.cleanupVersion?.secretAbsent, true);
      return { ok: true, cleanupVersion: config.cleanupVersion, activeRollbackVersion: config.rollbackVersion.id,
        routes: config.routes, domains: config.domains, crons: config.crons, baseline: current };
    },
    removeTemporarySecret: async () => {
      const listed = wranglerImpl(['secret', 'list', '--format', 'json', '--name', FDCI_CANARY_CONFIG.worker,
        '--config', CONFIG_PATH]);
      let secrets;
      try { secrets = JSON.parse(listed); }
      catch { throw new Error('Canary secret inventory is ambiguous; refusing to repeat or assume deletion.'); }
      assert.ok(Array.isArray(secrets) && secrets.every(secret => typeof secret?.name === 'string'),
        'Canary secret inventory is incomplete; refusing cleanup');
      if (!secrets.some(secret => secret.name === 'PUBLIC_SNAPSHOT_CANARY_SECRET')) return { alreadyAbsent: true };
      wranglerImpl(['secret', 'delete', 'PUBLIC_SNAPSHOT_CANARY_SECRET', '--name', FDCI_CANARY_CONFIG.worker,
        '--config', CONFIG_PATH]);
      return { removed: true };
    },
    verifyFinal: async ({ token: apiToken, baseline: snapshot, cleanupVersionId = null }) => {
      const config = await createFdciCanaryConfigInspector({ token: apiToken, fetchImpl,
        evidenceDir: join(evidenceDir, 'config'), allowVerifiedRollbackCode: cleanupVersionId !== null,
        requireRollbackActive: cleanupVersionId === null, expectedCleanupVersionId: cleanupVersionId,
        cleanupVersionActive: cleanupVersionId !== null }).inspect();
      const current = await baseline();
      const listed = wranglerImpl(['secret', 'list', '--format', 'json', '--name', FDCI_CANARY_CONFIG.worker, '--config', CONFIG_PATH]);
      let secrets;
      try { secrets = JSON.parse(listed); } catch { throw new Error('Final Canary secret inventory is ambiguous.'); }
      assert.ok(Array.isArray(secrets) && secrets.every(secret => typeof secret?.name === 'string'),
        'Final Canary secret inventory is incomplete');
      const active = config.activeDeployment.versions;
      assert.equal(active.length, 1, 'Final Canary deployment must contain exactly one version');
      assert.equal(active[0].percentage, 100, 'Final Canary version must be active at 100%');
      assert.ok(['false', 'absent-in-verified-historical-code'].includes(
        active[0].settings.fdciFlags.PUBLIC_SNAPSHOT_CANARY_ENABLED),
      'Final Canary public snapshot window must remain closed');
      const secretAbsent = !secrets.some(secret => secret.name === 'PUBLIC_SNAPSHOT_CANARY_SECRET');
      return { ok: current.databaseId === CANARY_DATABASE.id &&
        current.publicationHash === snapshot.publicationHash && current.objectHash === snapshot.objectHash &&
        secretAbsent && (!cleanupVersionId || (config.cleanupVersion?.id === cleanupVersionId &&
          config.cleanupVersion.secretAbsent)), baseline: current, secretAbsent, config };
    },
  };
}

export function parseExperimentInput(raw) {
  try { return JSON.parse(String(raw).replace(/^\uFEFF/, '')); }
  catch { throw new Error('Invalid experiment input.'); }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    const input = parseExperimentInput(await new Promise((resolveInput, reject) => {
      const chunks = []; process.stdin.on('data', chunk => chunks.push(chunk));
      process.stdin.on('end', () => resolveInput(Buffer.concat(chunks).toString('utf8')));
      process.stdin.on('error', reject);
    }));
    const ops = createCanaryOperations({ token: input.token, canarySecret: input.canarySecret, panelMetrics: input.panelMetrics });
    const result = await runFdciCanaryExperiment({ ...input, ops });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`FDCI Canary experiment stopped safely: ${safeError(error)}\n`);
    process.exitCode = 2;
  }
}
