import { createClient } from "@libsql/client";

const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_READ_AUTH_TOKEN;
if (!url || !authToken) throw new Error("TURSO_READ_PROBE_CREDENTIALS_REQUIRED");

const client = createClient({ url, authToken });
const started = performance.now();
try {
  const result = await client.execute("SELECT 1 AS probe");
  if (result.rows.length !== 1 || Number(result.rows[0]?.probe) !== 1)
    throw new Error("TURSO_READ_PROBE_INVALID_RESPONSE");
  console.log(JSON.stringify({ status: "ok", query: "SELECT 1", rowsReturned: 1,
    latencyMs: Number((performance.now() - started).toFixed(1)) }));
} catch {
  console.error("TURSO_READ_PROBE_FAILED");
  process.exitCode = 1;
} finally {
  client.close();
}
