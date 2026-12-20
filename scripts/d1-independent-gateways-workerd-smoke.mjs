import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";

process.env.WRANGLER_WRITE_LOGS = "false";
process.env.WRANGLER_LOG_PATH = ".wrangler/logs";
process.env.WRANGLER_REGISTRY_PATH = ".wrangler/dev-registry";
process.env.MINIFLARE_REGISTRY_PATH = ".wrangler/registry";
const { unstable_dev } = await import("wrangler");
const root = new URL("../", import.meta.url), db = new DatabaseSync(":memory:"), statements = new Map();
const metrics = { sqlRequests: 0, rowsRead: 0, rowsWritten: 0, usage: 0, subscription: 0 };
let budgetRowsRead = 0, dbOffline = false;
for (const name of ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql"])
  db.exec(await readFile(new URL(`turso/private-migrations/${name}`, root), "utf8"));
db.prepare("INSERT INTO import_gateway_identity(id,database_name,database_id) VALUES(1,?,?)")
  .run("synthetic-private", "synthetic-id");
const decode = v => !v || v.type === "null" ? null : v.type === "integer" ? Number(v.value) : v.type === "blob"
  ? Buffer.from(v.base64, "base64") : v.value;
const encode = v => v == null ? { type: "null" } : typeof v === "number" || typeof v === "bigint"
  ? { type: "integer", value: String(v) } : { type: "text", value: String(v) };
const execute = stmt => {
  const sql = stmt.sql ?? statements.get(stmt.sql_id);
  if (typeof sql !== "string") throw new Error("SYNTHETIC_SQL_MISSING");
  const prepared = db.prepare(sql), args = (stmt.args || []).map(decode), columns = prepared.columns();
  if (columns.length) {
    const rows = prepared.all(...args).map(row => columns.map(c => encode(row[c.name])));
    metrics.rowsRead += rows.length;
    return { type: "execute", result: { cols: columns.map(c => ({ name: c.name, decltype: c.type || null })), rows,
      affected_row_count: 0, last_insert_rowid: "0" } };
  }
  const result = prepared.run(...args); metrics.rowsWritten += Number(result.changes);
  return { type: "execute", result: { cols: [], rows: [], affected_row_count: Number(result.changes), last_insert_rowid: "0" } };
};
const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", x => chunks.push(x));
  req.on("end", () => {
    const path = new URL(req.url || "/", "http://127.0.0.1").pathname;
    if (path.startsWith("/v1/organizations/")) {
      if (path.endsWith("/usage")) {
        metrics.usage++;
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ organization: { usage: {
          rows_read: budgetRowsRead, rows_written: 0, storage_bytes: 0, bytes_synced: 0,
        } } }));
      } else {
        metrics.subscription++;
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ subscription: { plan: "free", overages: false } }));
      }
      return;
    }
    metrics.sqlRequests++;
    if (dbOffline) { res.writeHead(503).end(); return; }
    try {
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const results = payload.requests.map(item => {
        if (item.type === "close") return { type: "ok", response: { type: "close" } };
        if (item.type === "store_sql") { statements.set(item.sql_id, item.sql); return { type: "ok", response: { type: "store_sql" } }; }
        if (item.type === "close_sql") { statements.delete(item.sql_id); return { type: "ok", response: { type: "close_sql" } }; }
        if (item.type === "execute") return { type: "ok", response: execute(item.stmt) };
        throw new Error("SYNTHETIC_HRANA_UNSUPPORTED");
      });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ baton: null, results }));
    } catch { res.writeHead(400).end(JSON.stringify({ error: { message: "Synthetic SQL request failed" } })); }
  });
});
await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
const port = server.address().port, url = `http://127.0.0.1:${port}/private`;
const secret = "synthetic_fdci_import_secret_123456789", owner = "workerd-gateway-smoke";
const request = (worker, path, body, gateOwner = owner) => worker.fetch(`https://gateway.local${path}`, {
  method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "x-import-gate-owner": gateOwner },
  body: JSON.stringify(body),
});
const startWorker = () => unstable_dev("fixtures/synthetic-turso-gateway.mjs", {
  config: "wrangler.gateways-independent.local.jsonc", local: true, bundle: true,
  ip: "127.0.0.1", port: 0, inspectorPort: 0, logLevel: "none",
  experimental: { disableExperimentalWarning: true, disableDevRegistry: true },
  vars: {
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: url,
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic-private-token", TURSO_PLATFORM_READ_TOKEN: "synthetic-platform-token",
    TURSO_PLATFORM_API_BASE: `http://127.0.0.1:${port}`, TURSO_LOCAL_SYNTHETIC_MODE: "true",
    IMPORT_GATE_LEASE_REQUIRED: "true", IMPORT_DATABASE_NAME: "synthetic-private", IMPORT_DATABASE_ID: "synthetic-id",
    FDCI_IMPORT_SECRET: secret,
  },
});
let worker;
try {
  worker = await startWorker();
  const identity = await worker.fetch("https://gateway.local/api/internal/import-identity?source=fdci", {
    headers: { authorization: `Bearer ${secret}` },
  });
  assert.equal(identity.status, 200, await identity.clone().text());
  assert.deepEqual(await identity.json(), { name: "synthetic-private", id: "synthetic-id" });
  const open = await request(worker, "/api/internal/import-gate", { source: "fdci", action: "open", owner, ttlSeconds: 60 });
  assert.equal(open.status, 200, await open.clone().text());
  const competing = await request(worker, "/api/internal/import-gate", { source: "fdci", action: "open", owner: "other-owner", ttlSeconds: 60 });
  assert.equal(competing.status, 409);
  const start = await request(worker, "/api/internal/fdci-checkpoint", { op: "start", revision: 0, upper: "000000000001:000000000001" });
  assert.equal(start.status, 200, await start.clone().text());
  const advance = await request(worker, "/api/internal/fdci-checkpoint", {
    op: "advance", revision: 1, after: "000000000001:000000000001", failed: false, code: null,
  });
  assert.equal(advance.status, 200, await advance.clone().text());
  const finish = await request(worker, "/api/internal/fdci-checkpoint", { op: "finish", revision: 2 });
  assert.equal(finish.status, 200, await finish.clone().text());
  assert.equal((await finish.json()).state.last_cycle_status, "OK");
  const close = await request(worker, "/api/internal/import-gate", { source: "fdci", action: "close", owner });
  assert.equal(close.status, 200, await close.clone().text());
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM import_gate_lease").get().n, 0);

  // El presupuesto y la identidad se cachean 60 s por isolate (decisión revisada
  // de default). Un isolate nuevo verifica que el guard bloquea antes de abrir SQL.
  await worker.stop();
  worker = await startWorker();
  budgetRowsRead = 400_000_000;
  const beforeBudgetBlock = metrics.sqlRequests;
  const blocked = await worker.fetch("https://gateway.local/api/internal/import-identity?source=fdci", {
    headers: { authorization: `Bearer ${secret}` },
  });
  assert.equal(blocked.status, 503, await blocked.clone().text());
  assert.equal(metrics.sqlRequests, beforeBudgetBlock, "resource guard must block before opening the private store");

  budgetRowsRead = 0; dbOffline = true;
  const unavailable = await worker.fetch("https://gateway.local/api/internal/import-identity?source=fdci", {
    headers: { authorization: `Bearer ${secret}` },
  });
  assert.equal(unavailable.status, 503, "private store unavailability fails closed");
  dbOffline = false;
  console.log(JSON.stringify({ ok: true, runtime: "Workerd", d1Binding: "absent",
    privateStore: "synthetic SQLite over local Hrana HTTP", identity: "verified", lease: "contention denied and closed",
    checkpoint: "get/start/advance/finish succeeded; final status OK", budget: "blocked before SQL at 80% rows-read cap",
    outage: "503 with no D1 fallback", observed: metrics }));
} finally {
  await worker?.stop();
  await new Promise(resolve => server.close(resolve));
  db.close();
}
