import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FDCI_CANARY_CONFIG as C } from './fdci-canary-config-inspector.mjs';
import { parseFdciPreflightInput, runFdciPreflight } from './fdci-canary-preflight.mjs';

const D1 = '0979f2c2-0e96-4b5c-811b-adcccc2dbd6d';
const names = ['fdci_import_checkpoint','public_snapshot_revision','public_snapshot_pub_insert','public_snapshot_pub_update',
  'public_snapshot_pub_delete','public_snapshot_sync_insert','public_snapshot_sync_update','public_snapshot_sync_delete'];
function fixtureClients({ configOk = true, identityMismatch = false, wrongActive = false,
  quotaManual = ['Native CPU and billable usage from Cloudflare panel'] } = {}) {
  let doCalls = 0;
  const database = { prepare(sql) {
    return {
      first: async () => sql.startsWith('SELECT database_name')
        ? { database_name: 'docentetuc-sources-canary-1-2', database_id: identityMismatch ? 'wrong-database' : D1 } : null,
      all: async () => ({ success: true, results: sql.includes('sqlite_master')
        ? [{ type: 'table', name: 'publications', sql: 'CREATE TABLE publications (id TEXT)' }]
        : [] }),
    };
  } };
  return {
    get doCalls() { return doCalls; },
    config: { inspect: async () => { if (!configOk) throw new Error('synthetic config mismatch'); return {
      worker: 'fixed-canary', activeDeployment: { versions: [{ versionId: wrongActive ? 'other-version' : C.rollbackVersionId, percentage: 100 }] },
    }; } },
    database,
    expectedMigrationObjects: names.map((name, index) => ({ type: index < 2 ? 'table' : 'trigger', name, sql: `CREATE ${index < 2 ? 'TABLE' : 'TRIGGER'} ${name}` })),
    quota: { inspect: async () => ({ timestamp: new Date().toISOString(), requiredManual: quotaManual, status: 'INDETERMINADO',
      metrics: { workersRequests: { status: 'APTO', margin: 1000 },
        d1RowsRead: { status: 'INDETERMINADO', marginLowerBound: 1000 } } }) },
    do: { inspect: async () => { doCalls++; return { hasStoredData: false, logicalIdMappingVerified: true }; } },
  };
}

async function withEvidence(callback) {
  const evidenceDir = await mkdtemp(join(tmpdir(), 'fdci-preflight-test-'));
  try { await callback(evidenceDir); } finally { await rm(evidenceDir, { recursive: true, force: true }); }
}

test('predeploy combines fixed config and read-only D1 baseline without requiring post-deploy DO identity', async () => withEvidence(async evidenceDir => {
  const clients = fixtureClients();
  const result = await runFdciPreflight({ phase: 'predeploy', token: 'simulated-token', evidenceDir, clients });
  assert.deepEqual(result.result.approved, ['configuración efectiva', 'baseline D1']);
  assert.equal(result.result.closedCanaryDeployment, 'APTO_PARA_AUTORIZACION_SEPARADA');
  assert.equal(result.result.d1WriteReadiness, 'BLOQUEADO_EJECUTOR_SOLO_LECTURA');
  assert.equal(result.result.writesPerformed, false);
  assert.equal(result.result.measurementsPerformed, false);
  assert.equal(clients.doCalls, 0);
  assert.deepEqual(result.result.manualConfirmation, ['Native CPU and billable usage from Cloudflare panel']);
  const report = JSON.parse(await readFile(result.reportFile, 'utf8'));
  assert.equal(JSON.stringify(report).includes('simulated-token'), false);
  assert.equal(report.evidence.d1Baseline.endsWith('.json'), true);
}));

test('a failed config or D1 baseline blocks the closed deploy and records the failure', async () => withEvidence(async evidenceDir => {
  const clients = fixtureClients({ configOk: false });
  const result = await runFdciPreflight({ phase: 'predeploy', token: 'simulated-token', evidenceDir, clients });
  assert.equal(result.result.closedCanaryDeployment, 'NO_APTO');
  assert.ok(result.result.rejected.some(item => item.startsWith('configuración efectiva:')));
  assert.equal(result.result.d1WriteReadiness, 'BLOQUEADO_EJECUTOR_SOLO_LECTURA');
  const wrongIdentity = await runFdciPreflight({ phase: 'predeploy', token: 'simulated-token', evidenceDir,
    clients: fixtureClients({ identityMismatch: true }) });
  assert.equal(wrongIdentity.result.closedCanaryDeployment, 'NO_APTO');
  assert.ok(wrongIdentity.result.rejected.some(item => item.startsWith('baseline D1:')));
  const wrongActive = await runFdciPreflight({ phase: 'predeploy', token: 'simulated-token', evidenceDir,
    clients: fixtureClients({ wrongActive: true }) });
  assert.equal(wrongActive.result.closedCanaryDeployment, 'NO_APTO');
  assert.ok(wrongActive.result.rejected.some(item => item.startsWith('configuración efectiva:')));
}));

test('postdeploy requires the temporary secret and checks runtime DO identity without granting write permission', async () => withEvidence(async evidenceDir => {
  const clients = fixtureClients({ quotaManual: [] });
  const result = await runFdciPreflight({ phase: 'postdeploy', token: 'simulated-token', canarySecret: 'closed-secret', evidenceDir, clients });
  assert.equal(clients.doCalls, 1, JSON.stringify({ budget: result.limitedDiagnosticBudget, failures: result.failures }));
  assert.deepEqual(result.result.approved, ['configuración efectiva', 'baseline D1', 'identidad e inventario DO']);
  assert.equal(result.result.closedCanaryDeployment, 'NO_APLICA_DESPLIEGUE_YA_REALIZADO');
  assert.equal(result.result.d1WriteReadiness, 'BLOQUEADO_EJECUTOR_SOLO_LECTURA');
  assert.equal(result.result.writesPerformed, false);
  assert.equal(result.result.measurementsPerformed, false);
  await assert.rejects(runFdciPreflight({ phase: 'postdeploy', token: 'simulated-token', evidenceDir, clients }), /temporary Canary diagnostic secret/);
}));

test('postdeploy blocks identity diagnostics unless fresh Worker and D1 headroom covers the limited check', async () => withEvidence(async evidenceDir => {
  const clients = fixtureClients();
  clients.quota.inspect = async () => ({ timestamp: new Date().toISOString(), status: 'INDETERMINADO',
    metrics: { workersRequests: { status: 'APTO', margin: 0 }, d1RowsRead: { status: 'INDETERMINADO', marginLowerBound: 1000 } } });
  const result = await runFdciPreflight({ phase: 'postdeploy', token: 'simulated-token', canarySecret: 'closed-secret', evidenceDir, clients });
  assert.equal(clients.doCalls, 0);
  assert.equal(result.limitedDiagnosticBudget.status, 'NO_APTO');
  assert.ok(result.result.rejected.some(item => item.includes('Fresh quota evidence')));
}));

test('rejects unknown phases and missing API tokens before constructing any client', async () => {
  await assert.rejects(runFdciPreflight({ phase: 'restore', token: 'synthetic' }), /predeploy or postdeploy/);
  await assert.rejects(runFdciPreflight({ phase: 'predeploy', token: '' }), /token/);
});

test('stdin parser accepts JSON with or without one leading BOM and sanitizes malformed JSON errors', () => {
  const valid = '{"phase":"predeploy","token":"synthetic-credential-that-must-not-leak"}';
  assert.deepEqual(parseFdciPreflightInput(valid), JSON.parse(valid));
  assert.deepEqual(parseFdciPreflightInput(`\uFEFF${valid}`), JSON.parse(valid));
  assert.throws(() => parseFdciPreflightInput('{"token":"secret-never-echo-this",'), error => {
    assert.equal(error.message, 'Invalid preflight input JSON.');
    assert.equal(error.message.includes('secret-never-echo-this'), false);
    return true;
  });
});

test('PowerShell wrapper configures BOM-less UTF-8 and provides a no-network protocol self-test', async () => {
  const script = await readFile(new URL('./fdci-canary-preflight.ps1', import.meta.url), 'utf8');
  assert.match(script, /\[System\.Text\.UTF8Encoding\]::new\(\$false\)/);
  assert.match(script, /StandardInput\.BaseStream/);
  assert.match(script, /GetBytes\(\$json/);
  assert.match(script, /--protocol-self-test/);
  assert.match(script, /fdci-synthetic-protocol-token/);
  assert.match(script, /fdci-canary-diagnostic-secret\.dpapi/);
  assert.match(script, /ConvertTo-SecureString/);
  assert.match(script, /Read-Host 'Cloudflare API token \(read only\)' -AsSecureString/);
});
