// Brief, bounded canary probe for the News-only runtime.
//
// It never touches production: the origin must be the isolated canary Worker.
// Each cycle performs identity (once), lease open, one synthetic import and lease
// close inside a finally, so a failure can never leave the write gate open. It
// stops at the first unexpected status or ACK and never retries automatically.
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
if (!Number.isInteger(cycles) || cycles < 10 || cycles > 30) throw new Error('PROBE_CYCLES_INVALID');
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
  if (!values.length) return { count: 0, p50: null, p95: null, max: null };
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
  return { count: sorted.length, p50: Number(at(0.5).toFixed(3)), p95: Number(at(0.95).toFixed(3)),
    max: Number(sorted[sorted.length - 1].toFixed(3)) };
}

function assertAck(result, cycle) {
  const body = result.body;
  if (result.status !== 200 || !body) throw new Error(`ACK_HTTP_${result.status}`);
  if (body.status !== 'OK' || typeof body.autoPublish !== 'boolean' || body.notifications !== false || body.totalReceived !== 1)
    throw new Error('ACK_INVALID');
  const resultCounts = body.result, published = Number(resultCounts?.published ?? 0);
  if (!resultCounts || resultCounts.skipped !== 0 || !Number.isSafeInteger(published) || published < 0 || published > 1 ||
      resultCounts.created + resultCounts.updated + resultCounts.unchanged !== 1 || published > resultCounts.created ||
      (!body.autoPublish && published !== 0) || (published > 0 && resultCounts.created !== 1))
    throw new Error('ACK_COUNTS_INVALID');
  // The probe article is explicitly fictional; it must never be auto-published.
  if (published !== 0) throw new Error('ACK_FICTIONAL_PUBLISHED');
  if (cycle === 0 ? resultCounts.created !== 1 || resultCounts.unchanged !== 0
    : resultCounts.created !== 0 || resultCounts.unchanged !== 1)
    throw new Error(`ACK_DEDUPE_INVALID_C${cycle}`);
  return resultCounts;
}

const phases = { identity: [], open: [], import: [], close: [] };
const created = [];
const deduplicated = [];
const closed = [];
let fatal = null;
let requests = 0;

// Identity is a hard gate: a wrong Worker/D1 stops the run before any lease.
const identity = await call('/api/internal/import-identity?source=news', { headers });
requests++;
if (identity.status !== 200 || identity.body?.name !== canaryDatabase.name || identity.body?.id !== canaryDatabase.id) {
  console.error(JSON.stringify({ fatal: 'IDENTITY_MISMATCH', status: identity.status,
    name: identity.body?.name ?? null, id: identity.body?.id ?? null }, null, 2));
  process.exit(1);
}

for (let cycle = 0; cycle < cycles; cycle++) {
  const owner = `free-probe-${Date.now()}-${cycle}`;
  let opened = false;
  try {
    const open = await call('/api/internal/import-gate', { method: 'POST', headers: json,
      body: JSON.stringify({ source: 'news', action: 'open', ttlSeconds: 60, owner }) });
    requests++;
    if (open.status !== 200 || open.body?.ok !== true) throw new Error(`OPEN_${open.status}`);
    opened = true;
    phases.open.push(open.ms);

    const imported = await call('/api/internal/news-discovery', { method: 'POST',
      headers: { ...json, 'X-Import-Gate-Owner': owner },
      body: JSON.stringify({ articles: [article], maxCandidates: 1 }) });
    requests++;
    phases.import.push(imported.ms);
    const counts = assertAck(imported, cycle);
    if (cycle === 0) created.push(counts.created); else deduplicated.push(counts.unchanged);
  } catch (error) {
    fatal = error instanceof Error ? error.message : 'UNKNOWN';
  } finally {
    if (opened) {
      try {
        const close = await call('/api/internal/import-gate', { method: 'POST', headers: json,
          body: JSON.stringify({ source: 'news', action: 'close', owner }) });
        requests++;
        if (close.status !== 200 || close.body?.ok !== true || close.body?.closed !== true)
          throw new Error(`CLOSE_${close.status}`);
        phases.close.push(close.ms);
        closed.push(true);
      } catch (error) {
        fatal = fatal || (error instanceof Error ? error.message : 'CLOSE_FAILED');
      }
    }
  }
  if (fatal) break;
}

// The gate must be closed after the last cycle: no lease, no write path.
const postLease = await call('/api/internal/news-discovery', { method: 'POST',
  headers: { ...json, 'X-Import-Gate-Owner': 'free-probe-final' },
  body: JSON.stringify({ articles: [article], maxCandidates: 1 }) });
requests++;
const closedGateIs503 = postLease.status === 503 && postLease.body?.error === 'IMPORT_DISABLED';

console.log(JSON.stringify({
  origin, sha: sha || null, cycles, articleUrl: url,
  identityStatus: identity.status, requests,
  phases: Object.fromEntries(Object.entries(phases).map(([name, list]) => [name, stats(list)])),
  created, deduplicated, closedCycles: closed.length,
  postLeaseStatus: postLease.status, postLeaseError: postLease.body?.error ?? null,
  closedGateIs503, fatal,
}, null, 2));
if (fatal || !closedGateIs503 || created[0] !== 1 || deduplicated.length !== cycles - 1 ||
    deduplicated.some((value) => value !== 1) || closed.length !== cycles) process.exitCode = 1;
