import { createClient } from "@libsql/client/web";
import { configuredDatabaseBackend } from "../lib/private-auth-settings.ts";
import { checkTursoFreeResourceBudget } from "./turso-resource-budget.mjs";

// A defensive ceiling aligned with the per-run D1 read budget, not the 440-row
// home-screen slice. Exceeding it fails closed before any Turso writes.
const MAX_PUBLICATIONS = 50_000;
const MAX_SYNC_SOURCES = 60;
const MAX_D1_READS_PER_RUN = 50_000;
const MAX_D1_READS_PER_UTC_DAY = 200_000;
const LEASE_MS = 10 * 60_000;
const PUBLIC_COLUMNS = `id source external_id kind category title summary level area junta location shift character starts_at ends_at status official_url content_hash source_updated_at first_seen_at updated_at metadata circuit source_circuit_raw circuit_inference_source last_seen_at last_changed_at source_published_at registration_open_at registration_close_at expires_at source_status normalized_status removed_at circuit_confidence`.split(" ");
const SYNC_COLUMNS = `source synced_at last_attempt_at last_successful_sync_at sync_status`.split(" ");
const NEWS_COLUMNS = `id origin_publication_id status editorial_title editorial_summary editorial_body topic relevance featured valid_from valid_until published_at replaced_by_news_id hero_image_url hero_image_alt hero_image_credit hero_image_source_url hero_image_rights_note hero_image_rights_url created_at updated_at`.split(" ");
const NEWS_SOURCE_COLUMNS = `id news_item_id publication_id source_name source_title url normalized_url source_type is_primary position source_published_at created_at`.split(" ");
const REVISION_COLUMNS = `revision_id publication_id content_hash recorded_at snapshot_json`.split(" ");
const CHECKPOINT_COLUMNS = `root_id category status last_attempt_at last_success_at`.split(" ");
const SENSITIVE_KEY = /(user|account|profile|email|phone|dni|password|token|cookie|session|saved|agenda|notification|reminder|designation|private|teacher|person)/i;
const SENSITIVE_TEXT = /\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b|\b(?:dni|cuil|cuit|tel(?:éfono)?|celular)\s*(?:n[º°o]?\s*)?[:#-]?\s*\d{7,}\b/i;
const APP_PUBLICATIONS_QUERY = `SELECT * FROM publications WHERE kind IN ('informacion','vacante','capacitacion','junta')
  AND removed_at IS NULL
  AND (CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.official.canonicalId') IS NULL ELSE 1 END)
  ORDER BY id`;
const D1_PUBLICATION_QUERY = `SELECT hex(json_object(${PUBLIC_COLUMNS.map(column => `'${column}',${column}`).join(",")})) AS row_hex FROM (${APP_PUBLICATIONS_QUERY})`;
const D1_SYNC_QUERY = `SELECT source,synced_at,last_attempt_at,last_successful_sync_at,sync_status
  FROM sync_state ORDER BY source LIMIT ${MAX_SYNC_SOURCES}`;
const D1_NEWS_QUERY = `SELECT hex(json_object(${NEWS_COLUMNS.map(column => `'${column}',${column}`).join(",")})) AS row_hex
  FROM news_items WHERE status='published' AND published_at IS NOT NULL ORDER BY id`;
const D1_NEWS_SOURCES_QUERY = `SELECT hex(json_object(${NEWS_SOURCE_COLUMNS.map(column => `'${column}',s.${column}`).join(",")})) AS row_hex
  FROM news_sources s JOIN news_items n ON n.id=s.news_item_id WHERE n.status='published' AND n.published_at IS NOT NULL ORDER BY s.news_item_id,s.is_primary DESC,s.position,s.created_at`;
const D1_REVISIONS_QUERY = `SELECT hex(json_object(${REVISION_COLUMNS.map(column => `'${column}',r.${column}`).join(",")})) AS row_hex
  FROM juntas_document_revisions r JOIN publications p ON p.id=r.publication_id
  WHERE p.source='Padrones y Comunicados' AND p.kind='junta' AND p.removed_at IS NULL
    AND (CASE WHEN json_valid(p.metadata) THEN json_extract(p.metadata,'$.official.canonicalId') IS NULL ELSE 1 END)
  ORDER BY r.revision_id`;
const D1_CHECKPOINT_QUERY = `SELECT hex(json_object(${CHECKPOINT_COLUMNS.map(column => `'${column}',c.${column}`).join(",")})) AS row_hex
  FROM juntas_import_checkpoint c WHERE c.root_id IN ('pad-primaria','pad-secundaria','pad-tecnica','pad-superior',
    'probe:pad-primaria','probe:pad-secundaria','probe:pad-tecnica','probe:pad-superior') ORDER BY c.root_id`;

function textFromHex(hex) {
  if (typeof hex !== "string" || hex.length % 2 || !/^[0-9a-f]*$/i.test(hex)) throw new Error("D1_PUBLIC_PROJECTION_INVALID_HEX");
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function validatePublication(row) {
  if (!row || !row.id || !["informacion", "vacante", "capacitacion", "junta"].includes(row.kind)
    || row.removed_at) throw new Error("D1_PUBLIC_PROJECTION_INVALID_ROW");
  let metadata;
  try { metadata = JSON.parse(row.metadata || "{}"); } catch { throw new Error("D1_PUBLIC_METADATA_INVALID"); }
  const inspect = (value) => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) throw new Error("D1_PUBLIC_METADATA_SENSITIVE_FIELD");
      inspect(child);
    }
  };
  inspect(metadata);
  if (PUBLIC_COLUMNS.some(column => typeof row[column] === "string" && SENSITIVE_TEXT.test(row[column]))) {
    throw new Error("D1_PUBLIC_METADATA_SENSITIVE_TEXT");
  }
}

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function readProjection(db) {
  const [publicationResult, syncResult, newsResult, newsSourcesResult, revisionsResult, checkpointResult] = await Promise.all([
    db.prepare(D1_PUBLICATION_QUERY).all(),
    db.prepare(D1_SYNC_QUERY).all(),
    db.prepare(D1_NEWS_QUERY).all(),
    db.prepare(D1_NEWS_SOURCES_QUERY).all(),
    db.prepare(D1_REVISIONS_QUERY).all(),
    db.prepare(D1_CHECKPOINT_QUERY).all(),
  ]);
  const results = [publicationResult,syncResult,newsResult,newsSourcesResult,revisionsResult,checkpointResult];
  const d1RowsRead = results.reduce((total, result) => total + Number(result.meta?.rows_read), 0);
  if (!Number.isSafeInteger(d1RowsRead) || d1RowsRead < 0) throw new Error("D1_READ_METRICS_UNAVAILABLE");
  if (d1RowsRead > MAX_D1_READS_PER_RUN) return { d1RowsRead, overBudget: true };
  const publicationHex = publicationResult.results.map(row => row.row_hex);
  const news = newsResult.results.map(row => textFromHex(row.row_hex));
  const newsSources = newsSourcesResult.results.map(row => textFromHex(row.row_hex));
  const revisions = revisionsResult.results.map(row => textFromHex(row.row_hex));
  const checkpoints = checkpointResult.results.map(row => textFromHex(row.row_hex));
  const catalogRows = publicationHex.length + news.length + newsSources.length + revisions.length + checkpoints.length;
  if (catalogRows > MAX_PUBLICATIONS || syncResult.results.length > MAX_SYNC_SOURCES) {
    throw new Error("D1_PUBLIC_PROJECTION_ROW_LIMIT");
  }
  const publications = await Promise.all(publicationHex.map(async hex => {
    const rowJson = textFromHex(hex);
    const row = JSON.parse(rowJson);
    validatePublication(row);
    return { row, rowJson, hash: await sha256(rowJson) };
  }));
  const seen = new Set();
  for (const { row } of publications) {
    if (seen.has(row.id)) throw new Error("D1_PUBLIC_PROJECTION_DUPLICATE_ID");
    seen.add(row.id);
  }
  for (const rowJson of [...news, ...newsSources, ...revisions, ...checkpoints]) {
    const row = JSON.parse(rowJson);
    const inspect = value => {
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        if (SENSITIVE_KEY.test(key)) throw new Error("D1_PUBLIC_AUX_PROJECTION_SENSITIVE_FIELD");
        if (key === "snapshot_json" && typeof child === "string") {
          let snapshot;
          try { snapshot = JSON.parse(child); } catch { throw new Error("D1_PUBLIC_AUX_PROJECTION_INVALID_SNAPSHOT"); }
          inspect(snapshot);
        } else inspect(child);
      }
    };
    if (!row || typeof row !== "object") throw new Error("D1_PUBLIC_AUX_PROJECTION_INVALID_ROW");
    inspect(row);
  }
  return { publications, sync: syncResult.results, news: news.map(rowJson => JSON.parse(rowJson)),
    newsSources: newsSources.map(rowJson => JSON.parse(rowJson)), revisions: revisions.map(rowJson => JSON.parse(rowJson)),
    checkpoints: checkpoints.map(rowJson => JSON.parse(rowJson)), d1RowsRead, overBudget: false };
}

async function acquireLock(client, owner, now) {
  const result = await client.execute({
    sql: `UPDATE turso_catalog_sync_lock SET owner=?, lease_until=?
      WHERE id=1 AND lease_until<? RETURNING owner`,
    args: [owner, now + LEASE_MS, now],
  });
  return result.rows.length === 1;
}

async function reserveDailyD1Budget(client, utcDay) {
  const results = await client.batch([
    { sql: `UPDATE turso_catalog_sync_budget SET utc_day=?,d1_rows_read=CASE WHEN utc_day=? THEN d1_rows_read ELSE 0 END WHERE id=1`, args: [utcDay, utcDay] },
    { sql: `UPDATE turso_catalog_sync_budget SET d1_rows_read=d1_rows_read+?
      WHERE id=1 AND utc_day=? AND d1_rows_read+?<=? RETURNING d1_rows_read`,
      args: [MAX_D1_READS_PER_RUN, utcDay, MAX_D1_READS_PER_RUN, MAX_D1_READS_PER_UTC_DAY] },
  ], "write");
  return results[1]?.rows?.length === 1;
}

async function settleDailyD1Budget(client, utcDay, d1RowsRead) {
  const overBudget = d1RowsRead > MAX_D1_READS_PER_RUN;
  await client.execute({
    sql: `UPDATE turso_catalog_sync_budget SET d1_rows_read=CASE WHEN ? THEN ? ELSE MAX(0,d1_rows_read-?+?) END
      WHERE id=1 AND utc_day=?`,
    args: [overBudget ? 1 : 0, MAX_D1_READS_PER_UTC_DAY, MAX_D1_READS_PER_RUN, d1RowsRead, utcDay],
  });
}

async function upsertProjection(client, projection) {
  const oldResult = await client.execute("SELECT id,projection_hash FROM publications");
  const oldHashes = new Map(oldResult.rows.map(row => [String(row.id), String(row.projection_hash || "")]));
  const currentIds = new Set(projection.publications.map(({ row }) => row.id));
  const statements = [];
  const updateAssignments = [...PUBLIC_COLUMNS.filter(column => column !== "id").map(column => `${column}=excluded.${column}`),
    "projection_hash=excluded.projection_hash"].join(",");
  const insertSql = `INSERT INTO publications (${[...PUBLIC_COLUMNS, "projection_hash"].join(",")})
    VALUES (${[...PUBLIC_COLUMNS, "projection_hash"].map(() => "?").join(",")})
    ON CONFLICT(id) DO UPDATE SET ${updateAssignments}
    WHERE publications.projection_hash IS NOT excluded.projection_hash`;
  for (const item of projection.publications) {
    if (oldHashes.get(item.row.id) === item.hash) continue;
    statements.push({ sql: insertSql, args: [...PUBLIC_COLUMNS.map(column => item.row[column] ?? null), item.hash] });
  }
  for (const row of projection.sync) {
    statements.push({
      sql: `INSERT INTO sync_state (${SYNC_COLUMNS.join(",")}) VALUES (${SYNC_COLUMNS.map(() => "?").join(",")})
        ON CONFLICT(source) DO UPDATE SET synced_at=excluded.synced_at,last_attempt_at=excluded.last_attempt_at,
        last_successful_sync_at=excluded.last_successful_sync_at,sync_status=excluded.sync_status
        WHERE sync_state.synced_at IS NOT excluded.synced_at OR sync_state.last_attempt_at IS NOT excluded.last_attempt_at
        OR sync_state.last_successful_sync_at IS NOT excluded.last_successful_sync_at OR sync_state.sync_status IS NOT excluded.sync_status`,
      args: SYNC_COLUMNS.map(column => row[column] ?? null),
    });
  }
  const deletedIds = [...oldHashes.keys()].filter(id => !currentIds.has(id));
  for (const id of deletedIds) statements.push({ sql: "DELETE FROM publications WHERE id=?", args: [id] });
  if (statements.length > MAX_PUBLICATIONS + MAX_SYNC_SOURCES + MAX_PUBLICATIONS) {
    throw new Error("TURSO_PUBLIC_SYNC_WRITE_LIMIT");
  }
  // Bound each transaction payload independently. If a multi-batch sync is
  // interrupted, the next full projection converges through projection_hashes.
  for (let offset = 0; offset < statements.length;) {
    let end = offset, bytes = 0;
    while (end < statements.length && end - offset < 100) {
      const size = new TextEncoder().encode(JSON.stringify(statements[end])).byteLength;
      if (size > 1_000_000) throw new Error("TURSO_PUBLIC_SYNC_ROW_BYTES_LIMIT");
      if (end > offset && bytes + size > 1_000_000) break;
      bytes += size;
      end++;
    }
    await client.batch(statements.slice(offset, end), "write");
    offset = end;
  }
  const auxiliary = await reconcileAuxiliary(client, projection);
  return { changed: statements.length - projection.sync.length + auxiliary.changed,
    deleted: deletedIds.length + auxiliary.deleted, syncSources: projection.sync.length,
    publicNews: projection.news.length, publicNewsSources: projection.newsSources.length,
    publicRevisions: projection.revisions.length, sourceCoverage: projection.checkpoints.length };
}

async function reconcileAuxiliary(client, projection) {
  let changed = 0, deleted = 0;
  const reconcile = async (table, key, columns, rows, removeMissing = true) => {
    const oldResult = await client.execute(`SELECT ${key},projection_hash FROM ${table}`);
    const old = new Map(oldResult.rows.map(row => [String(row[key]), String(row.projection_hash || "")]));
    const current = new Set();
    const assignments = [...columns.filter(column => column !== key).map(column => `${column}=excluded.${column}`), "projection_hash=excluded.projection_hash"].join(",");
    const sql = `INSERT INTO ${table} (${[...columns,"projection_hash"].join(",")}) VALUES (${[...columns,"projection_hash"].map(()=>"?").join(",")})
      ON CONFLICT(${key}) DO UPDATE SET ${assignments} WHERE ${table}.projection_hash IS NOT excluded.projection_hash`;
    const statements = [];
    for (const row of rows) {
      const rowJson = JSON.stringify(row), hash = await sha256(rowJson), id = String(row[key]);
      current.add(id);
      if (old.get(id) !== hash) statements.push({ sql, args: [...columns.map(column => row[column] ?? null), hash] });
    }
    for (let offset = 0; offset < statements.length; offset += 100) await client.batch(statements.slice(offset, offset + 100), "write");
    changed += statements.length;
    if (removeMissing) {
      const deletions = [...old.keys()].filter(id => !current.has(id)).map(id => ({ sql: `DELETE FROM ${table} WHERE ${key}=?`, args: [id] }));
      for (let offset = 0; offset < deletions.length; offset += 100) await client.batch(deletions.slice(offset, offset + 100), "write");
      deleted += deletions.length;
    }
  };
  // Orphanable public projections avoid foreign keys to private or lagging D1 data.
  await reconcile("news_items", "id", NEWS_COLUMNS, projection.news);
  await reconcile("news_sources", "id", NEWS_SOURCE_COLUMNS, projection.newsSources);
  await reconcile("juntas_document_revisions", "revision_id", REVISION_COLUMNS, projection.revisions, false);
  await reconcile("juntas_import_checkpoint", "root_id", CHECKPOINT_COLUMNS, projection.checkpoints);
  return { changed, deleted };
}

export async function syncPublicCatalog(env, dependencies = {}) {
  const backend = configuredDatabaseBackend(env);
  // This bridge snapshots D1 and is retained only for the legacy default mode.
  // Independent mode writes catalogues at their source and must never read D1.
  if (backend === "turso")
    return { status: "disabled", reason: "D1_BRIDGE_RETIRED_IN_TURSO_MODE" };
  if (env.TURSO_SYNC_ENABLED !== "true") return { status: "disabled" };
  if (!env.DB || !env.TURSO_DATABASE_URL || !env.TURSO_SYNC_AUTH_TOKEN || !env.TURSO_PLATFORM_READ_TOKEN)
    throw new Error("TURSO_SYNC_NOT_CONFIGURED");
  const resourceBudget = await (dependencies.checkResourceBudget || checkTursoFreeResourceBudget)(env, dependencies.fetcher || fetch);
  if (!resourceBudget.ok) return { status: "resource_budget", reason: resourceBudget.reason };
  const createRemoteClient = dependencies.createClient || createClient;
  const now = (dependencies.now || Date.now)();
  const utcDay = new Date(now).toISOString().slice(0, 10);
  const owner = crypto.randomUUID();
  const client = createRemoteClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_SYNC_AUTH_TOKEN });
  let locked = false;
  try {
    locked = await acquireLock(client, owner, now);
    if (!locked) return { status: "busy" };
    if (!await reserveDailyD1Budget(client, utcDay)) return { status: "daily_budget" };
    const projection = await readProjection(env.DB);
    if (projection.overBudget) {
      await settleDailyD1Budget(client, utcDay, projection.d1RowsRead);
      return { status: "run_read_budget", d1RowsRead: projection.d1RowsRead };
    }
    await settleDailyD1Budget(client, utcDay, projection.d1RowsRead);
    const result = await upsertProjection(client, projection);
    return { status: "ok", publications: projection.publications.length, d1RowsRead: projection.d1RowsRead, ...result };
  } finally {
    if (locked) {
      try { await client.execute({ sql: "UPDATE turso_catalog_sync_lock SET owner='',lease_until=0 WHERE id=1 AND owner=?", args: [owner] }); }
      catch { /* The lease expires after ten minutes if release itself fails. */ }
    }
    client.close();
  }
}

const worker = {
  fetch() { return new Response("Not found", { status: 404 }); },
  scheduled(_controller, env, context) {
    context.waitUntil(syncPublicCatalog(env).then(
      result => console.log(JSON.stringify({ turso_public_catalog_sync: result })),
      error => {
        const rawCode = error instanceof Error ? error.message : "";
        const code = /^[A-Z0-9_:-]{1,80}$/.test(rawCode) ? rawCode : "SYNC_ERROR";
        console.error("[turso-public-catalog-sync] failed", code);
      },
    ));
  },
};

export default worker;
