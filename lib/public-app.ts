import { APP_PUBLICATIONS_QUERY } from "./app-publications-query.ts";
import { Buffer } from 'node:buffer';
import { publicCatalogBackend, readTursoPublicCatalog, readTursoTrainingCatalog } from "./turso-public-catalog.ts";
import { PUBLIC_COLUMNS } from "./public-app-columns.ts";
import { isCurrentPublicTraining, TRAINING_PUBLICATION_ELIGIBILITY_SQL } from "./training-publication.ts";
export { PUBLIC_COLUMNS } from "./public-app-columns.ts";
export type PublicAppSettings = {
  PUBLIC_APP_CACHE_ENABLED?: string;
  PUBLIC_APP_CACHE_VERSION?: string;
  PUBLIC_APP_BACKEND?: string;
  PUBLIC_NEWS_BACKEND?: string;
  TURSO_DATABASE_URL?: string;
  TURSO_READ_AUTH_TOKEN?: string;
  TURSO_PUBLIC_APP_VERSION?: string;
};

const TTL_MS = 60_000;
const EXPIRES_HEADER = "X-Public-App-Cache-Expires";
// Same public selection/order, encoded one row at a time in SQLite. Avoid
// decoding 35 properties per row and re-encoding large metadata in the Worker.
// Per-row JSON avoids D1's single-value size limit for the complete catalogue.
export const PUBLIC_APP_ROWS_QUERY = `SELECT json_object(${PUBLIC_COLUMNS.map(column => `'${column}',${column}`).join(',')}) AS row_json FROM (${APP_PUBLICATIONS_QUERY})`;
// Transport JSON as plain ASCII instead of a JSON string nested in the D1
// response. Native hex decoding restores the exact UTF-8 bytes without another
// large escaped-string parse, join or UTF-8 encoding pass in the Worker.
export const PUBLIC_APP_TRANSPORT_QUERY = `SELECT hex(row_json) AS row_hex FROM (${PUBLIC_APP_ROWS_QUERY})`;
// The general app selection is capped at 400. Capacitaciones are loaded lazily
// by their dedicated endpoint so recent Junta notices can't starve the catalog
// or enlarge the initial payload for unrelated app sections.
export const PUBLIC_APP_TRAINING_ROWS_QUERY = `SELECT json_object(${PUBLIC_COLUMNS.map(column => `'${column}',${column}`).join(',')}) AS row_json
  FROM (SELECT * FROM publications
    WHERE kind='capacitacion'
      AND (CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.official.canonicalId') IS NULL ELSE 1 END)
      AND ${TRAINING_PUBLICATION_ELIGIBILITY_SQL}
    ORDER BY id)`;
export const PUBLIC_APP_TRAINING_TRANSPORT_QUERY = `SELECT hex(row_json) AS row_hex FROM (${PUBLIC_APP_TRAINING_ROWS_QUERY})`;

function clientResponse(response: Response, state: string) {
  const headers = new Headers(response.headers);
  // Only our explicit Cache API entry may reuse this response, never a browser/proxy.
  headers.set("Cache-Control", "no-store");
  headers.set("X-Public-App-Cache", state);
  headers.delete(EXPIRES_HEADER);
  return new Response(response.body, { status: response.status, headers });
}

// Public source data must remain readable when an installation needs account recovery.
// Never query installation, profile, agenda, saved items, or session data here.
export async function getPublicApp(request: Request, getD1: () => D1Database, settings: PublicAppSettings = {},
  readCatalog: typeof readTursoPublicCatalog = readTursoPublicCatalog) {
  const url = new URL(request.url);
  let backend: ReturnType<typeof publicCatalogBackend>;
  try { backend = publicCatalogBackend(settings); }
  catch { return clientResponse(Response.json({ error: "No se pudo cargar la información pública." }, { status: 503 }), "BYPASS"); }
  // No parameters currently affect this endpoint. Bypass unknown ones rather than
  // accidentally sharing a future filtered response. Never copy cookies/auth headers.
  const eligible = request.method === "GET" && url.pathname === "/api/public-app" && !url.search
    && !["0", "false"].includes(settings.PUBLIC_APP_CACHE_ENABLED || "");
  const cache = eligible && typeof caches !== "undefined"
    ? (caches as CacheStorage & { default?: Cache }).default : undefined;
  const key = new Request(`${url.origin}/api/public-app?__cache=${encodeURIComponent(`${settings.PUBLIC_APP_CACHE_VERSION || "v1"}:${backend}:${settings.TURSO_PUBLIC_APP_VERSION || "catalog-v1"}`)}`);
  if (cache) {
    try {
      const hit = await cache.match(key);
      const expires = Number(hit?.headers.get(EXPIRES_HEADER));
      if (hit?.status === 200 && !hit.headers.has("Set-Cookie")
        && hit.headers.get("Cache-Control") === "public, max-age=60"
        && expires > Date.now() && expires <= Date.now() + TTL_MS) return clientResponse(hit, "HIT");
    } catch { /* Cache unavailability must not prevent reading public data. */ }
  }
  const expires = Date.now() + TTL_MS;
  try {
    let publicationRows: BlobPart[], syncRows: Record<string, unknown>[];
    if (backend === "turso") {
      // Fail closed when Turso was selected: falling back here could revive the
      // exact D1 quota exhaustion this route is meant to relieve.
      const result = await readCatalog(settings);
      publicationRows = result.publications;
      syncRows = result.sync;
    } else {
      const db = getD1();
      const [publications, sync] = await Promise.all([
        db.prepare(PUBLIC_APP_TRANSPORT_QUERY).raw<[string]>(),
        db.prepare("SELECT source, synced_at, last_attempt_at, last_successful_sync_at, sync_status FROM sync_state ORDER BY source").all(),
      ]);
      publicationRows = publications.map(([hex]) => Buffer.from(hex, 'hex'));
      syncRows = sync.results;
    }
    const now = new Date();
    const visibleRows = publicationRows.filter((part) => {
      const text = typeof part === "string" ? part : Buffer.from(part as Uint8Array).toString("utf8");
      if (!text.includes('"kind":"capacitacion"')) return true;
      try {
        const row = JSON.parse(text) as { kind?: string };
        return row.kind !== "capacitacion" || isCurrentPublicTraining(row as Parameters<typeof isCurrentPublicTraining>[0], now);
      } catch { return true; }
    });
    const parts: BlobPart[] = ['{"profile":null,"publicProfile":null,"publications":['];
    for (let index = 0; index < visibleRows.length; index++) {
      if (index) parts.push(',');
      parts.push(visibleRows[index]);
    }
    parts.push('],"saved":[],"notifications":[],"reminders":[],"designations":[],"manualEvents":[],"sync":'
      + JSON.stringify(syncRows) + '}');
    // Prepare immutable UTF-8 once. Independent Blob readers avoid teeing the
    // large response through clone() just to store the same bytes in Cache API.
    const prepared = new Blob(parts, { type: 'application/json' });
    if (cache && Date.now() < expires) {
      const stored = new Response(prepared, { headers: {
        'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60',
        [EXPIRES_HEADER]: String(expires),
      } });
      try { await cache.put(key, stored); }
      catch { /* Return the database result even if the cache cannot store it. */ }
    }
    return new Response(prepared, { headers: { 'Content-Type': 'application/json',
      'Cache-Control': 'no-store', 'X-Public-App-Cache': cache ? 'MISS' : 'BYPASS' } });
  } catch (error) {
    if (backend === "turso") {
      const rawCode = error instanceof Error ? error.message : "";
      const code = /^[A-Z0-9_:-]{1,80}$/.test(rawCode) ? rawCode : "TURSO_PUBLIC_CATALOG_ERROR";
      console.error("[api/public-app] Turso read failed", code);
    } else console.error("[api/public-app] GET failed", error);
    return clientResponse(Response.json({ error: "No se pudo cargar la información pública." }, { status: 503 }), "BYPASS");
  }
}

export async function getPublicAppTrainings(request: Request, getD1: () => D1Database, settings: PublicAppSettings = {},
  readTrainings: typeof readTursoTrainingCatalog = readTursoTrainingCatalog) {
  const url = new URL(request.url);
  let backend: ReturnType<typeof publicCatalogBackend>;
  try { backend = publicCatalogBackend(settings); }
  catch { return clientResponse(Response.json({ error: "No se pudo cargar el catálogo de capacitaciones." }, { status: 503 }), "BYPASS"); }
  const eligible = request.method === "GET" && url.pathname === "/api/public-app/trainings" && !url.search
    && !["0", "false"].includes(settings.PUBLIC_APP_CACHE_ENABLED || "");
  const cache = eligible && typeof caches !== "undefined"
    ? (caches as CacheStorage & { default?: Cache }).default : undefined;
  const key = new Request(`${url.origin}/api/public-app/trainings?__cache=${encodeURIComponent(`${settings.PUBLIC_APP_CACHE_VERSION || "v1"}:${backend}:${settings.TURSO_PUBLIC_APP_VERSION || "catalog-v1"}`)}`);
  if (cache) {
    try {
      const hit = await cache.match(key);
      const expires = Number(hit?.headers.get(EXPIRES_HEADER));
      if (hit?.status === 200 && !hit.headers.has("Set-Cookie")
        && hit.headers.get("Cache-Control") === "public, max-age=60"
        && expires > Date.now() && expires <= Date.now() + TTL_MS) return clientResponse(hit, "HIT");
    } catch { /* Cache unavailability must not prevent reading public data. */ }
  }
  const expires = Date.now() + TTL_MS;
  try {
    const rows = backend === "turso"
      ? (await readTrainings(settings)).map(row => [Buffer.from(row, "utf8").toString("hex")] as [string])
      : await getD1().prepare(PUBLIC_APP_TRAINING_TRANSPORT_QUERY).raw<[string]>();
    const parts: BlobPart[] = ['{"items":['];
    for (let index = 0; index < rows.length; index++) {
      if (index) parts.push(',');
      parts.push(Buffer.from(rows[index][0], 'hex'));
    }
    parts.push(']}');
    const prepared = new Blob(parts, { type: 'application/json' });
    if (cache && Date.now() < expires) {
      const stored = new Response(prepared, { headers: {
        'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60',
        [EXPIRES_HEADER]: String(expires),
      } });
      try { await cache.put(key, stored); }
      catch { /* Return D1 data even if the cache cannot store it. */ }
    }
    return new Response(prepared, { headers: { 'Content-Type': 'application/json',
      'Cache-Control': 'no-store', 'X-Public-App-Cache': cache ? 'MISS' : 'BYPASS' } });
  } catch (error) {
    if (backend === "turso") {
      const rawCode = error instanceof Error ? error.message : "";
      const code = /^[A-Z0-9_:-]{1,80}$/.test(rawCode) ? rawCode : "TURSO_PUBLIC_CATALOG_ERROR";
      console.error("[api/public-app/trainings] Turso read failed", code);
    } else console.error("[api/public-app/trainings] GET failed", error);
    return clientResponse(Response.json({ error: "No se pudo cargar el catálogo de capacitaciones." }, { status: 503 }), "BYPASS");
  }
}

// Public-only fast path: other methods and paths retain framework handling.
export function publicAppApi(request: Request, getD1: () => D1Database, settings: PublicAppSettings = {}) {
  if (request.method !== "GET") return null;
  const path = new URL(request.url).pathname;
  if (path === "/api/public-app") return getPublicApp(request, getD1, settings);
  if (path === "/api/public-app/trainings") return getPublicAppTrainings(request, getD1, settings);
  return null;
}
