import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createDailyGitStore, initialDailyState, sealDailyState } from './daily-sync-state.mjs';
import { newsEnvironment, newsTarget, runDailyNews } from './news-via-receiver.mjs';
import { importNewsCandidates, NEWS_FEEDS } from '../lib/news-discovery.ts';
import gateway from '../workers/news-production-gateway.mjs';

const sha = 'a'.repeat(40);
const now = new Date('2026-11-08T12:00:00Z');
const canaryOrigin = 'https://docentetuc-news-canary-1-2.possee41.workers.dev';
const productionGatewayOrigin = 'https://docentetuc-news-production-1-2.possee41.workers.dev';
const canaryDb = { name: 'docentetuc-web-canary-1-2', id: '853e2f5d-89b1-46a3-9c1c-5cbd46784756' };
const productionDb = { name: 'docentetuc-db', id: 'baaf5886-0123-4948-96da-aa7106424549' };
const secret = 'local_news_production_secret_12345678901234567890';

const productionConfig = {
  DAILY_SOURCES_ENABLED: 'true',
  NEWS_DISCOVERY_ORIGIN: 'https://docentetuc.com.ar',
  NEWS_DISCOVERY_SECRET: secret,
  DAILY_PRODUCTION_APPROVED: 'true',
  NEWS_PRODUCTION_ENABLED: 'true',
  DAILY_APPROVED_SHA: sha,
  IMPORT_GATEWAY_TARGET: 'production',
  IMPORT_GATEWAY_ORIGIN: productionGatewayOrigin,
  IMPORT_GATEWAY_DATABASE_NAME: productionDb.name,
  IMPORT_GATEWAY_DATABASE_ID: productionDb.id,
  IMPORT_GATEWAY_PRODUCTION_ENABLED: 'true',
  IMPORT_GATEWAY_APPROVED_SHA: sha,
  GITHUB_RUN_ID: '123456',
  GITHUB_RUN_ATTEMPT: '1',
};
const canaryConfig = {
  ...productionConfig,
  NEWS_DISCOVERY_ORIGIN: canaryOrigin,
  IMPORT_GATEWAY_TARGET: 'canary',
  IMPORT_GATEWAY_ORIGIN: canaryOrigin,
  IMPORT_GATEWAY_DATABASE_NAME: canaryDb.name,
  IMPORT_GATEWAY_DATABASE_ID: canaryDb.id,
};

const blob = bytes => createHash('sha1').update(`blob ${Buffer.byteLength(bytes)}\0`).update(bytes).digest('hex');
function reader(state, paths = []) {
  return async url => {
    paths.push(new URL(url).pathname + new URL(url).search);
    const bytes = JSON.stringify(state) + '\n';
    return Response.json({ sha: blob(bytes), path: 'news.json', type: 'file', size: Buffer.byteLength(bytes),
      encoding: 'base64', content: Buffer.from(bytes).toString('base64') });
  };
}
function memoryStore(environment = 'production') {
  let state = initialDailyState('news', sha, environment);
  return { environment,
    load: async () => ({ state, revision: 'b'.repeat(40) }),
    save: async (_previous, next) => { state = next; return { state, revision: 'b'.repeat(40) }; },
    current: () => state };
}
function sourceFetch(input) {
  const url = String(input);
  if (url.includes('comunicaciontucuman')) {
    const host = 'www.comunicaciontucuman.gob.ar', pathname = new URL(url).pathname;
    const section = pathname.includes('/gobernacion/') ? 'gobernacion' : pathname.includes('/economia-produccion/') ? 'economia-produccion' : 'educacion';
    return Promise.resolve(new Response(`<html><body><h2 class="post-title"><a href="https://${host}/noticia/${section}/1/archivo">Archivo</a></h2><span class="post-date">01 Ene 2020</span></body></html>`,
      { headers: { 'Content-Type': 'text/html' } }));
  }
  if (url.includes('red.infd.edu.ar')) {
    const items = Array.from({ length: 6 }, (_, index) =>
      `<item><title>Local ${index}</title><link>https://red.infd.edu.ar/local-${index}/</link><pubDate>Sun, 08 Nov 2026 10:00:0${index} GMT</pubDate></item>`).join('');
    return Promise.resolve(new Response(`<rss><channel>${items}</channel></rss>`, { headers: { 'Content-Type': 'application/rss+xml' } }));
  }
  return Promise.resolve(new Response(
    `<rss><channel><item><title>Old</title><link>${url.replace(/\/$/, '')}/2020/01/old/</link><pubDate>Wed, 01 Jan 2020 00:00:00 GMT</pubDate></item></channel></rss>`,
    { headers: { 'Content-Type': 'application/rss+xml' } }));
}
function receiver({ batch = 'ok', autoPublish = false, published = 0 } = {}) {
  const gates = []; let sends = 0, statusWrites = 0;
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path.endsWith('import-identity')) return Response.json({ id: productionDb.id, name: productionDb.name });
    if (path.endsWith('import-gate')) { const body = JSON.parse(init.body); gates.push(body.action);
      return Response.json({ ok: true, source: 'news', owner: body.owner, closed: true, expiresAt: new Date(Date.now() + 600_000).toISOString() }); }
    const body = JSON.parse(init.body);
    assert.equal(init.headers['X-Import-Gate-Owner'], '123456-1');
    if (body.mode === 'status') { statusWrites++; return Response.json({ status: 'OK' }); }
    assert.equal(body.articles.length, 1);
    assert.equal(body.maxCandidates, 1);
    sends++;
    if (batch === 'error') return new Response(null, { status: 500 });
    if (batch === 'throw') throw Error('LOCAL_RECEIVER_DOWN');
    return Response.json({ status: 'OK', autoPublish, notifications: false, totalReceived: 1,
      result: { created: 1, updated: 0, unchanged: 0, skipped: 0, published } });
  };
  return { fetch, gates, sends: () => sends, statusWrites: () => statusWrites };
}

test('Canary and production News ledgers are distinct and never accept copied state', async () => {
  const canary = createDailyGitStore({ source: 'news', codeSha: sha, token: 'local-only', fetcher: reader(initialDailyState('news', sha)) });
  const production = createDailyGitStore({ source: 'news', codeSha: sha, environment: 'production', token: 'local-only',
    fetcher: reader(initialDailyState('news', sha, 'production')) });
  assert.equal(canary.branch, 'daily-state-news');
  assert.equal(production.branch, 'daily-state-production-news');
  assert.equal(canary.environment, 'canary');
  assert.equal(production.environment, 'production');
  await canary.load();
  await production.load();
  await assert.rejects(createDailyGitStore({ source: 'news', codeSha: sha, environment: 'production', token: 'local-only',
    fetcher: reader(initialDailyState('news', sha)) }).load(), /ENVIRONMENT_MISMATCH/);
  await assert.rejects(createDailyGitStore({ source: 'news', codeSha: sha, token: 'local-only',
    fetcher: reader(initialDailyState('news', sha, 'production')) }).load(), /ENVIRONMENT_MISMATCH/);
});

test('News safely rebinds only a clean queue to a reviewed code SHA without resetting it', async () => {
  const oldSha = 'd'.repeat(40);
  const queued = sealDailyState({ ...initialDailyState('news', oldSha, 'production').data,
    lastAttemptAt: '2026-12-01T14:10:00.000Z', pending: 1,
    queue: { ['f'.repeat(64)]: { id: 'f'.repeat(64), contentHash: 'e'.repeat(64), publishedAt: '2026-11-30T10:00:00.000Z' } } });
  const store = createDailyGitStore({ source: 'news', codeSha: sha, environment: 'production', token: 'local-only', fetcher: reader(queued) });
  const rebound = await store.load();
  assert.equal(rebound.state.data.codeSha, sha);
  assert.deepEqual(rebound.state.data.queue, queued.data.queue);
  assert.equal(rebound.state.data.pending, 1);
  const uncertain = sealDailyState({ ...queued.data, halted: true });
  const blocked = createDailyGitStore({ source: 'news', codeSha: sha, environment: 'production', token: 'local-only', fetcher: reader(uncertain) });
  await assert.rejects(blocked.load(), /DAILY_STATE_INVALID/);
});

test('News rejects unknown origins, mixed environments, wrong D1 identity and missing approvals', () => {
  assert.throws(() => newsEnvironment({ NEWS_DISCOVERY_ORIGIN: 'https://evil.example' }), /NEWS_TARGET_NOT_APPROVED/);
  assert.throws(() => newsTarget({ ...productionConfig, NEWS_DISCOVERY_ORIGIN: 'https://canary.docentetuc.com.ar' }), /NEWS_TARGET_NOT_APPROVED/);
  assert.throws(() => newsTarget({ ...productionConfig, IMPORT_GATEWAY_DATABASE_ID: '00000000-0000-4000-8000-000000000000' }), /NEWS_TARGET_NOT_APPROVED/);
  assert.throws(() => newsTarget({ ...productionConfig, IMPORT_GATEWAY_DATABASE_NAME: canaryDb.name }), /NEWS_TARGET_NOT_APPROVED/);
  assert.throws(() => newsTarget({ ...productionConfig, IMPORT_GATEWAY_ORIGIN: 'https://docentetuc-sources-1-2.possee41.workers.dev' }), /NEWS_TARGET_NOT_APPROVED/);
  assert.throws(() => newsTarget({ ...productionConfig, NEWS_PRODUCTION_ENABLED: 'false' }), /NEWS_TARGET_NOT_APPROVED/);
  assert.throws(() => newsTarget({ ...productionConfig, DAILY_PRODUCTION_APPROVED: 'false' }), /NEWS_TARGET_NOT_APPROVED/);
  assert.equal(newsTarget(productionConfig).environment, 'production');
  assert.equal(newsTarget(productionConfig).endpoint, productionGatewayOrigin + '/api/internal/news-discovery');
  assert.equal(newsTarget(canaryConfig).environment, 'canary');
  assert.equal(newsTarget(canaryConfig).endpoint, canaryOrigin + '/api/internal/news-discovery');
});

test('production run verifies identity, opens/closes its own lease and processes at most five candidates', async () => {
  const store = memoryStore('production'), r = receiver();
  const result = await runDailyNews(productionConfig, sha, { store, sourceFetch, receiverFetch: r.fetch, now });
  assert.equal(r.sends(), 5);
  assert.equal(r.statusWrites(), 1);
  assert.deepEqual(r.gates, ['open', 'close']);
  assert.equal(result.processed, 5);
  assert.equal(result.pending, 1);
  assert.equal(result.completed, false);
  assert.equal(result.status, 'OK');
  assert.equal(store.current().data.pending, 1);
  assert.equal(store.current().data.halted, false);
  assert.equal(store.current().data.inFlight, null);
  assert.equal(Object.keys(store.current().data.confirmed).length, 5);
});

test('production reserves at most two runs and ten candidate attempts before further requests', async () => {
  const store = memoryStore('production'), r = receiver();
  const many = async input => {
    if (String(input).includes('red.infd.edu.ar')) {
      const items = Array.from({ length: 12 }, (_, index) => `<item><title>New ${index}</title><link>https://red.infd.edu.ar/quota-${index}</link><pubDate>Sun, 08 Nov 2026 10:00:0${index} GMT</pubDate></item>`).join('');
      return new Response(`<rss><channel>${items}</channel></rss>`, { headers: { 'Content-Type': 'application/rss+xml' } });
    }
    return sourceFetch(input);
  };
  await runDailyNews(productionConfig, sha, { store, sourceFetch: many, receiverFetch: r.fetch, now });
  await runDailyNews(productionConfig, sha, { store, sourceFetch: many, receiverFetch: r.fetch, now });
  const before = r.sends();
  await assert.rejects(runDailyNews(productionConfig, sha, { store, sourceFetch, receiverFetch: r.fetch, now }), /NEWS_DAILY_RUN_LIMIT/);
  assert.equal(r.sends(), before);
  assert.equal(store.current().data.newsBudget.runs, 2);
  assert.equal(store.current().data.newsBudget.candidates, 10);
});

test('receiver errors close the lease, preserve uncertainty and accept only coherent auto-publish ACKs', async () => {
  const store = memoryStore('production'), failing = receiver({ batch: 'throw' });
  await assert.rejects(runDailyNews(productionConfig, sha, { store, sourceFetch, receiverFetch: failing.fetch, now }), /LOCAL_RECEIVER_DOWN/);
  assert.deepEqual(failing.gates, ['open', 'close']);
  assert.equal(store.current().data.halted, true);
  assert.equal(store.current().data.inFlight.mode, 'batch');

  const publishStore = memoryStore('production'), publishing = receiver({ autoPublish: true, published: 1 });
  const published = await runDailyNews(productionConfig, sha, { store: publishStore, sourceFetch, receiverFetch: publishing.fetch, now });
  assert.equal(published.published, 5);
  assert.deepEqual(publishing.gates, ['open', 'close']);
  assert.equal(publishStore.current().data.halted, false);

  const mismatchStore = memoryStore('production'), mismatched = receiver({ autoPublish: false, published: 1 });
  await assert.rejects(runDailyNews(productionConfig, sha, { store: mismatchStore, sourceFetch, receiverFetch: mismatched.fetch, now }), /NEWS_RECEIVER_ACK_INVALID/);
  assert.deepEqual(mismatched.gates, ['open', 'close']);
  assert.equal(mismatchStore.current().data.halted, true);
});

test('production refuses an unapproved SHA and a mismatched D1 identity before any lease or write', async () => {
  const store = memoryStore('production'), r = receiver();
  await assert.rejects(runDailyNews({ ...productionConfig, IMPORT_GATEWAY_APPROVED_SHA: 'b'.repeat(40) }, sha,
    { store, sourceFetch, receiverFetch: r.fetch, now }), /GATEWAY_PRODUCTION_NOT_APPROVED/);
  assert.deepEqual(r.gates, []);
  assert.equal(r.sends(), 0);
  await assert.rejects(runDailyNews({ ...productionConfig, DAILY_APPROVED_SHA: 'b'.repeat(40) }, sha,
    { store, sourceFetch, receiverFetch: r.fetch, now }), /NEWS_TARGET_NOT_APPROVED/);
  // The canary target must reject the production identity returned by the mock.
  await assert.rejects(runDailyNews(canaryConfig, sha, { store: memoryStore('canary'), sourceFetch, receiverFetch: r.fetch, now }),
    /GATEWAY_IDENTITY_MISMATCH/);
  assert.deepEqual(r.gates, []);
});

function leaseDb(lease) {
  let current = lease;
  return { prepare(sql) {
    const bound = (...args) => ({ bind: (...more) => bound(...args, ...more),
      first: async () => {
        if (sql.includes('import_gateway_identity')) return { database_name: productionDb.name, database_id: productionDb.id };
        if (sql.startsWith('SELECT source,expires_at')) return current;
        return null;
      },
      run: async () => {
        if (sql.startsWith('DELETE FROM import_gate_lease')) { current = null; return { meta: { changes: 1 } }; }
        if (sql.startsWith('INSERT INTO import_gate_lease')) { current = { source: args[0], expires_at: args[1], opened_at: args[2], opened_by: args[3] }; return { meta: { changes: 1 } }; }
        return { meta: { changes: 0 } };
      } });
    return bound();
  } };
}
const productionEnv = db => ({
  DB: db,
  NEWS_PRODUCTION_ENABLED: 'true',
  DAILY_SOURCES_ENABLED: 'true',
  DAILY_RECEIVER_NAME: 'docentetuc-news-production-1-2',
  IMPORT_DATABASE_NAME: productionDb.name,
  IMPORT_DATABASE_ID: productionDb.id,
  IMPORT_GATE_ENABLED: 'false',
  IMPORT_GATE_LEASE_REQUIRED: 'true',
  IMPORT_GATE_ALLOWED_SOURCE: 'news',
  NEWS_IMPORT_SECRET: secret,
});
const importRequest = (owner = '123456-1') => new Request('https://local.test/api/internal/news-discovery', {
  method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', 'X-Import-Gate-Owner': owner },
  body: JSON.stringify({ articles: [], maxCandidates: 1 }),
});

test('production gateway fails closed without a lease, with an expired lease or a foreign owner', async () => {
  assert.equal((await gateway.fetch(importRequest(), productionEnv(leaseDb(null)))).status, 503);
  assert.equal((await gateway.fetch(importRequest(), productionEnv(leaseDb({ source: 'news', expires_at: '2020-01-01T00:00:00.000Z',
    opened_at: '2020-01-01T00:00:00.000Z', opened_by: '123456-1' })))).status, 503);
  assert.equal((await gateway.fetch(importRequest('other'), productionEnv(leaseDb({ source: 'news',
    expires_at: new Date(Date.now() + 600_000).toISOString(), opened_at: new Date().toISOString(), opened_by: '123456-1' })))).status, 409);
});

test('production gateway is disabled by default, rejects foreign D1/source and caps lease TTL', async () => {
  const unqueryable = { prepare() { throw Error('MUST_NOT_QUERY'); } };
  assert.equal((await gateway.fetch(importRequest(), { ...productionEnv(unqueryable), NEWS_PRODUCTION_ENABLED: 'false' })).status, 503);
  assert.equal((await gateway.fetch(importRequest(), { ...productionEnv(unqueryable), DAILY_SOURCES_ENABLED: 'false' })).status, 503);
  assert.equal((await gateway.fetch(importRequest(), { ...productionEnv(unqueryable), IMPORT_DATABASE_ID: canaryDb.id })).status, 503);
  const env = productionEnv(leaseDb(null));
  const identity = path => new Request('https://local.test' + path, { headers: { Authorization: `Bearer ${secret}` } });
  assert.equal((await gateway.fetch(identity('/api/internal/import-identity?source=sime'), env)).status, 404);
  const open = body => new Request('https://local.test/api/internal/import-gate', { method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await gateway.fetch(open({ source: 'news', action: 'open', owner: 'a', ttlSeconds: 601 }), env)).status, 400);
  assert.equal((await gateway.fetch(open({ source: 'sime', action: 'open', owner: 'a', ttlSeconds: 600 }), env)).status, 400);
});

test('News workflow keeps the guarded production schedule and a closed worker', () => {
  const yaml = readFileSync(new URL('../.github/workflows/news-discovery.yml', import.meta.url), 'utf8');
  // Production now runs the guarded daily schedule; the worker config remains closed.
  assert.match(yaml, /^\s*schedule:/m);
  assert.match(yaml, /- cron: '47 11,23 \* \* \*'/);
  assert.match(yaml, /scheduled-preflight:[\s\S]*?NEWS_PRODUCTION_ENABLED is not true/);
  assert.match(yaml, /github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'/);
  assert.match(yaml, /github\.event_name == 'schedule' && 'false'/);
  assert.match(yaml, /dry_run:[\s\S]*?default: true/);
  assert.match(yaml, /github\.run_attempt == 1/);
  // News-only switches: activating this job must not touch shared DAILY_* vars.
  assert.match(yaml, /vars\.NEWS_DAILY_ENABLED == 'true'/);
  assert.match(yaml, /vars\.NEWS_PRODUCTION_APPROVED == 'true'/);
  assert.match(yaml, /vars\.NEWS_PRODUCTION_ENABLED == 'true'/);
  assert.match(yaml, /DAILY_SOURCES_ENABLED: \$\{\{ vars\.NEWS_DAILY_ENABLED \}\}/);
  assert.match(yaml, /DAILY_PRODUCTION_APPROVED: \$\{\{ vars\.NEWS_PRODUCTION_APPROVED \}\}/);
  assert.match(yaml, /IMPORT_GATEWAY_PRODUCTION_ENABLED: \$\{\{ vars\.NEWS_PRODUCTION_APPROVED \}\}/);
  assert.doesNotMatch(yaml, /vars\.DAILY_SOURCES_ENABLED/);
  assert.doesNotMatch(yaml, /vars\.DAILY_PRODUCTION_APPROVED/);
  // Reviewers gate manual dispatch only; a scheduled run cannot wait for a human.
  assert.match(yaml, /environment: \$\{\{ github\.event_name == 'schedule' && 'news-production-daily' \|\| 'news-production' \}\}/);
  assert.match(yaml, /github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/);
  assert.match(yaml, /ref: \$\{\{ vars\.NEWS_PRODUCTION_APPROVED_SHA \}\}/);
  assert.match(yaml, /NEWS_PRODUCTION_APPROVED_SHA/);
  assert.match(yaml, /daily-public-source-writes/);
  assert.doesNotMatch(yaml, /news-candidates\.yml/);
  const config = JSON.parse(readFileSync(new URL('../wrangler.news-production.json', import.meta.url), 'utf8'));
  assert.equal(config.name, 'docentetuc-news-production-1-2');
  assert.equal(config.vars.NEWS_PRODUCTION_ENABLED, 'false');
  assert.equal(config.vars.DAILY_SOURCES_ENABLED, 'false');
  assert.equal(config.vars.IMPORT_GATE_LEASE_REQUIRED, 'true');
  assert.equal(config.vars.IMPORT_GATE_ALLOWED_SOURCE, 'news');
  assert.deepEqual(config.triggers.crons, []);
  assert.deepEqual(config.routes, []);
  assert.equal(config.d1_databases[0].database_id, productionDb.id);
});

test('discovery never takes over a URL already cited by a manually curated article', async () => {
  const feed = NEWS_FEEDS.find(f => f.key === 'infod');
  const article = { feed, title: 'Manual', url: 'https://red.infd.edu.ar/manual/', publishedAt: '2026-11-06T12:00:00.000Z',
    updatedAt: '2026-11-06T12:00:00.000Z', fingerprint: 'a'.repeat(64) };
  let batches = 0;
  const database = { prepare(sql) {
    return { bind: () => ({ first: async () => sql.includes('FROM news_sources WHERE normalized_url')
      ? { existing_item_id: 'manual-item', item_status: null, item_title: null, item_updated_at: null } : null,
      run: async () => ({}) }) };
  }, batch: async () => { batches++; } };
  const result = await importNewsCandidates(database, [article], now, 5);
  assert.deepEqual({ created: result.created, updated: result.updated, unchanged: result.unchanged, skipped: result.skipped },
    { created: 0, updated: 0, unchanged: 1, skipped: 0 });
  assert.equal(batches, 0);
});
