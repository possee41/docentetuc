import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createDailyGitStore, DAILY_TRIAL_LEDGERS, initialDailyState, validateDailyState } from './daily-sync-state.mjs';
import { newsLedgerBranch, runDailyNews } from './news-via-receiver.mjs';

const sha = 'e'.repeat(40);
const trial = DAILY_TRIAL_LEDGERS.news;
const canaryOrigin = 'https://docentetuc-news-canary-1-2.possee41.workers.dev';
const canaryDb = { name: 'docentetuc-web-canary-1-2', id: '853e2f5d-89b1-46a3-9c1c-5cbd46784756' };
const productionDb = { name: 'docentetuc-db', id: 'baaf5886-0123-4948-96da-aa7106424549' };
const secret = 'local_trial_secret_123456789012345678901234';

const canaryConfig = {
  DAILY_SOURCES_ENABLED: 'true', NEWS_DISCOVERY_ORIGIN: canaryOrigin, NEWS_DISCOVERY_SECRET: secret,
  NEWS_TRIAL_LEDGER: 'true', GITHUB_RUN_ID: '9001', GITHUB_RUN_ATTEMPT: '1',
  IMPORT_GATEWAY_TARGET: 'canary', IMPORT_GATEWAY_ORIGIN: canaryOrigin,
  IMPORT_GATEWAY_DATABASE_NAME: canaryDb.name, IMPORT_GATEWAY_DATABASE_ID: canaryDb.id,
};
const productionConfig = {
  ...canaryConfig, NEWS_DISCOVERY_ORIGIN: 'https://docentetuc.com.ar',
  DAILY_PRODUCTION_APPROVED: 'true', NEWS_PRODUCTION_ENABLED: 'true', DAILY_APPROVED_SHA: sha,
  IMPORT_GATEWAY_TARGET: 'production', IMPORT_GATEWAY_ORIGIN: 'https://docentetuc-news-production-1-2.possee41.workers.dev',
  IMPORT_GATEWAY_DATABASE_NAME: productionDb.name, IMPORT_GATEWAY_DATABASE_ID: productionDb.id,
  IMPORT_GATEWAY_PRODUCTION_ENABLED: 'true', IMPORT_GATEWAY_APPROVED_SHA: sha,
};

const gitBlob = bytes => createHash('sha1').update(`blob ${Buffer.byteLength(bytes)}\0`).update(bytes).digest('hex');
function reader() {
  return async url => {
    const state = initialDailyState('news', sha, 'canary', trial);
    const bytes = JSON.stringify(state) + '\n';
    return Response.json({ sha: gitBlob(bytes), path: 'news.json', type: 'file', size: Buffer.byteLength(bytes),
      encoding: 'base64', content: Buffer.from(bytes).toString('base64') });
  };
}
function memory(ledgerBranch = trial) {
  let state = initialDailyState('news', sha, 'canary', ledgerBranch);
  return { environment: 'canary', ledgerBranch,
    load: async () => ({ state, revision: 'b'.repeat(40) }),
    save: async (_previous, next) => { state = next; return { state, revision: 'b'.repeat(40) }; },
    state: () => state };
}
function sourceFetch(url) {
  const host = new URL(String(url)).hostname;
  if (host === 'www.comunicaciontucuman.gob.ar') return Promise.resolve(new Response(
    '<html><body><h1 class="titulo-sec">Educación</h1><div class="post-content"><h2 class="post-title">' +
    '<a href="https://www.comunicaciontucuman.gob.ar/noticia/educacion/1/trial">Nota trial</a></h2>' +
    '<span class="post-date">27 Nov 2026</span></div></body></html>',
    { headers: { 'content-type': 'text/html' } }));
  const isAtom = host.includes('blogspot');
  return Promise.resolve(new Response(isAtom
    ? '<feed><entry><title>Archivo local</title></entry></feed>'
    : '<rss><channel><item><title>Archivo local</title></item></channel></rss>',
    { headers: { 'content-type': isAtom ? 'application/atom+xml' : 'application/rss+xml' } }));
}
function receiver() {
  const bodies = [];
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path.endsWith('import-identity')) return Response.json({ name: canaryDb.name, id: canaryDb.id });
    if (path.endsWith('import-gate')) { const gate = JSON.parse(init.body);
      return Response.json({ ok: true, source: 'news', owner: gate.owner, closed: true, expiresAt: new Date(Date.now() + 600000).toISOString() }); }
    bodies.push(JSON.parse(init.body));
    return Response.json({ status: 'OK', autoPublish: false, notifications: false, totalReceived: 1,
      result: { created: 1, updated: 0, unchanged: 0, skipped: 0 } });
  };
  return { fetch, bodies };
}

test('el ledger de ensayo es exclusivo de Noticias Canary y no reemplaza los operativos', async () => {
  assert.equal(trial, 'daily-state-news-trial-20261129');
  assert.notEqual(trial, 'daily-state-news');
  assert.notEqual(trial, 'daily-state-production-news');
  assert.equal(newsLedgerBranch(canaryConfig, 'canary'), trial);
  assert.equal(newsLedgerBranch({ ...canaryConfig, NEWS_TRIAL_LEDGER: 'false' }, 'canary'), null);
  assert.throws(() => newsLedgerBranch(productionConfig, 'production'), /NEWS_TARGET_NOT_APPROVED/);

  const canary = createDailyGitStore({ source: 'news', codeSha: sha, token: 'local', fetcher: reader() });
  const trialStore = createDailyGitStore({ source: 'news', codeSha: sha, token: 'local', environment: 'canary', ledgerBranch: trial, fetcher: reader() });
  const production = createDailyGitStore({ source: 'news', codeSha: sha, token: 'local', environment: 'production', fetcher: reader() });
  assert.equal(canary.branch, 'daily-state-news');
  assert.equal(production.branch, 'daily-state-production-news');
  assert.equal(trialStore.branch, trial);
  assert.equal(trialStore.ledgerBranch, trial);
  assert.equal(canary.ledgerBranch, null);
});

test('producción y Canary estándar no pueden seleccionar ni leer el ledger de ensayo', async () => {
  assert.throws(() => createDailyGitStore({ source: 'news', codeSha: sha, token: 'local', environment: 'production',
    ledgerBranch: trial, fetcher: reader() }), /DAILY_STATE_IDENTITY_INVALID/);
  assert.throws(() => createDailyGitStore({ source: 'news', codeSha: sha, token: 'local', ledgerBranch: 'daily-state-news',
    fetcher: reader() }), /DAILY_STATE_IDENTITY_INVALID/);

  const trialState = initialDailyState('news', sha, 'canary', trial);
  assert.throws(() => validateDailyState(trialState, 'news', sha), /DAILY_STATE_INVALID/);
  const canaryState = initialDailyState('news', sha);
  assert.throws(() => validateDailyState(canaryState, 'news', sha, trial), /DAILY_STATE_INVALID/);
  assert.throws(() => validateDailyState(initialDailyState('news', sha, 'production', trial), 'news', sha, trial), /DAILY_STATE_IDENTITY_INVALID/);
});

test('una corrida de ensayo escribe solo en el ledger de ensayo y respeta el límite global', async () => {
  const store = memory(trial), sink = receiver();
  const now = new Date('2026-11-29T12:00:00Z');
  const result = await runDailyNews(canaryConfig, sha, { store, sourceFetch, receiverFetch: sink.fetch, now });
  assert.equal(result.created, 1);
  assert.equal(sink.bodies.length, 1);
  assert.equal(sink.bodies[0].articles[0].feedKey, 'comtucuman');
  assert.equal(store.state().data.ledgerBranch, trial);
  assert.equal(store.state().data.environment, undefined, 'sigue siendo Canary, sin campo production');
});

test('un store con otro ledger o entorno se rechaza antes de abrir una concesión', async () => {
  const sink = receiver();
  await assert.rejects(runDailyNews(canaryConfig, sha, { store: memory(null), sourceFetch, receiverFetch: sink.fetch,
    now: new Date('2026-11-29T12:00:00Z') }), /DAILY_STATE_LEDGER_MISMATCH/);
  await assert.rejects(runDailyNews({ ...canaryConfig, NEWS_TRIAL_LEDGER: 'false' }, sha,
    { store: memory(trial), sourceFetch, receiverFetch: sink.fetch, now: new Date('2026-11-29T12:00:00Z') }),
    /DAILY_STATE_LEDGER_MISMATCH/);
  assert.equal(sink.bodies.length, 0);
});

test('workflow y configuración de ensayo mantienen cierre por defecto y sin producción', () => {
  const yaml = readFileSync(new URL('../.github/workflows/news-discovery.yml', import.meta.url), 'utf8');
  assert.match(yaml, /github\.ref == 'refs\/heads\/release\/news-canary-trial-20261129'/);
  assert.match(yaml, /NEWS_TRIAL_LEDGER: 'true'/);
  assert.match(yaml, /dry_run:[\s\S]*?default: true/);
  assert.match(yaml, /github\.run_attempt == 1/);
  assert.doesNotMatch(yaml, /^\s*schedule:/m);
  const productionJob = yaml.slice(yaml.indexOf('\n  production:'));
  assert.doesNotMatch(productionJob, /NEWS_TRIAL_LEDGER/);
  const config = JSON.parse(readFileSync(new URL('../wrangler.news-canary.json', import.meta.url), 'utf8'));
  assert.equal(config.workers_dev, true);
  assert.equal(config.vars.DAILY_SOURCES_ENABLED, 'false');
  assert.equal(config.vars.IMPORT_GATE_LEASE_REQUIRED, 'true');
  assert.equal(config.vars.IMPORT_GATE_ALLOWED_SOURCE, 'news');
  assert.deepEqual(config.triggers.crons, []);
  assert.deepEqual(config.routes, []);
});
