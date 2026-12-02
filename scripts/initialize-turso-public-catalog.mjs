import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";

const PUBLIC_COLUMNS = `id source external_id kind category title summary level area junta location shift character starts_at ends_at status official_url content_hash source_updated_at first_seen_at updated_at metadata circuit source_circuit_raw circuit_inference_source last_seen_at last_changed_at source_published_at registration_open_at registration_close_at expires_at source_status normalized_status removed_at circuit_confidence`.split(" ");
const SYNC_COLUMNS = `source synced_at last_attempt_at last_successful_sync_at sync_status`.split(" ");
const REQUIRED_PUBLIC_COLUMNS = `id source external_id kind category title official_url content_hash summary level area junta location shift character status metadata circuit source_circuit_raw circuit_inference_source first_seen_at updated_at last_seen_at last_changed_at source_status normalized_status circuit_confidence`.split(" ");
const SENSITIVE_KEY = /(user|account|profile|email|phone|dni|password|token|cookie|session|saved|agenda|notification|reminder|designation|private|teacher|person)/i;
const SENSITIVE_TEXT = /\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b|\b(?:dni|cuil|cuit|tel(?:éfono)?|celular)\s*(?:n[º°o]?\s*)?[:#-]?\s*\d{7,}\b/i;
const args = process.argv.slice(2);
const arg = (name) => { const index = args.indexOf(name); return index < 0 ? "" : args[index + 1] || ""; };

export function validatePayload(payload) {
  if (payload?.schemaVersion !== 1 || !Array.isArray(payload.publications) || !Array.isArray(payload.sync)) {
    throw new Error("INPUT_SCHEMA_INVALID");
  }
  if (payload.publications.length > 50_000 || payload.sync.length > 64) throw new Error("INPUT_ROW_LIMIT_EXCEEDED");
  const ids = new Set();
  for (const [index, row] of payload.publications.entries()) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`PUBLICATION_INVALID:${index}`);
    const extra = Object.keys(row).filter((key) => !PUBLIC_COLUMNS.includes(key));
    if (extra.length) throw new Error(`PUBLICATION_FIELD_NOT_ALLOWED:${extra.join(",")}`);
    const missing = PUBLIC_COLUMNS.filter((key) => !(key in row));
    if (missing.length) throw new Error(`PUBLICATION_FIELD_MISSING:${missing.join(",")}`);
    if (!row.id || !["informacion", "vacante", "capacitacion", "junta"].includes(row.kind)) throw new Error(`PUBLICATION_INVALID:${index}`);
    if (REQUIRED_PUBLIC_COLUMNS.some((key) => row[key] == null)) throw new Error(`PUBLICATION_REQUIRED_VALUE_MISSING:${row.id || index}`);
    if (ids.has(row.id)) throw new Error(`PUBLICATION_DUPLICATE_ID:${row.id}`);
    ids.add(row.id);
    if (row.removed_at) throw new Error(`REMOVED_PUBLICATION_NOT_ALLOWED:${row.id}`);
    if (PUBLIC_COLUMNS.some((key) => typeof row[key] === "string" && SENSITIVE_TEXT.test(row[key]))) {
      throw new Error(`POSSIBLE_PERSONAL_DATA:${row.id}:sensitive_text`);
    }
    if (typeof row.metadata === "string") {
      let metadata;
      try { metadata = JSON.parse(row.metadata); } catch { throw new Error(`PUBLICATION_METADATA_INVALID:${row.id}`); }
      const inspect = (value) => {
        if (!value || typeof value !== "object") return;
        for (const [key, child] of Object.entries(value)) {
          if (SENSITIVE_KEY.test(key)) throw new Error(`POSSIBLE_PERSONAL_DATA:${row.id}:${key}`);
          inspect(child);
        }
      };
      inspect(metadata);
    }
  }
  for (const [index, row] of payload.sync.entries()) {
    if (!row || typeof row !== "object" || Object.keys(row).some((key) => !SYNC_COLUMNS.includes(key))
      || SYNC_COLUMNS.some((key) => !(key in row)) || !row.source || !row.synced_at || row.sync_status == null) {
      throw new Error(`SYNC_ROW_INVALID:${index}`);
    }
  }
  return payload;
}

export async function initializeCatalog({ inputPath, databaseUrl, authToken }) {
  if (!inputPath) throw new Error("INPUT_REQUIRED");
  if (!databaseUrl || !authToken) throw new Error("TURSO_CREDENTIALS_REQUIRED");
  const url = new URL(databaseUrl.replace(/^libsql:/, "https:"));
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error("TURSO_DATABASE_URL_INVALID");
  }
  const payload = validatePayload(JSON.parse(await readFile(resolve(inputPath), "utf8")));
  const client = createClient({ url: databaseUrl, authToken });
  try {
    const tables = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('publications','sync_state')");
    if (tables.rows.length) throw new Error("TARGET_NOT_EMPTY_OR_ALREADY_INITIALIZED");
    const migration = await readFile(new URL("../turso/migrations/0001_public_catalog.sql", import.meta.url), "utf8");
    for (const sql of migration.split(";").map((part) => part.trim()).filter(Boolean)) await client.execute(sql);
    const fullCatalog = await readFile(new URL("../turso/migrations/0002_full_public_catalog.sql", import.meta.url), "utf8");
    for (const sql of fullCatalog.split(";").map((part) => part.trim()).filter(Boolean)) await client.execute(sql);
    const sourceHealth = await readFile(new URL("../turso/migrations/0003_public_catalog_source_health.sql", import.meta.url), "utf8");
    for (const sql of sourceHealth.split(";").map((part) => part.trim()).filter(Boolean)) await client.execute(sql);
    const transferState = await readFile(new URL("../turso/migrations/0004_catalog_transfer_state.sql", import.meta.url), "utf8");
    for (const sql of transferState.split(";").map((part) => part.trim()).filter(Boolean)) await client.execute(sql);
    const publicationSql = `INSERT INTO publications (${PUBLIC_COLUMNS.join(",")}) VALUES (${PUBLIC_COLUMNS.map(() => "?").join(",")})`;
    for (let start = 0; start < payload.publications.length; start += 25) {
      const statements = payload.publications.slice(start, start + 25).map((row) => ({
        sql: publicationSql,
        args: PUBLIC_COLUMNS.map((column) => row[column] ?? null),
      }));
      if (statements.length) await client.batch(statements, "write");
    }
    const syncSql = `INSERT INTO sync_state (${SYNC_COLUMNS.join(",")}) VALUES (${SYNC_COLUMNS.map(() => "?").join(",")})`;
    if (payload.sync.length) await client.batch(payload.sync.map((row) => ({
      sql: syncSql,
      args: SYNC_COLUMNS.map((column) => row[column] ?? null),
    })), "write");
    return { publications: payload.publications.length, syncSources: payload.sync.length };
  } finally {
    client.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!args.includes("--apply")) throw new Error("PASS --apply TO INITIALIZE THE EMPTY TURSO DATABASE");
  const result = await initializeCatalog({ inputPath: arg("--input"), databaseUrl: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_INIT_AUTH_TOKEN });
  console.log(JSON.stringify({ ok: true, ...result }));
}
