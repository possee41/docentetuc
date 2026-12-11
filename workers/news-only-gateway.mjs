// News-only import gate for Cloudflare Workers Free.
//
// This entry keeps only what Noticias needs: Bearer authentication, D1 identity,
// a self-expiring lease (60-600 s) owned by one runner, path allowlisting and the
// News receiver. It deliberately imports no FDCI, SIME, public-source, Juntas,
// checkpoint, delta or general web module, so the cold-start module graph stays
// small. RSS and HTML parsing stay in GitHub Actions (Node), never here.
//
// The News wrappers (production and canary) keep their own hard-coded Worker and
// D1 identity checks before delegating here.
import newsSource from './news-source-receiver.mjs';
import { checkTursoFreeResourceBudget } from './turso-resource-budget.mjs';
import { configuredDatabaseBackend } from '../lib/private-auth-settings.ts';
import { verifyTursoProductionTargets } from './turso-target-identity.mjs';

const GATE_PATH = '/api/internal/import-gate';
const IDENTITY_PATH = '/api/internal/import-identity';
const NEWS_PATH = '/api/internal/news-discovery';
// The original shared gate knows these sources. Keeping the list here preserves
// its exact routing order without importing any of their runtimes.
const KNOWN_SOURCES = new Set(['news', 'fdci', 'sime', 'juntas', 'cenet', 'infd']);
const LEASE_MIN_SECONDS = 60, LEASE_MAX_SECONDS = 600, LEASE_DEFAULT_SECONDS = 600;
const noStore = { 'Cache-Control': 'no-store' };
const reply = (status, code) => Response.json({ error: code }, { status, headers: noStore });
const encoder = new TextEncoder();
const secrets = new Map();
const tursoIdentity = Symbol('verified-turso-identity');

const secretDigest = (secret) => {
  let digest = secrets.get(secret);
  if (!digest) {
    digest = crypto.subtle.digest('SHA-256', encoder.encode(secret));
    if (secrets.size < 8) secrets.set(secret, digest);
  }
  return digest;
};

async function authorized(header, secret) {
  const token = header?.match(/^Bearer ([A-Za-z0-9_-]{32,})$/)?.[1];
  if (!secret || !token) return false;
  const [expected, actual] = await Promise.all([secretDigest(secret), crypto.subtle.digest('SHA-256', encoder.encode(token))]);
  const a = new Uint8Array(expected), b = new Uint8Array(actual);
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}

const leaseMode = (env) => env.IMPORT_GATE_LEASE_REQUIRED === 'true';
const configured = (env) => Boolean(env.DB && env.IMPORT_DATABASE_NAME && env.IMPORT_DATABASE_ID);
const validOwner = (value) => typeof value === 'string' && /^[A-Za-z0-9_:-]{1,100}$/.test(value);

async function leaseBody(request, maxBytes = 1024) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return { error: reply(415, 'GATE_JSON_REQUIRED') };
  if (Number(request.headers.get('content-length') || 0) > maxBytes) return { error: reply(413, 'GATE_REQUEST_TOO_LARGE') };
  const reader = request.body?.getReader();
  if (!reader) return { error: reply(400, 'GATE_REQUEST_INVALID') };
  let body = '', size = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); return { error: reply(413, 'GATE_REQUEST_TOO_LARGE') }; }
      body += decoder.decode(value, { stream: true });
    }
    return { payload: JSON.parse(body + decoder.decode()) };
  } catch { return { error: reply(400, 'GATE_REQUEST_INVALID') }; }
}

async function readLease(env) {
  try { return await env.DB.prepare('SELECT source,expires_at,opened_at,opened_by FROM import_gate_lease WHERE id=1').first(); }
  catch { return undefined; }
}

function leaseValid(lease, source) {
  if (!lease || lease.source !== source) return false;
  const expires = Date.parse(String(lease.expires_at));
  return Number.isFinite(expires) && expires > Date.now();
}

async function verifyIdentity(env, expected) {
  if (env.AUTH_DATABASE_BACKEND?.trim().toLowerCase() === 'turso') {
    const identity = env[tursoIdentity];
    if (!identity || identity.name !== expected.name || identity.id !== expected.id)
      return { error: reply(503, 'DATABASE_IDENTITY_MISMATCH') };
    try {
      const control = await env.DB.prepare('SELECT auto_publish_enabled FROM news_automation_control WHERE id=1').first();
      return { identity: { database_name: identity.name, database_id: identity.id },
        autoPublish: Number(control?.auto_publish_enabled) === 1 };
    } catch { return { error: reply(503, 'DATABASE_IDENTITY_UNAVAILABLE') }; }
  }
  let identity;
  try {
    identity = await env.DB.prepare(`SELECT database_name,database_id,
      COALESCE((SELECT auto_publish_enabled FROM news_automation_control WHERE id=1),0) AS auto_publish_enabled
      FROM import_gateway_identity WHERE id=1`).first();
  }
  catch { return { error: reply(503, 'DATABASE_IDENTITY_UNAVAILABLE') }; }
  if (identity?.database_name !== expected.name || identity?.database_id !== expected.id)
    return { error: reply(503, 'DATABASE_IDENTITY_MISMATCH') };
  return { identity, autoPublish: Number(identity.auto_publish_enabled) === 1 };
}

async function handleLease(request, env) {
  if (request.method !== 'POST') return reply(405, 'METHOD_NOT_ALLOWED');
  if (!leaseMode(env) || !configured(env)) return reply(503, 'IMPORT_DISABLED');
  const parsed = await leaseBody(request);
  if (parsed.error) return parsed.error;
  const payload = parsed.payload, source = payload?.source, action = payload?.action, owner = payload?.owner;
  if (!KNOWN_SOURCES.has(source) || (action !== 'open' && action !== 'close')) return reply(400, 'GATE_REQUEST_INVALID');
  if (!validOwner(owner)) return reply(400, 'GATE_OWNER_INVALID');
  if (env.IMPORT_GATE_ALLOWED_SOURCE && env.IMPORT_GATE_ALLOWED_SOURCE !== source) return reply(503, 'IMPORT_DISABLED');
  if (source !== 'news') return reply(400, 'GATE_REQUEST_INVALID');
  if (!await authorized(request.headers.get('authorization'), env.NEWS_IMPORT_SECRET)) return reply(401, 'UNAUTHORIZED');
  const expected = { name: env.IMPORT_DATABASE_NAME, id: env.IMPORT_DATABASE_ID };
  const checked = await verifyIdentity(env, expected);
  if (checked.error) return checked.error;

  const existing = await readLease(env);
  if (existing === undefined) return reply(503, 'GATE_UNAVAILABLE');
  if (action === 'close') {
    try {
      await env.DB.prepare('DELETE FROM import_gate_lease WHERE id=1 AND source=? AND opened_by=?').bind(source, owner).run();
      const remaining = await readLease(env);
      if (remaining === undefined) return reply(503, 'GATE_UNAVAILABLE');
      if (remaining !== null) return reply(409, 'GATE_BUSY');
    } catch { return reply(503, 'GATE_UNAVAILABLE'); }
    return Response.json({ ok: true, source, owner, closed: true }, { headers: noStore });
  }
  if (existing && leaseValid(existing, existing.source)) {
    if (existing.source !== source || existing.opened_by !== owner) return reply(409, 'GATE_BUSY');
    return Response.json({ ok: true, source, owner, openedAt: existing.opened_at, expiresAt: existing.expires_at }, { headers: noStore });
  }
  if (payload?.ttlSeconds !== undefined &&
      (!Number.isInteger(payload.ttlSeconds) || payload.ttlSeconds < LEASE_MIN_SECONDS || payload.ttlSeconds > LEASE_MAX_SECONDS))
    return reply(400, 'GATE_REQUEST_INVALID');
  const ttl = payload?.ttlSeconds === undefined ? LEASE_DEFAULT_SECONDS : payload.ttlSeconds;
  const openedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
  try {
    const result = await env.DB.prepare(`INSERT INTO import_gate_lease (id,source,expires_at,opened_at,opened_by)
      VALUES (1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET source=excluded.source,expires_at=excluded.expires_at,
      opened_at=excluded.opened_at,opened_by=excluded.opened_by
      WHERE julianday(import_gate_lease.expires_at)<=julianday(?)`)
      .bind(source, expiresAt, openedAt, owner, openedAt).run();
    if (Number(result.meta?.changes) !== 1) return reply(409, 'GATE_BUSY');
  } catch { return reply(503, 'GATE_UNAVAILABLE'); }
  return Response.json({ ok: true, source, owner, openedAt, expiresAt }, { headers: noStore });
}

async function handleRequest(request, env) {
  const url = new URL(request.url);
  const identityRequest = url.pathname === IDENTITY_PATH && request.method === 'GET';
  if (url.pathname !== GATE_PATH && url.pathname !== NEWS_PATH && !identityRequest) return reply(404, 'NOT_FOUND');
  // The lease route answers before the query-string check, exactly like the
  // original gate. It validates mode, identity and body itself.
  if (url.pathname === GATE_PATH) return handleLease(request, env);
  if (url.search && !identityRequest) return reply(404, 'NOT_FOUND');
  const requestedSource = identityRequest ? url.searchParams.get('source') : 'news';
  if (identityRequest && !KNOWN_SOURCES.has(requestedSource)) return reply(404, 'NOT_FOUND');
  if (!configured(env)) return reply(503, 'IMPORT_DISABLED');
  // News is always lease-gated: the endpoint can stay enabled for authenticated
  // requests while every D1 write still needs an unexpired, owned lease.
  if (!leaseMode(env)) return reply(503, 'IMPORT_DISABLED');
  if (env.IMPORT_GATE_ALLOWED_SOURCE && env.IMPORT_GATE_ALLOWED_SOURCE !== requestedSource)
    return reply(503, 'IMPORT_DISABLED');
  if (requestedSource !== 'news') return reply(404, 'NOT_FOUND');
  if (!await authorized(request.headers.get('authorization'), env.NEWS_IMPORT_SECRET)) return reply(401, 'UNAUTHORIZED');
  const expected = { name: env.IMPORT_DATABASE_NAME, id: env.IMPORT_DATABASE_ID };
  const checked = await verifyIdentity(env, expected);
  if (checked.error) return checked.error;
  if (identityRequest) return Response.json({ name: checked.identity.database_name, id: checked.identity.database_id },
    { headers: noStore });
  const lease = await readLease(env);
  if (!leaseValid(lease, 'news')) return reply(503, 'IMPORT_DISABLED');
  const owner = request.headers.get('x-import-gate-owner');
  if (!validOwner(owner) || lease.opened_by !== owner) return reply(409, 'GATE_OWNER_MISMATCH');
  return newsSource.fetch(request, { ...env, NEWS_AUTO_PUBLISH: checked.autoPublish ? '1' : '0' });
}

export function createNewsOnlyGateway(dependencies = {}) { return { async fetch(request, env) {
  if (env.DOCENTETUC_MAINTENANCE_MODE === 'true') return reply(503, 'MAINTENANCE_MODE');
  let backend;
  try { backend = configuredDatabaseBackend(env); } catch { return reply(503, 'DATABASE_UNAVAILABLE'); }
  if (backend !== 'turso') return handleRequest(request, env);
  const url = new URL(request.url);
  if (![GATE_PATH, NEWS_PATH, IDENTITY_PATH].includes(url.pathname)) return handleRequest(request, env);
  if (!env.TURSO_PRIVATE_DATABASE_URL || !env.TURSO_PRIVATE_AUTH_TOKEN) return reply(503, 'IMPORT_DISABLED');
  let client;
  try {
    const budget = await (dependencies.checkResourceBudget || checkTursoFreeResourceBudget)(env);
    if (!budget.ok) return reply(503, 'TURSO_RESOURCE_BUDGET_BLOCKED');
    const [{ createClient }, { privateDatabaseFor }] = await Promise.all([
      dependencies.createClient ? Promise.resolve({ createClient: dependencies.createClient }) : import('@libsql/client/web'),
      dependencies.privateDatabaseFor ? Promise.resolve({ privateDatabaseFor: dependencies.privateDatabaseFor }) : import('../lib/private-database-factory.ts')]);
    const identity = await (dependencies.verifyTursoTargets || verifyTursoProductionTargets)({
      platformToken: env.TURSO_PLATFORM_READ_TOKEN,
      private: { url: env.TURSO_PRIVATE_DATABASE_URL, token: env.TURSO_PRIVATE_AUTH_TOKEN },
      public: { url: env.TURSO_DATABASE_URL, token: env.TURSO_SYNC_AUTH_TOKEN || env.TURSO_READ_AUTH_TOKEN },
    }, { createClient });
    if (identity?.verified !== true || !identity.targets?.private) return reply(503, 'DATABASE_IDENTITY_UNAVAILABLE');
    client = createClient({ url: env.TURSO_PRIVATE_DATABASE_URL, authToken: env.TURSO_PRIVATE_AUTH_TOKEN });
    const privateBindings = { AUTH_DATABASE_BACKEND: 'turso', TURSO_PRIVATE_DATABASE_URL: env.TURSO_PRIVATE_DATABASE_URL,
      TURSO_PRIVATE_AUTH_TOKEN: env.TURSO_PRIVATE_AUTH_TOKEN };
    const database = privateDatabaseFor(privateBindings, () => client);
    return await handleRequest(request, { ...env, DB: database, __NEWS_PRIVATE_DATABASE: database,
      [tursoIdentity]: identity.targets.private });
  } catch {
    return reply(503, 'PRIVATE_DATABASE_UNAVAILABLE');
  } finally { client?.close(); }
} }; }

const gateway = createNewsOnlyGateway();

export default gateway;
