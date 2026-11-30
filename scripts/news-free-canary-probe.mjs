// Brief, bounded canary probe for the News-only runtime.
//
// It never touches production: the origin must be the isolated canary Worker.
// Each cycle performs identity, lease open, one synthetic import and lease close,
// so the native invocation sample includes the whole write path. RSS and HTML are
// not fetched here; this only certifies the Worker runtime and D1 path.
//
// Usage (only during an authorized canary window):
//   $env:NEWS_FREE_PROBE_CONFIRM='CONFIRM'
//   $env:NEWS_IMPORT_SECRET='<canary secret>'
//   $env:NEWS_FREE_PROBE_CYCLES='30'
//   node --experimental-strip-types scripts/news-free-canary-probe.mjs
import { createHash } from 'node:crypto';
import { NEWS_SOURCES } from '../lib/news-discovery.ts';

const canaryOrigin = 'https://docentetuc-news-canary-1-2.possee41.workers.dev';
const canaryDatabase = { name: 'docentetuc-web-canary-1-2', id: '853e2f5d-89b1-46a3-9c1c-5cbd46784756' };
const origin = (process.env.NEWS_CANARY_ORIGIN || canaryOrigin).replace(/\/$/, '');
const secret = process.env.NEWS_IMPORT_SECRET || '';
const cycles = Number.parseInt(process.env.NEWS_FREE_PROBE_CYCLES || '30', 10);
const sha = process.env.NEWS_FREE_PROBE_SHA || '';

if (process.env.NEWS_FREE_PROBE_CONFIRM !== 'CONFIRM') throw new Error('PROBE_NOT_CONFIRMED');
if (origin !== canaryOrigin) throw new Error('PROBE_ORIGIN_NOT_CANARY');
if (!/^[A-Za-z0-9_-]{32,}$/.test(secret)) throw new Error('PROBE_SECRET_INVALID');
if (!Number.isInteger(cycles) || cycles < 10 || cycles > 60) throw new Error('PROBE_CYCLES_INVALID');
if (sha && !/^[a-f0-9]{40}$/.test(sha)) throw new Error('PROBE_SHA_INVALID');

const feed = NEWS_SOURCES[0];
const stamp = new Date().toISOString();
const url = `https://${feed.host}/free-runtime-probe-${Date.now()}`;
const article = { feedKey: feed.key, url, title: 'PRUEBA CPU FREE — CONTENIDO FICTICIO — NO PUBLICAR',
  fingerprint: createHash('sha256').update(url).digest('hex'), publishedAt: stamp, updatedAt: stamp };
const headers = { Authorization: `Bearer ${secret}` };
const json = { ...headers, 'Content-Type': 'application/json' };
const request = (path, init) => fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(20_000), ...init });

async function call(path, init) {
  const started = performance.now();
  const response = await request(path, init);
  const body = await response.json().catch(() => null);
  return { ms: performance.now() - started, status: response.status, body };
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
  return { count: sorted.length, p50: Number(at(0.5).toFixed(3)), p95: Number(at(0.95).toFixed(3)),
    max: Number(sorted[sorted.length - 1].toFixed(3)) };
}

const phases = { identity: [], open: [], import: [], close: [] };
const failures = [];
const expect = (name, result, status) => {
  if (result.status !== status) failures.push(`${name}:${result.status}:${result.body?.error ?? ''}`);
  return result;
};

const identity = await expect('identity', await call('/api/internal/import-identity?source=news', { headers }), 200);
if (identity.body?.name !== canaryDatabase.name || identity.body?.id !== canaryDatabase.id)
  failures.push(`identity:${identity.body?.name}:${identity.body?.id}`);

for (let cycle = 0; cycle < cycles; cycle++) {
  const owner = `free-probe-${Date.now()}-${cycle}`;
  phases.identity.push(identity.ms);
  const opened = await expect('open', await call('/api/internal/import-gate', { method: 'POST', headers: json,
    body: JSON.stringify({ source: 'news', action: 'open', ttlSeconds: 60, owner }) }), 200);
  phases.open.push(opened.ms);
  if (opened.status === 200) {
    const imported = await expect('import', await call('/api/internal/news-discovery', { method: 'POST',
      headers: { ...json, 'X-Import-Gate-Owner': owner },
      body: JSON.stringify({ articles: [article], maxCandidates: 1 }) }), 200);
    phases.import.push(imported.ms);
    if (imported.body?.autoPublish !== false || imported.body?.notifications !== false) failures.push('import:ack');
    const closed = await expect('close', await call('/api/internal/import-gate', { method: 'POST', headers: json,
      body: JSON.stringify({ source: 'news', action: 'close', owner }) }), 200);
    phases.close.push(closed.ms);
  }
}

const postLease = await call('/api/internal/news-discovery', { method: 'POST',
  headers: { ...json, 'X-Import-Gate-Owner': 'free-probe-final' },
  body: JSON.stringify({ articles: [article], maxCandidates: 1 }) });

console.log(JSON.stringify({
  origin, sha: sha || null, cycles, articleUrl: url,
  identityStatus: identity.status,
  requests: 1 + phases.open.length + phases.import.length + phases.close.length + 1,
  phases: Object.fromEntries(Object.entries(phases).map(([name, list]) => [name, stats(list)])),
  postLeaseStatus: postLease.status,
  postLeaseError: postLease.body?.error ?? null,
  closedGateIs503: postLease.status === 503 && postLease.body?.error === 'IMPORT_DISABLED',
  failures,
}, null, 2));
if (failures.length) process.exitCode = 1;
