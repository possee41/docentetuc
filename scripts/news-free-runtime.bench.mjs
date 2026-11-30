// Local before/after comparison for the News gateway runtime.
//
// This is a LOCAL measurement only: wall clock and Node CPU are not Cloudflare
// billed CPU. Native certification requires the canary runbook in
// docs/1.2-news-free-runtime-canary-2026-11-29.md.
//
// Usage:
//   node --experimental-strip-types scripts/news-free-runtime.bench.mjs --cycles 50
//   node --experimental-strip-types scripts/news-free-runtime.bench.mjs --root <legacy-worktree> --cycles 50
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const root = resolve(option('--root', fileURLToPath(new URL('..', import.meta.url))));
const entry = resolve(option('--entry', resolve(root, 'workers/news-production-gateway.mjs')));
const cycles = Number.parseInt(option('--cycles', '40'), 10);
const auto = args.includes('--auto');

// Cold module evaluation is measured before importing anything else from the
// same tree, so the entry's own imports are still uncached.
const importStart = performance.now();
const { default: gateway } = await import(pathToFileURL(entry).href);
const importMs = performance.now() - importStart;
const { NEWS_SOURCES } = await import(pathToFileURL(resolve(root, 'lib/news-discovery.ts')).href);

const secret = 'local_news_free_runtime_secret_1234567890';
const databaseName = 'docentetuc-db';
const databaseId = 'baaf5886-0123-4948-96da-aa7106424549';
const feed = NEWS_SOURCES[0];
const stamp = new Date().toISOString();
const article = { feedKey: feed.key, url: `https://${feed.host}/free-runtime-bench-${Date.now()}`,
  title: 'Materiales educativos para escuelas tucumanas', fingerprint: 'a'.repeat(64),
  publishedAt: stamp, updatedAt: stamp };

function makeDb() {
  const state = { lease: null, queries: 0, rowsRead: 0, rowsWritten: 0 };
  const statement = (sql) => {
    let values = [];
    const flat = String(sql).replace(/\s+/g, ' ').trim();
    const self = {
      bind(...next) { values = next; return self; },
      async first() {
        state.queries++;
        if (flat.includes('FROM import_gateway_identity')) {
          state.rowsRead++; return { database_name: databaseName, database_id: databaseId,
            auto_publish_enabled: auto ? 1 : 0 };
        }
        if (flat.includes('news_automation_control')) {
          state.rowsRead++; return { auto_publish_enabled: auto ? 1 : 0 };
        }
        if (flat.includes('FROM import_gate_lease WHERE id=1')) {
          if (!state.lease) return null;
          state.rowsRead++; return { ...state.lease };
        }
        return null;
      },
      async all() { state.queries++; return { results: [] }; },
      async run() {
        state.queries++;
        if (flat.startsWith('DELETE FROM import_gate_lease')) {
          const [source, owner] = values;
          if (state.lease?.source === source && state.lease?.opened_by === owner) {
            state.lease = null; state.rowsWritten++; return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
        if (flat.startsWith('INSERT INTO import_gate_lease')) {
          const [source, expiresAt, openedAt, owner] = values;
          if (!state.lease || Date.parse(state.lease.expires_at) <= Date.parse(openedAt)) {
            state.lease = { source, expires_at: expiresAt, opened_at: openedAt, opened_by: owner };
            state.rowsWritten++; return { meta: { changes: 1 } };
          }
          return { meta: { changes: 0 } };
        }
        state.rowsWritten++; return { meta: { changes: 1 } };
      },
    };
    return self;
  };
  return { state, database: { prepare: statement, async batch(list) { state.queries += list.length; state.rowsWritten += list.length; } } };
}

const environment = (database) => ({ DB: database, NEWS_IMPORT_SECRET: secret,
  NEWS_PRODUCTION_ENABLED: 'true', DAILY_SOURCES_ENABLED: 'true',
  DAILY_RECEIVER_NAME: 'docentetuc-news-production-1-2',
  IMPORT_DATABASE_NAME: databaseName, IMPORT_DATABASE_ID: databaseId,
  IMPORT_GATE_ENABLED: 'false', IMPORT_GATE_LEASE_REQUIRED: 'true', IMPORT_GATE_ALLOWED_SOURCE: 'news' });

const auth = { Authorization: `Bearer ${secret}` };
const json = { ...auth, 'Content-Type': 'application/json' };
const request = (path, init) => new Request('https://local.test' + path, init);
const call = async (path, init) => {
  const started = performance.now();
  const response = await gateway.fetch(request(path, init), env);
  const body = await response.json().catch(() => null);
  return { ms: performance.now() - started, status: response.status, body };
};

const { state, database } = makeDb();
const env = environment(database);
const phases = { identity: [], gateOpen: [], import: [], gateClose: [] };
const failures = [];
const expect = (name, result, status) => { if (result.status !== status) failures.push(`${name}:${result.status}`); return result; };

const cpuBefore = process.cpuUsage();
for (let cycle = 0; cycle < cycles; cycle++) {
  const owner = `bench-${cycle}`;
  phases.identity.push((await expect('identity', await call('/api/internal/import-identity?source=news', { headers: auth }), 200)).ms);
  phases.gateOpen.push((await expect('open', await call('/api/internal/import-gate', { method: 'POST', headers: json,
    body: JSON.stringify({ source: 'news', action: 'open', ttlSeconds: 600, owner }) }), 200)).ms);
  const imported = await expect('import', await call('/api/internal/news-discovery', { method: 'POST',
    headers: { ...json, 'X-Import-Gate-Owner': owner }, body: JSON.stringify({ articles: [article], maxCandidates: 1 }) }), 200);
  phases.import.push(imported.ms);
  const published = Number(imported.body?.result?.published ?? 0);
  if (!imported.body || typeof imported.body.autoPublish !== 'boolean' || imported.body.notifications !== false ||
      !Number.isSafeInteger(published) || published < 0 || published > 1 ||
      (!imported.body.autoPublish && published !== 0) || (published > 0 && imported.body.result.created !== 1))
    failures.push('ack');
  phases.gateClose.push((await expect('close', await call('/api/internal/import-gate', { method: 'POST', headers: json,
    body: JSON.stringify({ source: 'news', action: 'close', owner }) }), 200)).ms);
}
const cpu = process.cpuUsage(cpuBefore);

const average = (list) => list.reduce((total, value) => total + value, 0) / (list.length || 1);
const round = (value) => Math.round(value * 1000) / 1000;
console.log(JSON.stringify({
  entry: entry.replace(root, '.').replace(/\\/g, '/'),
  cycles,
  coldImportMs: round(importMs),
  operationsMs: {
    identity: round(average(phases.identity)),
    gateOpen: round(average(phases.gateOpen)),
    import: round(average(phases.import)),
    gateClose: round(average(phases.gateClose)),
    cycleTotal: round(average(phases.identity) + average(phases.gateOpen) + average(phases.import) + average(phases.gateClose)),
  },
  localCpuMs: { user: round(cpu.user / 1000), system: round(cpu.system / 1000),
    total: round((cpu.user + cpu.system) / 1000), perCycle: round((cpu.user + cpu.system) / 1000 / cycles) },
  d1: { queries: state.queries, rowsRead: state.rowsRead, rowsWritten: state.rowsWritten,
    queriesPerCycle: round(state.queries / cycles), rowsReadPerCycle: round(state.rowsRead / cycles),
    rowsWrittenPerCycle: round(state.rowsWritten / cycles) },
  leaseLeftOpen: state.lease !== null,
  failures,
}, null, 2));
if (failures.length) process.exitCode = 1;
