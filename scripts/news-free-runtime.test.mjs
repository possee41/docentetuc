import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import legacy from '../workers/source-import-gateway.mjs';
import slim from '../workers/news-only-gateway.mjs';
import { NEWS_SOURCES } from '../lib/news-discovery.ts';

const secret = 'local_news_free_runtime_secret_1234567890';
const dbName = 'docentetuc-db';
const dbId = 'baaf5886-0123-4948-96da-aa7106424549';
const feed = NEWS_SOURCES[0];
const article = {
  feedKey: feed.key,
  url: `https://${feed.host}/free-runtime-equivalence`,
  title: 'Equivalence candidate',
  fingerprint: 'a'.repeat(64),
  publishedAt: '2026-11-08T12:00:00.000Z',
  updatedAt: '2026-11-08T12:00:00.000Z',
};

// Minimal in-memory D1: enough to run identity, lease and the real News receiver
// without SQLite. It counts executed statements and rows so both gateways can be
// compared on the same scenario.
function makeDb({ lease = null, auto = 0 } = {}) {
  const state = { lease: lease && { ...lease }, newsQuota: null, queries: 0, rowsRead: 0, rowsWritten: 0,
    identity: { database_name: dbName, database_id: dbId, auto_publish_enabled: auto } };
  const skeleton = (sql) => {
    let args = [];
    const flat = sql.replace(/\s+/g, ' ').trim();
    const statement = {
      bind(...values) { args = values; return statement; },
      async first() {
        state.queries++;
        if (flat.includes('FROM import_gateway_identity')) {
          if (!state.identity) return null;
          state.rowsRead++; return { ...state.identity };
        }
        if (flat.includes('FROM import_gate_lease WHERE id=1')) {
          if (!state.lease) return null;
          state.rowsRead++; return { ...state.lease };
        }
        if (flat.includes('INSERT INTO news_sync_status')) {
          const [stamp, , day, amount] = args;
          const previous = state.newsQuota?.day === day ? state.newsQuota.attempts : 0;
          if (previous + amount > 10) return null;
          state.newsQuota = { day, attempts: previous + amount, stamp };
          state.rowsWritten++;
          return { daily_candidate_attempts: previous + amount };
        }
        return null;
      },
      async all() { state.queries++; return { results: [] }; },
      async run() {
        state.queries++;
        if (flat.startsWith('DELETE FROM import_gate_lease')) {
          const [source, owner] = args;
          if (state.lease?.source === source && state.lease?.opened_by === owner) {
            state.lease = null; state.rowsWritten++; return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
        if (flat.startsWith('INSERT INTO import_gate_lease')) {
          const [source, expiresAt, openedAt, owner] = args;
          if (!state.lease || Date.parse(state.lease.expires_at) <= Date.parse(openedAt)) {
            state.lease = { source, expires_at: expiresAt, opened_at: openedAt, opened_by: owner };
            state.rowsWritten++; return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
        state.rowsWritten++; return { meta: { changes: 1 } };
      },
    };
    return statement;
  };
  return { state, database: {
    prepare: (sql) => skeleton(String(sql)),
    async batch(statements) { state.queries += statements.length; state.rowsWritten += statements.length; },
  } };
}

const env = (database, overrides = {}) => ({
  DB: database,
  NEWS_IMPORT_SECRET: secret,
  IMPORT_DATABASE_NAME: dbName,
  IMPORT_DATABASE_ID: dbId,
  IMPORT_GATE_ENABLED: 'false',
  IMPORT_GATE_LEASE_REQUIRED: 'true',
  IMPORT_GATE_ALLOWED_SOURCE: 'news',
  ...overrides,
});

const request = (path, { method = 'GET', body, headers = {} } = {}) => new Request('https://local.test' + path, {
  method,
  headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
  ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
});

const bearer = (token = secret) => ({ Authorization: `Bearer ${token}` });
const gate = (body, token) => ({ method: 'POST', body, headers: bearer(token) });
const importBody = { articles: [article], maxCandidates: 1 };

async function call(gateway, path, init, environment) {
  const response = await gateway.fetch(request(path, init), environment);
  const body = await response.json().catch(() => null);
  return { status: response.status, error: body?.error ?? null, body };
}

// The same ordered scenario is applied to the original shared gateway and to the
// News-only gate. Any divergence fails the test.
async function flow(gateway) {
  const { database, state } = makeDb();
  const environment = env(database);
  const steps = [];
  const step = async (name, path, init, expectedStatus, expectedError, envOverride) => {
    const result = await call(gateway, path, init, envOverride || environment);
    assert.equal(result.status, expectedStatus, `${name}: status ${result.status}`);
    assert.equal(result.error, expectedError, `${name}: error ${result.error}`);
    steps.push({ name, ...result });
    return result;
  };

  await step('identity without auth', '/api/internal/import-identity?source=news', {}, 401, 'UNAUTHORIZED');
  assert.equal(state.queries, 0, 'authentication must fail before any D1 read');
  await step('identity wrong token', '/api/internal/import-identity?source=news', { headers: bearer('b'.repeat(40)) }, 401, 'UNAUTHORIZED');
  await step('identity ok', '/api/internal/import-identity?source=news', { headers: bearer() }, 200, null);
  await step('identity foreign source', '/api/internal/import-identity?source=sime', { headers: bearer() }, 503, 'IMPORT_DISABLED');
  // TTL bounds are enforced by the News wrappers and by the News-only gate; they
  // are asserted separately because the original core clamps 601 to 600.
  await step('gate invalid owner', '/api/internal/import-gate', gate({ source: 'news', action: 'open', ttlSeconds: 60, owner: 'bad owner!' }), 400, 'GATE_OWNER_INVALID');
  await step('gate foreign source', '/api/internal/import-gate', gate({ source: 'sime', action: 'open', ttlSeconds: 60, owner: 'run-1' }), 503, 'IMPORT_DISABLED');
  await step('gate GET', '/api/internal/import-gate', {}, 405, 'METHOD_NOT_ALLOWED');
  await step('gate non-json', '/api/internal/import-gate', { method: 'POST', body: 'x', headers: { ...bearer(), 'Content-Type': 'text/plain' } }, 415, 'GATE_JSON_REQUIRED');
  await step('gate too large', '/api/internal/import-gate', { method: 'POST', body: '{}', headers: { ...bearer(), 'Content-Length': '2048' } }, 413, 'GATE_REQUEST_TOO_LARGE');
  await step('import without lease', '/api/internal/news-discovery', gate(importBody), 503, 'IMPORT_DISABLED');
  await step('open lease', '/api/internal/import-gate', gate({ source: 'news', action: 'open', ttlSeconds: 600, owner: 'run-1' }), 200, null);
  await step('open is idempotent', '/api/internal/import-gate', gate({ source: 'news', action: 'open', ttlSeconds: 600, owner: 'run-1' }), 200, null);
  await step('import without owner', '/api/internal/news-discovery', { method: 'POST', body: importBody, headers: bearer() }, 409, 'GATE_OWNER_MISMATCH');
  await step('import wrong owner', '/api/internal/news-discovery', { method: 'POST', body: importBody, headers: { ...bearer(), 'X-Import-Gate-Owner': 'run-2' } }, 409, 'GATE_OWNER_MISMATCH');
  const imported = await step('import ok', '/api/internal/news-discovery', { method: 'POST', body: importBody, headers: { ...bearer(), 'X-Import-Gate-Owner': 'run-1' } }, 200, null);
  assert.equal(imported.body.status, 'OK');
  assert.equal(imported.body.autoPublish, false);
  assert.equal(imported.body.notifications, false);
  assert.equal(imported.body.totalReceived, 1);
  await step('status ok', '/api/internal/news-discovery', { method: 'POST',
    body: { mode: 'status', observedAt: new Date().toISOString(), status: 'success', sources: [], pendingCandidates: 0 },
    headers: { ...bearer(), 'X-Import-Gate-Owner': 'run-1' } }, 200, null);
  await step('close wrong owner', '/api/internal/import-gate', gate({ source: 'news', action: 'close', owner: 'run-2' }), 409, 'GATE_BUSY');
  await step('close ok', '/api/internal/import-gate', gate({ source: 'news', action: 'close', owner: 'run-1' }), 200, null);
  await step('import after close', '/api/internal/news-discovery', { method: 'POST', body: importBody, headers: { ...bearer(), 'X-Import-Gate-Owner': 'run-1' } }, 503, 'IMPORT_DISABLED');

  return { steps, counters: { queries: state.queries, rowsRead: state.rowsRead, rowsWritten: state.rowsWritten } };
}

test('News-only gate is functionally equivalent to the original shared gate', async () => {
  const original = await flow(legacy);
  const newsOnly = await flow(slim);
  assert.deepEqual(newsOnly.steps.map(({ name, status, error }) => ({ name, status, error })),
    original.steps.map(({ name, status, error }) => ({ name, status, error })));
  assert.deepEqual(newsOnly.counters, original.counters);
  assert(newsOnly.counters.queries > 0 && newsOnly.counters.rowsWritten > 0);
});

test('News Worker stops at ten reserved candidate attempts and rejects quota failures before importing', async () => {
  const { database, state } = makeDb();
  const environment = env(database);
  await call(slim, '/api/internal/import-gate', gate({ source: 'news', action: 'open', ttlSeconds: 600, owner: 'quota-1' }), environment);
  const init = { method: 'POST', body: importBody, headers: { ...bearer(), 'X-Import-Gate-Owner': 'quota-1' } };
  for (let index = 0; index < 10; index++) assert.equal((await call(slim, '/api/internal/news-discovery', init, environment)).status, 200);
  const denied = await call(slim, '/api/internal/news-discovery', init, environment);
  assert.equal(denied.status, 429);
  assert.equal(denied.error, 'NEWS_DAILY_QUOTA');
  assert.equal(state.newsQuota.attempts, 10);
});

test('News-only gate keeps the original fail-closed conditions', async () => {
  const scenarios = [
    ['missing DB', env(undefined), '/api/internal/import-identity?source=news', { headers: bearer() }],
    ['lease mode disabled', env(makeDb().database, { IMPORT_GATE_LEASE_REQUIRED: 'false' }), '/api/internal/import-identity?source=news', { headers: bearer() }],
    ['foreign allowed source', env(makeDb().database, { IMPORT_GATE_ALLOWED_SOURCE: 'sime' }), '/api/internal/import-identity?source=news', { headers: bearer() }],
  ];
  for (const [name, environment, path, init] of scenarios) {
    const result = await call(slim, path, init, environment);
    assert.equal(result.status, 503, name);
    assert.equal(result.error, 'IMPORT_DISABLED', name);
  }
  const wrongDatabase = await call(slim, '/api/internal/import-identity?source=news', { headers: bearer() },
    env(makeDb().database, { IMPORT_DATABASE_ID: '853e2f5d-89b1-46a3-9c1c-5cbd46784756' }));
  assert.equal(wrongDatabase.status, 503);
  assert.equal(wrongDatabase.error, 'DATABASE_IDENTITY_MISMATCH');
  const identityError = await call(slim, '/api/internal/import-identity?source=news', { headers: bearer() },
    env({ prepare() { throw Error('D1_DOWN'); } }));
  assert.equal(identityError.status, 503);
  assert.equal(identityError.error, 'DATABASE_IDENTITY_UNAVAILABLE');
});

test('News-only gate rejects an expired or foreign lease before any write', async () => {
  const expired = makeDb({ lease: { source: 'news', expires_at: new Date(Date.now() - 1000).toISOString(),
    opened_at: new Date(Date.now() - 2000).toISOString(), opened_by: 'run-1' } });
  const expiredResult = await call(slim, '/api/internal/news-discovery',
    { method: 'POST', body: importBody, headers: { ...bearer(), 'X-Import-Gate-Owner': 'run-1' } }, env(expired.database));
  assert.equal(expiredResult.status, 503);
  assert.equal(expiredResult.error, 'IMPORT_DISABLED');
  assert.equal(expired.state.rowsWritten, 0);

  const foreign = makeDb({ lease: { source: 'sime', expires_at: new Date(Date.now() + 600000).toISOString(),
    opened_at: new Date().toISOString(), opened_by: 'run-1' } });
  const foreignResult = await call(slim, '/api/internal/news-discovery',
    { method: 'POST', body: importBody, headers: { ...bearer(), 'X-Import-Gate-Owner': 'run-1' } }, env(foreign.database));
  assert.equal(foreignResult.status, 503);
  assert.equal(foreignResult.error, 'IMPORT_DISABLED');
  assert.equal(foreign.state.rowsWritten, 0);
});

test('News-only gate enforces the 60-600 second lease window', async () => {
  for (const ttlSeconds of [601, 900, 59, 0]) {
    const { database } = makeDb();
    const result = await call(slim, '/api/internal/import-gate',
      gate({ source: 'news', action: 'open', ttlSeconds, owner: 'run-1' }), env(database));
    assert.equal(result.status, 400, `ttl ${ttlSeconds}`);
    assert.equal(result.error, 'GATE_REQUEST_INVALID', `ttl ${ttlSeconds}`);
  }
  const { database, state } = makeDb();
  const opened = await call(slim, '/api/internal/import-gate',
    gate({ source: 'news', action: 'open', ttlSeconds: 600, owner: 'run-1' }), env(database));
  assert.equal(opened.status, 200);
  const window = Date.parse(state.lease.expires_at) - Date.parse(state.lease.opened_at);
  assert.equal(window, 600000);
});

test('News-only gate forwards the automation switch and publishes an eligible article', async () => {
  const { database } = makeDb({ auto: 1 });
  const environment = env(database);
  const open = await call(slim, '/api/internal/import-gate',
    gate({ source: 'news', action: 'open', ttlSeconds: 60, owner: 'auto-1' }), environment);
  assert.equal(open.status, 200);
  const stamp = new Date().toISOString();
  const fresh = { feedKey: feed.key, url: `https://${feed.host}/free-runtime-auto-${Date.now()}`,
    title: 'Materiales educativos para escuelas tucumanas', fingerprint: 'c'.repeat(64),
    summary: 'La fuente describe materiales pedagógicos distribuidos para apoyar las clases de las escuelas de Tucumán.',
    publishedAt: stamp, updatedAt: stamp };
  const imported = await call(slim, '/api/internal/news-discovery', { method: 'POST',
    headers: { ...bearer(), 'X-Import-Gate-Owner': 'auto-1' },
    body: JSON.stringify({ articles: [fresh], maxCandidates: 1 }) }, environment);
  assert.equal(imported.status, 200);
  assert.equal(imported.body.autoPublish, true);
  assert.equal(imported.body.result.created, 1);
  assert.equal(imported.body.result.published, 1);
  assert.equal(imported.body.notifications, false);
});

test('News-only dependency graph excludes every foreign source runtime', () => {
  const source = readFileSync(new URL('../workers/news-only-gateway.mjs', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/^import .* from '([^']+)'/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ['./news-source-receiver.mjs']);
  // Ignore comments: the header intentionally names the excluded modules.
  const code = source.replace(/^\s*\/\/.*$/gm, '');
  for (const forbidden of ['public-source', 'source-import-gateway', 'checkpoint', 'next/', 'react', 'vinext'])
    assert.doesNotMatch(code, new RegExp(forbidden, 'i'), forbidden);
  const production = readFileSync(new URL('../workers/news-production-gateway.mjs', import.meta.url), 'utf8');
  const canary = readFileSync(new URL('../workers/news-canary-gateway.mjs', import.meta.url), 'utf8');
  assert.match(production, /from '\.\/news-only-gateway\.mjs'/);
  assert.doesNotMatch(production, /source-import-gateway/);
  assert.match(canary, /from '\.\/news-only-gateway\.mjs'/);
  assert.doesNotMatch(canary, /source-import-gateway/);
  for (const file of ['wrangler.news-production.json', 'wrangler.news-canary.json']) {
    const config = JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
    assert.match(config.main, /^workers\/news-(production|canary)-gateway\.mjs$/);
  }
});
