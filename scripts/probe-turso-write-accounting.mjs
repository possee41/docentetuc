import { writeFile } from "node:fs/promises";
import { PUBLIC_COLUMNS } from "../lib/public-app-columns.ts";

const databaseUrl = process.env.TURSO_DATABASE_URL;
const databaseToken = process.env.TURSO_INIT_AUTH_TOKEN;
const platformToken = process.env.TURSO_PLATFORM_READ_TOKEN;
const organization = process.env.TURSO_ORGANIZATION_SLUG || "possee41";
const database = process.env.TURSO_DATABASE_NAME || "docentetuc-public-test";
if (!databaseUrl || !databaseToken || !platformToken) throw new Error("TURSO_ACCOUNTING_PROBE_CREDENTIALS_REQUIRED");

async function readUsage() {
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const url = new URL(`https://api.turso.tech/v1/organizations/${organization}/databases/${encodeURIComponent(database)}/usage`);
  url.searchParams.set("from", from.toISOString());
  url.searchParams.set("to", now.toISOString());
  const response = await fetch(url, { headers: { Authorization: `Bearer ${platformToken}`, Accept: "application/json" } });
  if (!response.ok) throw new Error(`TURSO_DATABASE_USAGE_HTTP_${response.status}`);
  const payload = await response.json();
  const usage = payload?.total || payload?.database?.usage || payload?.database?.total;
  if (!usage || !Number.isFinite(Number(usage.rows_written))) throw new Error("TURSO_DATABASE_USAGE_SHAPE_INVALID");
  return Object.fromEntries(["rows_read", "rows_written", "storage_bytes", "bytes_synced"]
    .map(name => [name, Number(usage[name] ?? 0)]));
}

const { createClient } = await import("@libsql/client");
const client = createClient({ url: databaseUrl, authToken: databaseToken });
const id = `usage-probe:${Date.now()}:${crypto.randomUUID().slice(0, 8)}`;
const snapshot = () => new Date().toISOString();
const row = {
  id, source: "usage probe", external_id: id, kind: "informacion", category: "informacion",
  title: "Turso write accounting probe", summary: "Synthetic single-row meter check", level: "", area: "", junta: "",
  location: "", shift: "", character: "", circuit: "UNKNOWN", source_circuit_raw: "",
  circuit_inference_source: "unknown", starts_at: null, ends_at: null, status: "vigente", official_url: "https://example.invalid/usage-probe",
  metadata: "{}", content_hash: "probe-insert", source_updated_at: null, first_seen_at: snapshot(), updated_at: snapshot(),
  last_seen_at: snapshot(), last_changed_at: snapshot(), source_published_at: null, registration_open_at: null,
  registration_close_at: null, expires_at: null, source_status: "AVAILABLE", normalized_status: "AVAILABLE",
  removed_at: null, circuit_confidence: 0,
};
const measurements = {};
let inserted = false;
try {
  measurements.before = await readUsage();
  inserted = true;
  await client.execute({ sql: `INSERT INTO publications (${PUBLIC_COLUMNS.join(",")}) VALUES (${PUBLIC_COLUMNS.map(() => "?").join(",")})`,
    args: PUBLIC_COLUMNS.map(column => row[column] ?? null) });
  measurements.afterInsert = await readUsage();
  await client.execute({ sql: "UPDATE publications SET title=?,content_hash=?,updated_at=? WHERE id=?",
    args: ["Turso write accounting probe updated", "probe-update", snapshot(), id] });
  measurements.afterUpdate = await readUsage();
  await client.execute({ sql: "DELETE FROM publications WHERE id=?", args: [id] });
  inserted = false;
  measurements.afterDelete = await readUsage();
} finally {
  if (inserted) await client.execute({ sql: "DELETE FROM publications WHERE id=?", args: [id] }).catch(() => {});
  client.close();
}

const report = {
  checkedAt: new Date().toISOString(), organization, database, scope: "database-only", syntheticLogicalOperations: 3,
  monthlyMeasurements: measurements,
  deltas: Object.fromEntries([["afterInsert", "before"], ["afterUpdate", "afterInsert"], ["afterDelete", "afterUpdate"]]
    .map(([after, before]) => [after, Object.fromEntries(Object.keys(measurements.before).map(key =>
      [key, measurements[after][key] - measurements[before][key]]))])),
  cleanup: "complete",
};
const json = `${JSON.stringify(report, null, 2)}\n`;
console.log(json.trimEnd());
if (process.env.TURSO_USAGE_REPORT_FILE) await writeFile(process.env.TURSO_USAGE_REPORT_FILE, json, { mode: 0o600 });
