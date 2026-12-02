import { createClient } from "@libsql/client/web";
import { checkTursoFreeResourceBudget } from "./turso-resource-budget.mjs";

const BATCH_SIZE = 100;
const MAX_D1_ROWS_READ = 200;
const MAX_D1_ROWS_WRITTEN = 100;
const LEASE_MS = 10 * 60_000;
const COLUMNS = `id source external_id kind category title summary level area junta location shift character starts_at ends_at status official_url content_hash source_updated_at first_seen_at updated_at metadata circuit source_circuit_raw circuit_inference_source last_seen_at last_changed_at source_published_at registration_open_at registration_close_at expires_at source_status normalized_status removed_at circuit_confidence`.split(" ");
const SENSITIVE_KEY = /(user|account|profile|email|phone|dni|password|token|cookie|session|saved|agenda|notification|reminder|designation|private|teacher|person)/i;
const SENSITIVE_TEXT = /\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b|\b(?:dni|cuil|cuit|tel(?:éfono)?|celular)\s*(?:n[º°o]?\s*)?[:#-]?\s*\d{7,}\b/i;

function validateEvent(event) {
  if (!Number.isSafeInteger(Number(event.id)) || Number(event.id) < 1 || event.entity_type !== "publication"
    || typeof event.entity_id !== "string" || !event.entity_id || !["upsert", "delete"].includes(event.operation)) {
    throw new Error("TURSO_OUTBOX_EVENT_INVALID");
  }
  if (event.operation === "delete") {
    if (event.payload_json !== null) throw new Error("TURSO_OUTBOX_DELETE_INVALID");
    return { id: Number(event.id), operation: "delete", entityId: event.entity_id };
  }
  let row;
  try { row = JSON.parse(event.payload_json); } catch { throw new Error("TURSO_OUTBOX_PAYLOAD_INVALID"); }
  if (!row || typeof row !== "object" || row.id !== event.entity_id
    || !["informacion", "vacante", "capacitacion", "junta"].includes(row.kind) || row.removed_at) {
    throw new Error("TURSO_OUTBOX_PUBLICATION_INVALID");
  }
  const inspect = value => {
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) throw new Error("TURSO_OUTBOX_SENSITIVE_FIELD");
      inspect(child);
    }
  };
  let metadata;
  try { metadata = JSON.parse(row.metadata || "{}"); } catch { throw new Error("TURSO_OUTBOX_METADATA_INVALID"); }
  inspect(metadata);
  if (COLUMNS.some(column => typeof row[column] === "string" && SENSITIVE_TEXT.test(row[column]))) {
    throw new Error("TURSO_OUTBOX_SENSITIVE_TEXT");
  }
  return { id: Number(event.id), operation: "upsert", entityId: event.entity_id, row };
}

async function acquireLock(client, owner, now) {
  const result = await client.execute({ sql: `UPDATE turso_catalog_sync_lock SET owner=?,lease_until=? WHERE id=1 AND lease_until<? RETURNING owner`, args: [owner, now + LEASE_MS, now] });
  return result.rows.length === 1;
}

export async function syncPublicCatalogOutbox(env, dependencies = {}) {
  if (env.TURSO_OUTBOX_SYNC_ENABLED !== "true") return { status: "disabled" };
  if (!env.DB || !env.TURSO_DATABASE_URL || !env.TURSO_SYNC_AUTH_TOKEN || !env.TURSO_PLATFORM_READ_TOKEN)
    throw new Error("TURSO_OUTBOX_NOT_CONFIGURED");
  const budget = await (dependencies.checkResourceBudget || checkTursoFreeResourceBudget)(env, dependencies.fetcher || fetch);
  if (!budget.ok) return { status: "resource_budget", reason: budget.reason };
  const now = (dependencies.now || Date.now)(), owner = (dependencies.randomUUID || crypto.randomUUID)();
  const client = (dependencies.createClient || createClient)({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_SYNC_AUTH_TOKEN });
  let locked = false;
  try {
    locked = await acquireLock(client, owner, now);
    if (!locked) return { status: "busy" };
    const batch = await env.DB.prepare(`SELECT id,entity_type,entity_id,operation,payload_json FROM turso_public_catalog_outbox ORDER BY id LIMIT ${BATCH_SIZE}`).all();
    const rowsRead = Number(batch.meta?.rows_read);
    if (!Number.isSafeInteger(rowsRead) || rowsRead < 0 || rowsRead > MAX_D1_ROWS_READ) return { status: "d1_read_budget" };
    if (batch.results.length > BATCH_SIZE) throw new Error("TURSO_OUTBOX_BATCH_LIMIT");
    if (!batch.results.length) return { status: "idle", rowsRead };
    const events = batch.results.map(validateEvent);
    const upsertSql = `INSERT INTO publications (${[...COLUMNS, "projection_hash"].join(",")}) VALUES (${[...COLUMNS, "projection_hash"].map(() => "?").join(",")})
      ON CONFLICT(id) DO UPDATE SET ${COLUMNS.filter(column => column !== "id").map(column => `${column}=excluded.${column}`).join(",")},projection_hash=excluded.projection_hash
      WHERE publications.projection_hash IS NOT excluded.projection_hash`;
    const statements = [];
    for (const event of events) {
      if (event.operation === "delete") statements.push({ sql: "DELETE FROM publications WHERE id=?", args: [event.entityId] });
      else {
        const projection = JSON.stringify(event.row), hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(projection)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
        statements.push({ sql: upsertSql, args: [...COLUMNS.map(column => event.row[column] ?? null), hash] });
      }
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
    const lastId = events.at(-1).id;
    const ack = await env.DB.prepare("DELETE FROM turso_public_catalog_outbox WHERE id<=?").bind(lastId).run();
    const rowsWritten = Number(ack.meta?.rows_written);
    if (Number.isSafeInteger(rowsWritten) && (rowsWritten < 0 || rowsWritten > MAX_D1_ROWS_WRITTEN))
      throw new Error("TURSO_OUTBOX_D1_ACK_METRIC_INVALID");
    return { status: "ok", events: events.length, upserts: events.filter(event => event.operation === "upsert").length,
      deletes: events.filter(event => event.operation === "delete").length, d1RowsRead: rowsRead,
      d1RowsWritten: Number.isSafeInteger(rowsWritten) ? rowsWritten : null, ackMetricAvailable: Number.isSafeInteger(rowsWritten) };
  } finally {
    if (locked) {
      try { await client.execute({ sql: "UPDATE turso_catalog_sync_lock SET owner='',lease_until=0 WHERE id=1 AND owner=?", args: [owner] }); }
      catch { /* Lease expires after ten minutes if release fails. */ }
    }
    client.close();
  }
}

export default {
  fetch() { return new Response("Not found", { status: 404 }); },
  scheduled(_controller, env, context) {
    context.waitUntil(syncPublicCatalogOutbox(env).then(
      result => console.log(JSON.stringify({ turso_public_catalog_outbox: result })),
      error => console.error("[turso-public-catalog-outbox] failed", /^[A-Z0-9_:-]{1,80}$/.test(error?.message || "") ? error.message : "OUTBOX_SYNC_ERROR"),
    ));
  },
};
