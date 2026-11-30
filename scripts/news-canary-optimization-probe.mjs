// Canary-only phase probe for the News optimization. It never touches production.
// Each import uses a unique article so creation and automatic publication are
// actually measured, not deduplication. Phase windows are emitted so native CPU
// can be queried per phase.
//
// Required env: NEWS_OPT_CONFIRM=CONFIRM, NEWS_IMPORT_SECRET, NEWS_OPT_LABEL.
import { createHash } from 'node:crypto';
import { NEWS_SOURCES } from '../lib/news-discovery.ts';

const origin = 'https://docentetuc-news-canary-1-2.possee41.workers.dev';
const secret = process.env.NEWS_IMPORT_SECRET || '';
const label = process.env.NEWS_OPT_LABEL || '';
const runId = `${label}-${Date.now()}`;
if (process.env.NEWS_OPT_CONFIRM !== 'CONFIRM') throw new Error('PROBE_NOT_CONFIRMED');
if (!/^[a-z0-9][a-z0-9-]{1,20}$/.test(label)) throw new Error('PROBE_LABEL_INVALID');
if (!/^[A-Za-z0-9_-]{32,}$/.test(secret)) throw new Error('PROBE_SECRET_INVALID');

const feed = NEWS_SOURCES[0];
const auth = { Authorization: `Bearer ${secret}` };
const json = { ...auth, 'Content-Type': 'application/json' };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(path, init) {
  const started = performance.now();
  const response = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(20_000), ...init });
  const body = await response.json().catch(() => null);
  return { ms: performance.now() - started, status: response.status, body };
}

function article(index) {
  const stamp = new Date().toISOString();
  const url = `https://${feed.host}/canary-opt-${runId}-${index}`;
  return { feedKey: feed.key, url, title: `Materiales educativos para escuelas de Tucumán — serie ${label} ${index}`,
    fingerprint: createHash('sha256').update(url).digest('hex'), publishedAt: stamp, updatedAt: stamp };
}

const phases = {};
const failures = [];
let created = 0, published = 0, unchanged = 0, duplicates = 0, notifications = 0;

async function phase(name, requests, operation) {
  await wait(2500);
  const start = new Date(Date.now() - 500).toISOString();
  const results = [];
  for (let index = 0; index < requests; index++) results.push(await operation(index));
  const end = new Date(Date.now() + 500).toISOString();
  phases[name] = { start, end, requests, latencies: { p50: median(results), max: Math.max(...results) } };
  return results;
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(3));
};

// Cold proxy: the first requests immediately after a new deployment.
const cold = await phase('coldIdentity', 5, async () => {
  const result = await call('/api/internal/import-identity?source=news', { headers: auth });
  if (result.status !== 200) failures.push(`cold:${result.status}`);
  return result.ms;
});
if (cold.length !== 5) failures.push('cold_length');

await phase('warmIdentity', 55, async () => {
  const result = await call('/api/internal/import-identity?source=news', { headers: auth });
  if (result.status !== 200) failures.push(`warm:${result.status}`);
  return result.ms;
});

await phase('gate', 30, async (index) => {
  const owner = `${runId}-gate-${index}`;
  const open = await call('/api/internal/import-gate', { method: 'POST', headers: json,
    body: JSON.stringify({ source: 'news', action: 'open', ttlSeconds: 60, owner }) });
  if (open.status !== 200) failures.push(`open:${open.status}`);
  const close = await call('/api/internal/import-gate', { method: 'POST', headers: json,
    body: JSON.stringify({ source: 'news', action: 'close', owner }) });
  if (close.status !== 200) failures.push(`close:${close.status}`);
  return open.ms + close.ms;
});

const owner = `${runId}-import`;
const opened = await call('/api/internal/import-gate', { method: 'POST', headers: json,
  body: JSON.stringify({ source: 'news', action: 'open', ttlSeconds: 600, owner }) });
if (opened.status !== 200) failures.push(`import_open:${opened.status}`);
await phase('import', 60, async (index) => {
  const imported = await call('/api/internal/news-discovery', { method: 'POST',
    headers: { ...json, 'X-Import-Gate-Owner': owner },
    body: JSON.stringify({ articles: [article(index)], maxCandidates: 1 }) });
  const result = imported.body?.result;
  if (imported.status !== 200 || imported.body?.autoPublish !== true || imported.body?.notifications !== false ||
      result?.created !== 1 || result?.published !== 1 || result?.unchanged !== 0 || result?.skipped !== 0)
    failures.push(`import:${index}:${imported.status}:${result?.created}/${result?.published}/${result?.unchanged}`);
  created += Number(result?.created || 0);
  published += Number(result?.published || 0);
  unchanged += Number(result?.unchanged || 0);
  if (Number(result?.unchanged || 0) > 0 || Number(result?.created || 0) !== 1) duplicates++;
  if (imported.body?.notifications !== false) notifications++;
  return imported.ms;
});
const closed = await call('/api/internal/import-gate', { method: 'POST', headers: json,
  body: JSON.stringify({ source: 'news', action: 'close', owner }) });
if (closed.status !== 200) failures.push(`import_close:${closed.status}`);
const post = await call('/api/internal/news-discovery', { method: 'POST',
  headers: { ...json, 'X-Import-Gate-Owner': owner },
  body: JSON.stringify({ articles: [article(9999)], maxCandidates: 1 }) });
const closedGateIs503 = post.status === 503 && post.body?.error === 'IMPORT_DISABLED';

const result = { label, runId, origin, phases, created, published, unchanged, duplicates,
  notifications, closedGateIs503, failures };
console.log(JSON.stringify(result, null, 2));
if (failures.length || duplicates || notifications || !closedGateIs503 || created !== 60 || published !== 60 ||
    unchanged !== 0) process.exitCode = 1;
