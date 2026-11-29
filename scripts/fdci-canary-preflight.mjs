import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createFdciCanaryConfigInspector, FDCI_CANARY_CONFIG } from './fdci-canary-config-inspector.mjs';
import { createFdciCanaryQuotaInspector, FDCI_CANARY_BUDGET } from './fdci-canary-quota-inspector.mjs';
import { createCanaryDoInspector } from './public-snapshot-canary-do-inspector.mjs';
import { captureCanaryBaseline, canaryMigrationStatements, splitSql } from './public-snapshot-canary-db.mjs';
import { createCanaryD1RestAdapter } from './public-snapshot-canary-d1-rest.mjs';

const require = createRequire(import.meta.url);
const EVIDENCE_DIR = resolve('.wrangler/fdci-preflight-evidence');

async function expectedMigrationObjects() {
  const { Miniflare } = require('../node_modules/.pnpm/miniflare@4.20260515.0/node_modules/miniflare');
  const mf = new Miniflare({ modules: true, script: 'export default {fetch(){return new Response("local")}}',
    d1Databases: ['DB'], d1Persist: false });
  try {
    const db = await mf.getD1Database('DB');
    const run = async sql => {
      const result = await db.prepare(sql).run();
      assert.equal(result.success, true, `Local migration setup failed: ${sql}`);
    };
    for (const sql of splitSql(await (await import('node:fs/promises')).readFile('lib/fixtures/juntas-production-schema-20261121.sql', 'utf8'))) await run(sql);
    for (const sql of canaryMigrationStatements()) await run(sql);
    return (await db.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name IN ('fdci_import_checkpoint','public_snapshot_revision','public_snapshot_pub_insert','public_snapshot_pub_update','public_snapshot_pub_delete','public_snapshot_sync_insert','public_snapshot_sync_update','public_snapshot_sync_delete') ORDER BY type,name").all()).results;
  } finally { await mf.dispose(); }
}

function verdict({ phase, config, baseline, doInventory, quota }) {
  const approved = [], rejected = [], manual = [], pending = [];
  for (const [label, result] of [['configuración efectiva', config], ['baseline D1', baseline],
    ...(phase === 'postdeploy' ? [['identidad e inventario DO', doInventory]] : [])]) {
    if (result?.ok) approved.push(label); else if (result?.error) rejected.push(`${label}: ${result.error}`);
    else pending.push(label);
  }
  if (quota?.ok) {
    const required = quota.value?.requiredManual ?? [];
    manual.push(...(required.length ? required : ['Cuotas facturables y margen del panel Cloudflare']))
  } else if (quota?.error) manual.push(`Métricas/cuotas indeterminadas: ${quota.error}`);
  else manual.push('Cuotas reales y margen disponible aún sin verificar');
  if (phase === 'predeploy') pending.push('Identidad runtime y mapeo del objeto DO (solo disponible tras despliegue cerrado)');
  const closedDeployReady = phase === 'predeploy' && approved.length === 2 && rejected.length === 0;
  return Object.freeze({ phase, approved, rejected, manualConfirmation: [...new Set(manual)], pending,
    closedCanaryDeployment: phase === 'postdeploy' ? 'NO_APLICA_DESPLIEGUE_YA_REALIZADO'
      : closedDeployReady ? 'APTO_PARA_AUTORIZACION_SEPARADA' : 'NO_APTO',
    d1WriteReadiness: 'BLOQUEADO_EJECUTOR_SOLO_LECTURA',
    writesPerformed: false, measurementsPerformed: false,
    note: 'Este ejecutor es de solo lectura. El despliegue cerrado, las escrituras D1, GET de medición, cierre y rollback requieren autorizaciones separadas.' });
}

function postdeployDiagnosticBudget(quota, now) {
  const report = quota?.ok ? quota.value : null;
  const metrics = report?.metrics;
  const workerHeadroom = metrics?.workersRequests?.margin;
  const d1Headroom = metrics?.d1RowsRead?.margin ?? metrics?.d1RowsRead?.marginLowerBound;
  const timestamp = Date.parse(report?.timestamp ?? '');
  const fresh = Number.isFinite(timestamp) && timestamp <= now.getTime() && now.getTime() - timestamp <= 5 * 60_000;
  const ok = fresh && Number.isFinite(workerHeadroom) && workerHeadroom >= 1 &&
    Number.isFinite(d1Headroom) && d1Headroom >= 1 &&
    metrics.workersRequests.status !== 'NO_APTO' && metrics.d1RowsRead.status !== 'NO_APTO';
  return Object.freeze({ ok, status: ok ? 'APTO_PARA_DIAGNOSTICO_LIMITADO' : 'NO_APTO', fresh,
    additionalWorkerRequests: 1, workerHeadroomAfterFullPlan: workerHeadroom ?? null,
    additionalD1RowsRead: 1, d1RowsReadHeadroomAfterFullPlan: d1Headroom ?? null,
    durableObjectInvocations: 0,
    reason: ok ? null : 'Fresh quota evidence does not leave one Worker request and one D1 read beyond the full plan, reserves, and safety margin.' });
}

export async function runFdciPreflight({ phase, token, canarySecret, fetchImpl = globalThis.fetch,
  evidenceDir = EVIDENCE_DIR, clock = () => new Date(), clients = null }) {
  assert.ok(['predeploy', 'postdeploy'].includes(phase), 'Phase must be predeploy or postdeploy');
  assert.equal(typeof token, 'string'); assert.ok(token.length > 0 && !/[\r\n]/.test(token));
  assert.equal(typeof fetchImpl, 'function');
  if (phase === 'postdeploy') {
    assert.equal(typeof canarySecret, 'string', 'Postdeploy phase requires the temporary Canary diagnostic secret');
    assert.ok(canarySecret.length > 0 && !/[\r\n]/.test(canarySecret));
  }
  await mkdir(evidenceDir, { recursive: true });
  const run = async (label, fn) => {
    try { return { ok: true, value: await fn() }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  };
  const config = await run('config', async () => {
    const value = await (clients?.config ?? createFdciCanaryConfigInspector({ token, fetchImpl,
      evidenceDir: join(evidenceDir, 'config'), requireRollbackActive: phase === 'predeploy' })).inspect();
    if (phase === 'predeploy') assert.deepEqual(value.activeDeployment?.versions?.map(({ versionId, percentage }) => ({
      version_id: versionId, percentage,
    })), [{ version_id: FDCI_CANARY_CONFIG.rollbackVersionId, percentage: 100 }],
    'Predeploy requires the authorized rollback version at 100%');
    return value;
  });
  const baseline = await run('baseline', async () => {
    const database = clients?.database ?? createCanaryD1RestAdapter({ token, phase: 'baseline', fetchImpl, evidenceDir: join(evidenceDir, 'd1') });
    const configValue = { name: 'docentetuc-web-juntas-canary-1-2',
      d1_databases: [{ binding: 'DB', database_name: 'docentetuc-sources-canary-1-2', database_id: '0979f2c2-0e96-4b5c-811b-adcccc2dbd6d' }],
      vars: { JUNTAS_CANARY_DATABASE_ID: '0979f2c2-0e96-4b5c-811b-adcccc2dbd6d' } };
    const value = await captureCanaryBaseline({ config: configValue, database,
      expectedMigrationObjects: clients?.expectedMigrationObjects ?? await expectedMigrationObjects() });
    const file = join(evidenceDir, `d1-baseline-${clock().toISOString().replaceAll(':','-')}-${randomUUID()}.json`);
    await writeFile(file, JSON.stringify(value), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return { ...value, evidenceFile: file };
  });
  const quota = await run('quota', () => (clients?.quota ?? createFdciCanaryQuotaInspector({ token, fetchImpl,
    evidenceDir: join(evidenceDir, 'quota'), clock })).inspect());
  let doInventory = null;
  const diagnosticBudget = phase === 'postdeploy' ? postdeployDiagnosticBudget(quota, clock()) : null;
  if (phase === 'postdeploy') doInventory = await run('do', async () => {
    if (!diagnosticBudget.ok) throw new Error(diagnosticBudget.reason);
    return (clients?.do ?? createCanaryDoInspector({ token, canarySecret, fetchImpl,
      evidenceDir: join(evidenceDir, 'do') })).inspect();
  });
  const result = verdict({ phase, config, baseline, doInventory, quota });
  const safeResult = { timestamp: clock().toISOString(), result,
    evidence: { config: config.ok ? 'config/' : null, d1Baseline: baseline.value?.evidenceFile ?? null,
      d1Responses: 'd1/cloudflare-d1-responses.jsonl', quota: quota.ok ? 'quota/' : null,
      durableObjects: doInventory?.ok ? 'do/' : null },
    budget: FDCI_CANARY_BUDGET, limitedDiagnosticBudget: diagnosticBudget,
    quotaReport: quota.ok ? quota.value : null,
    failures: { config: config.error ?? null, baseline: baseline.error ?? null,
      quota: quota.error ?? null, do: doInventory?.error ?? null } };
  const report = join(evidenceDir, `preflight-${phase}-${clock().toISOString().replaceAll(':','-')}-${randomUUID()}.json`);
  await writeFile(report, JSON.stringify(safeResult, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  // Keep structured component results available to local orchestration callers.
  // The persisted report and CLI output remain the redacted summary above.
  return { ...safeResult, reportFile: report, checks: { config, baseline, doInventory, quota } };
}

export function parseFdciPreflightInput(raw) {
  const withoutBom = String(raw).replace(/^\uFEFF/, '');
  try { return JSON.parse(withoutBom); }
  catch { throw new Error('Invalid preflight input JSON.'); }
}

async function protocolSelfTest(input) {
  if (input.phase !== 'protocol-test' || input.token !== 'fdci-synthetic-protocol-token')
    throw new Error('Preflight protocol self-test payload mismatch.');
  const simulatedFetch = async (url, options) => {
    if (url !== 'https://fdci-preflight.invalid/protocol' ||
        new Headers(options.headers).get('authorization') !== `Bearer ${input.token}`)
      throw new Error('Preflight protocol self-test transport mismatch.');
    return new Response('{"success":true}', { status: 200 });
  };
  const response = await simulatedFetch('https://fdci-preflight.invalid/protocol', {
    method: 'GET', headers: { authorization: `Bearer ${input.token}` },
  });
  if (response.status !== 200 || (await response.json()).success !== true)
    throw new Error('Preflight protocol self-test response mismatch.');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  try {
    const raw = Buffer.concat(chunks.map(chunk => Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'))).toString('utf8');
    const input = parseFdciPreflightInput(raw);
    if (process.argv.includes('--protocol-self-test')) {
      await protocolSelfTest(input);
      process.stdout.write('{"protocol":"ok"}\n');
      process.exitCode = 0;
    } else {
      const result = await runFdciPreflight(input);
      process.stdout.write(`${JSON.stringify({ result: result.result, reportFile: result.reportFile, failures: result.failures }, null, 2)}\n`);
      if (result.result.rejected.length) process.exitCode = 2;
    }
  } catch (error) {
    const message = error instanceof Error && error.message === 'Invalid preflight input JSON.'
      ? error.message : 'Preflight stopped safely.';
    process.stderr.write(`FDCI preflight stopped safely: ${message}\n`);
    process.exitCode = 2;
  }
}
