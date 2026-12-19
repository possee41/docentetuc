import { createClient } from "@libsql/client/web";
import { configuredDatabaseBackend } from "../lib/private-auth-settings.ts";
import { checkTursoFreeResourceBudget } from "./turso-resource-budget.mjs";

const BATCH_SIZE = 100;
const MAX_D1_ROWS_READ = 200;
const MAX_D1_ROWS_WRITTEN = 100;
const LEASE_MS = 10 * 60_000;
const PUBLIC_TABLES = {
  publication: { table: "publications", key: "id", columns: `id source external_id kind category title summary level area junta location shift character starts_at ends_at status official_url content_hash source_updated_at first_seen_at updated_at metadata circuit source_circuit_raw circuit_inference_source last_seen_at last_changed_at source_published_at registration_open_at registration_close_at expires_at source_status normalized_status removed_at circuit_confidence`.split(" ") },
  news_item: { table: "news_items", key: "id", columns: `id origin_publication_id status editorial_title editorial_summary editorial_body topic relevance featured valid_from valid_until published_at replaced_by_news_id hero_image_url hero_image_alt hero_image_credit hero_image_source_url hero_image_rights_note hero_image_rights_url created_at updated_at`.split(" ") },
  news_source: { table: "news_sources", key: "id", columns: `id news_item_id publication_id source_name source_title url normalized_url source_type is_primary position source_published_at created_at`.split(" ") },
  news_sync_status: { table: "news_sync_status", key: "id", columns: `id last_attempt_at last_successful_at status sources_json pending_candidates updated_at`.split(" "), hash: false },
  junta_revision: { table: "juntas_document_revisions", key: "revision_id", columns: `revision_id publication_id content_hash recorded_at snapshot_json`.split(" ") },
  junta_checkpoint: { table: "juntas_import_checkpoint", key: "root_id", columns: `root_id category status last_attempt_at last_success_at`.split(" ") },
  fdci_checkpoint: { table: "fdci_import_checkpoint_public", key: "id", columns: `id revision cycle last_cycle_status last_completed_at`.split(" "), hash: false },
  sync_state: { table: "sync_state", key: "source", columns: `source synced_at last_attempt_at last_successful_sync_at sync_status`.split(" "), hash: false },
};
const SENSITIVE_KEY = /(user|account|profile|email|phone|dni|password|token|cookie|session|saved|agenda|notification|reminder|designation|private|teacher|person)/i;
const SENSITIVE_TEXT = /\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b|\b(?:dni|cuil|cuit|tel(?:éfono)?|celular)\s*(?:n[º°o]?\s*)?[:#-]?\s*\d{7,}\b/i;

function validateEvent(event) {
  if (!Number.isSafeInteger(Number(event.id)) || Number(event.id) < 1 || !PUBLIC_TABLES[event.entity_type]
    || typeof event.entity_id !== "string" || !event.entity_id || !["upsert", "delete"].includes(event.operation)) {
    throw new Error("TURSO_OUTBOX_EVENT_INVALID");
  }
  if (event.operation === "delete") {
    if (event.payload_json !== null) throw new Error("TURSO_OUTBOX_DELETE_INVALID");
    return { id: Number(event.id), entityType: event.entity_type, operation: "delete", entityId: event.entity_id };
  }
  let row;
  try { row = JSON.parse(event.payload_json); } catch { throw new Error("TURSO_OUTBOX_PAYLOAD_INVALID"); }
  const definition = PUBLIC_TABLES[event.entity_type];
  if (!row || typeof row !== "object" || String(row[definition.key]) !== event.entity_id) {
    throw new Error("TURSO_OUTBOX_PUBLIC_ROW_INVALID");
  }
  const inspect = value => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) throw new Error("TURSO_OUTBOX_SENSITIVE_FIELD");
      inspect(child);
    }
  };
  if (event.entity_type === "publication" && (!["informacion", "vacante", "capacitacion", "junta"].includes(row.kind) || row.removed_at)) {
    throw new Error("TURSO_OUTBOX_PUBLICATION_INVALID");
  }
  if (event.entity_type === "news_item" && (row.status !== "published" || !row.published_at)) {
    throw new Error("TURSO_OUTBOX_NEWS_NOT_PUBLIC");
  }
  if (event.entity_type === "news_source" && (!row.news_item_id || !row.url || !row.normalized_url)) {
    throw new Error("TURSO_OUTBOX_NEWS_SOURCE_INVALID");
  }
  if (event.entity_type === "news_sync_status") {
    if (Number(row.id) !== 1 || !["success", "partial", "failed"].includes(row.status)
      || !Number.isSafeInteger(Number(row.pending_candidates)) || Number(row.pending_candidates) < 0 || Number(row.pending_candidates) > 10_000)
      throw new Error("TURSO_OUTBOX_NEWS_STATUS_INVALID");
    let sources;
    try { sources = JSON.parse(row.sources_json); } catch { throw new Error("TURSO_OUTBOX_NEWS_STATUS_INVALID"); }
    if (!Array.isArray(sources) || sources.length > 20 || sources.some(source => !source ||
      !/^[a-z0-9_-]{1,40}$/.test(source.key || "") || !["OK", "ERROR"].includes(source.status)
      || !Number.isSafeInteger(source.articles) || source.articles < 0 || source.articles > 1000
      || source.latestPublishedAt != null && !Number.isFinite(Date.parse(source.latestPublishedAt))
      || source.errorType != null && !/^[A-Z_]{1,40}$/.test(source.errorType)))
      throw new Error("TURSO_OUTBOX_NEWS_STATUS_INVALID");
  }
  if (event.entity_type === "junta_revision") {
    if (!Number.isSafeInteger(Number(row.revision_id))) throw new Error("TURSO_OUTBOX_REVISION_INVALID");
    let snapshot;
    try { snapshot = JSON.parse(row.snapshot_json); } catch { throw new Error("TURSO_OUTBOX_REVISION_INVALID"); }
    inspect(snapshot);
    if (Object.values(snapshot).some(value => typeof value === "string" && SENSITIVE_TEXT.test(value))) throw new Error("TURSO_OUTBOX_SENSITIVE_TEXT");
  }
  if (event.entity_type === "junta_checkpoint" && !["Padrones", "Comunicados", "Llamados abiertos"].includes(row.category)) {
    throw new Error("TURSO_OUTBOX_CHECKPOINT_INVALID");
  }
  if (event.entity_type === "fdci_checkpoint" && (Number(row.id) !== 1 || !["OK", "PARTIAL"].includes(row.last_cycle_status))) {
    throw new Error("TURSO_OUTBOX_FDCI_CHECKPOINT_INVALID");
  }
  if (event.entity_type === "sync_state" && !["SIME", "Capacitación Docente", "CeNET / INET", "INFoD / AulaS-TIC", "Padrones", "Comunicados", "Llamados abiertos"].includes(row.source)) {
    throw new Error("TURSO_OUTBOX_SYNC_SOURCE_INVALID");
  }
  let metadata;
  try { metadata = JSON.parse(row.metadata || "{}"); } catch { throw new Error("TURSO_OUTBOX_METADATA_INVALID"); }
  inspect(metadata);
  if (definition.columns.some(column => typeof row[column] === "string" && SENSITIVE_TEXT.test(row[column]))) {
    throw new Error("TURSO_OUTBOX_SENSITIVE_TEXT");
  }
  return { id: Number(event.id), entityType: event.entity_type, operation: "upsert", entityId: event.entity_id, row };
}

async function acquireLock(client, owner, now) {
  const result = await client.execute({ sql: `UPDATE turso_catalog_sync_lock SET owner=?,lease_until=? WHERE id=1 AND lease_until<? RETURNING owner`, args: [owner, now + LEASE_MS, now] });
  return result.rows.length === 1;
}

export async function syncPublicCatalogOutbox(env, dependencies = {}) {
  if (env.DOCENTETUC_MAINTENANCE_MODE === "true") return { status: "maintenance" };
  if (env.TURSO_OUTBOX_SYNC_ENABLED !== "true") return { status: "disabled" };
  const newsOnly = env.TURSO_OUTBOX_SCOPE === "news";
  if (env.TURSO_OUTBOX_SCOPE && !newsOnly) throw new Error("TURSO_OUTBOX_SCOPE_INVALID");
  const privateSource = configuredDatabaseBackend(env) === "turso";
  if ((!privateSource && !env.DB) || (privateSource && (!env.TURSO_PRIVATE_DATABASE_URL || !env.TURSO_PRIVATE_AUTH_TOKEN))
    || !env.TURSO_DATABASE_URL || !env.TURSO_SYNC_AUTH_TOKEN || !env.TURSO_PLATFORM_READ_TOKEN)
    throw new Error("TURSO_OUTBOX_NOT_CONFIGURED");
  const budget = await (dependencies.checkResourceBudget || checkTursoFreeResourceBudget)(env, dependencies.fetcher || fetch);
  if (!budget.ok) return { status: "resource_budget", reason: budget.reason };
  const now = (dependencies.now || Date.now)(), owner = (dependencies.randomUUID || (() => crypto.randomUUID()))();
  const client = (dependencies.createClient || createClient)({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_SYNC_AUTH_TOKEN });
  const sourceClient = privateSource
    ? (dependencies.createClient || createClient)({ url: env.TURSO_PRIVATE_DATABASE_URL, authToken: env.TURSO_PRIVATE_AUTH_TOKEN }) : null;
  let locked = false;
  try {
    locked = await acquireLock(client, owner, now);
    if (!locked) return { status: "busy" };
    const sourceQuery = `SELECT id,entity_type,entity_id,operation,payload_json FROM turso_public_catalog_outbox
      ${newsOnly ? "WHERE entity_type IN ('news_item','news_source','news_sync_status')" : ""} ORDER BY id LIMIT ${BATCH_SIZE}`;
    const batch = privateSource
      ? await sourceClient.execute({ sql: sourceQuery, args: [] })
      : await env.DB.prepare(sourceQuery).all();
    const sourceRows = privateSource ? batch.rows : batch.results;
    const sourceRowsRead = privateSource
      ? (Number.isSafeInteger(Number(batch.rowsRead)) ? Number(batch.rowsRead) : null)
      : Number(batch.meta?.rows_read);
    if (!privateSource && (!Number.isSafeInteger(sourceRowsRead) || sourceRowsRead < 0 || sourceRowsRead > MAX_D1_ROWS_READ))
      return { status: "d1_read_budget" };
    if (sourceRows.length > BATCH_SIZE) throw new Error("TURSO_OUTBOX_BATCH_LIMIT");
    if (!sourceRows.length) return { status: "idle", sourceRowsRead, source: privateSource ? "turso_private" : "d1" };
    const events = sourceRows.map(validateEvent);
    const statements = [];
    for (const event of events) {
      const definition = PUBLIC_TABLES[event.entityType];
      if (event.operation === "delete") {
        statements.push({ sql: `DELETE FROM ${definition.table} WHERE ${definition.key}=?`, args: [event.entityId] });
        continue;
      }
      const columns = definition.hash ? [...definition.columns, "projection_hash"] : definition.columns;
      const projection = JSON.stringify(event.row);
      const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(projection)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
      const assignments = definition.columns.filter(column => column !== definition.key).map(column => `${column}=excluded.${column}`);
      if (definition.hash) assignments.push("projection_hash=excluded.projection_hash");
      const condition = definition.hash
        ? ` WHERE ${definition.table}.projection_hash IS NOT excluded.projection_hash`
        : ` WHERE ${definition.columns.filter(column => column !== definition.key).map(column => `${definition.table}.${column} IS NOT excluded.${column}`).join(" OR ")}`;
      const sql = `INSERT INTO ${definition.table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})
        ON CONFLICT(${definition.key}) DO UPDATE SET ${assignments.join(",")}${condition}`;
      statements.push({ sql, args: [...definition.columns.map(column => event.row[column] ?? null), ...(definition.hash ? [hash] : [])] });
    }
    for (let offset = 0; offset < statements.length;) {
      let end = offset, bytes = 0;
      while (end < statements.length && end - offset < BATCH_SIZE) {
        const size = new TextEncoder().encode(JSON.stringify(statements[end])).byteLength;
        if (size > 1_000_000) throw new Error("TURSO_OUTBOX_ROW_BYTES_LIMIT");
        if (end > offset && bytes + size > 1_000_000) break;
        bytes += size;
        end++;
      }
      await client.batch(statements.slice(offset, end), "write");
      offset = end;
    }
    // The remote transaction commits before the local ack. If D1 ack fails,
    // retry replays the same stable IDs and content hashes idempotently.
    const ackSql = newsOnly
      ? `DELETE FROM turso_public_catalog_outbox WHERE id IN (${events.map(() => "?").join(",")})`
      : "DELETE FROM turso_public_catalog_outbox WHERE id<=?";
    const ackArgs = newsOnly ? events.map(event => event.id) : [events.at(-1).id];
    const ack = privateSource
      ? await sourceClient.execute({ sql: ackSql, args: ackArgs })
      : await env.DB.prepare(ackSql).bind(...ackArgs).run();
    const rowsWritten = Number(privateSource ? ack.rowsWritten : ack.meta?.rows_written);
    if (Number.isSafeInteger(rowsWritten) && (rowsWritten < 0 || rowsWritten > MAX_D1_ROWS_WRITTEN))
      throw new Error("TURSO_OUTBOX_D1_ACK_METRIC_INVALID");
    return { status: "ok", events: events.length,
      byType: Object.fromEntries(Object.keys(PUBLIC_TABLES).map(type => [type, {
        upserts: events.filter(event => event.entityType === type && event.operation === "upsert").length,
        deletes: events.filter(event => event.entityType === type && event.operation === "delete").length,
      }]).filter(([, counts]) => counts.upserts || counts.deletes)),
      source: privateSource ? "turso_private" : "d1", sourceRowsRead,
      sourcePhysicalReadAvailable: Number.isSafeInteger(sourceRowsRead),
      sourceRowsWritten: Number.isSafeInteger(rowsWritten) ? rowsWritten : null, ackMetricAvailable: Number.isSafeInteger(rowsWritten) };
  } finally {
    if (locked) {
      try { await client.execute({ sql: "UPDATE turso_catalog_sync_lock SET owner='',lease_until=0 WHERE id=1 AND owner=?", args: [owner] }); }
      catch { /* Lease expires after ten minutes if release fails. */ }
    }
    client.close();
    sourceClient?.close();
  }
}

const worker = {
  fetch() { return new Response("Not found", { status: 404 }); },
  scheduled(_controller, env, context) {
    context.waitUntil(syncPublicCatalogOutbox(env).then(
      result => console.log(JSON.stringify({ turso_public_catalog_outbox: result })),
      error => console.error("[turso-public-catalog-outbox] failed", /^[A-Z0-9_:-]{1,80}$/.test(error?.message || "") ? error.message : "OUTBOX_SYNC_ERROR"),
    ));
  },
};

export default worker;
