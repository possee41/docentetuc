import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
const { Miniflare } = require("../node_modules/.pnpm/miniflare@4.20260515.0/node_modules/miniflare");
const { build } = require("../node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild");
const root = new URL("../", import.meta.url), read = path => readFileSync(new URL(path, root), "utf8");
const privateDb = new DatabaseSync(":memory:"), publicDb = new DatabaseSync(":memory:");
const statements = { private: new Map(), public: new Map() };
const metrics = { privateReads: 0, privateWrites: 0, publicReads: 0, publicWrites: 0, budgetChecks: 0 };
let syntheticSqlError = "";
for (const name of ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql"])
  privateDb.exec(read(`turso/private-migrations/${name}`));
for (const name of ["0001_public_catalog.sql", "0002_full_public_catalog.sql", "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"])
  publicDb.exec(read(`turso/migrations/${name}`));
privateDb.prepare("INSERT INTO import_gateway_identity(id,database_name,database_id) VALUES(1,?,?)")
  .run("synthetic-private", "synthetic-workerd-importer-id");

const decode = value => !value || value.type === "null" ? null : value.type === "integer" ? Number(value.value)
  : value.type === "blob" ? Buffer.from(value.base64, "base64") : value.value;
const encode = value => value == null ? { type: "null" } : typeof value === "number" || typeof value === "bigint"
  ? { type: "integer", value: String(value) } : { type: "text", value: String(value) };
function execute(db, statement) {
  const prepared = db.prepare(statement.sql), args = (statement.args || []).map(decode), columns = prepared.columns();
  if (columns.length) {
    const rows = prepared.all(...args), rowsWritten = Number(db.prepare("SELECT changes() AS n").get().n || 0);
    return { rows, columns: columns.map(column => column.name), rowsRead: rows.length, rowsWritten, rowsAffected: rowsWritten };
  }
  const result = prepared.run(...args), rowsWritten = Number(result.changes || 0);
  return { rows: [], columns: [], rowsRead: 0, rowsWritten, rowsAffected: rowsWritten };
}
function executeDirect(db, statement) {
  const prepared = db.prepare(statement.sql), args = statement.args || [], columns = prepared.columns();
  if (columns.length) {
    const rows = prepared.all(...args), rowsWritten = Number(db.prepare("SELECT changes() AS n").get().n || 0);
    return { rows, columns: columns.map(column => column.name), rowsRead: rows.length, rowsWritten, rowsAffected: rowsWritten };
  }
  const result = prepared.run(...args), rowsWritten = Number(result.changes || 0);
  return { rows: [], columns: [], rowsRead: 0, rowsWritten, rowsAffected: rowsWritten };
}
const server = createServer((request, response) => {
  const chunks = [];
  request.on("data", chunk => chunks.push(chunk));
  request.on("end", () => {
    const path = new URL(request.url || "/", "http://127.0.0.1").pathname;
    if (path.startsWith("/v1/organizations/")) {
      metrics.budgetChecks++;
      const body = path.endsWith("/usage")
        ? { organization: { usage: { rows_read: 0, rows_written: 0, storage_bytes: 0, bytes_synced: 0 } } }
        : { subscription: { plan: "free", overages: false } };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
      return;
    }
    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const isPrivate = request.headers.authorization === "Bearer synthetic-private-token";
      const db = isPrivate ? privateDb : publicDb, key = isPrivate ? "private" : "public";
      const statementStore = statements[key];
      if (path.endsWith("/_synthetic_sql")) {
        let result;
        if (payload.statement) {
          result = executeDirect(db, payload.statement);
          metrics[`${key}Reads`] += result.rowsRead;
          metrics[`${key}Writes`] += result.rowsWritten;
        } else {
          db.exec("BEGIN");
          try {
            result = payload.statements.map(item => {
              const next = executeDirect(db, item);
              metrics[`${key}Reads`] += next.rowsRead;
              metrics[`${key}Writes`] += next.rowsWritten;
              return next;
            });
            db.exec("COMMIT");
          } catch (error) { db.exec("ROLLBACK"); throw error; }
        }
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
        return;
      }
      const results = payload.requests.map(item => {
        if (item.type === "close") return { type: "ok", response: { type: "close" } };
        if (item.type === "store_sql") { statementStore.set(item.sql_id, item.sql); return { type: "ok", response: { type: "store_sql" } }; }
        if (item.type === "close_sql") { statementStore.delete(item.sql_id); return { type: "ok", response: { type: "close_sql" } }; }
        if (item.type === "execute") {
          const result = execute(db, { ...item.stmt, args: (item.stmt.args || []).map(decode) });
          metrics[`${key}Reads`] += result.rowsRead;
          metrics[`${key}Writes`] += result.rowsWritten;
          return { type: "ok", response: { type: "execute", result: { cols: result.columns.map(name => ({ name, decltype: null })),
            rows: result.rows.map(row => result.columns.map(name => encode(row[name]))), affected_row_count: result.rowsAffected, last_insert_rowid: "0" } } };
        }
        throw new Error("SYNTHETIC_HRANA_UNSUPPORTED");
      });
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ baton: null, results }));
    } catch (error) {
      syntheticSqlError = `${error?.message || "SYNTHETIC_SQL_ERROR"} args=${payload?.statements?.map(statement => statement.args?.length).join(",")} placeholders=${payload?.statements?.map(statement => (statement.sql.match(/\?/g) || []).length).join(",")}`;
      response.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: error?.message || "SYNTHETIC_SQL_ERROR" } }));
    }
  });
});
await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
const port = server.address().port, privateUrl = `http://127.0.0.1:${port}/private`, publicUrl = `http://127.0.0.1:${port}/public`;
const bundle = await build({ entryPoints: ["fixtures/synthetic-turso-gateway.mjs"], bundle: true, format: "esm",
  platform: "browser", target: "es2022", external: ["node:crypto"], write: false,
  alias: { "@libsql/client/web": "./scripts/fixtures/synthetic-public-turso-client.mjs" } });
const secrets = {
  sime: "synthetic_sime_import_secret_123456789", fdci: "synthetic_fdci_import_secret_123456789",
  juntas: "synthetic_juntas_import_secret_123456789", cenet: "synthetic_cenet_import_secret_123456789",
  infd: "synthetic_infd_import_secret_123456789",
};
const simeItem = { id: "sime:9001", externalId: "9001", kind: "vacante", category: "Vacantes",
  title: "SIME sintética", summary: "", level: "Inicial", area: "Capital", junta: "", location: "Capital", shift: "Mañana",
  character: "Titular", startsAt: null, endsAt: null, status: "ACTIVE", officialUrl: "https://sime.educaciontuc.gov.ar/1",
  metadata: JSON.stringify({ official: { entity: "opportunity", sources: [{ url: "https://sime.educaciontuc.gov.ar/1" }] } }),
  contentHash: "a".repeat(64), sourceUpdatedAt: null, sourcePublishedAt: null, registrationOpenAt: null,
  registrationCloseAt: null, expiresAt: null, normalizedStatus: "ACTIVE" };
const fdciItem = { id: "fdci:commission:workerd-2", externalId: "workerd-2", category: "Curso", title: "FDCI sintética",
  summary: "", level: "", area: "", location: "", character: "", circuit: "UNKNOWN", sourceCircuitRaw: "",
  circuitInferenceSource: "unknown", circuitConfidence: 0, startsAt: null, endsAt: null, status: "ACTIVE",
  officialUrl: "https://capacitaciondocente.educaciontuc.gov.ar/courses/2",
  metadata: JSON.stringify({ entity: "commission", trainingId: "workerd-2", commissionId: "workerd-2" }), contentHash: "b".repeat(64),
  sourceUpdatedAt: null, registrationOpenAt: null, registrationCloseAt: null, expiresAt: null, normalizedStatus: "ACTIVE" };
const publicSources = [
  { key: "juntas", name: "Padrones y Comunicados", id: "padrones:workerd-1", category: "Padrones",
    url: "https://drive.google.com/file/d/workerd-1/view", health: ["Padrones"] },
  { key: "cenet", name: "CeNET / INET", id: "cenet:workerd-1", category: "Cursos",
    url: "https://cenet.inet.edu.ar/courses/1", health: ["CeNET / INET"] },
  { key: "infd", name: "INFoD / AulaS-TIC", id: "infd:workerd-1", category: "Cursos",
    url: "https://red.infd.edu.ar/courses/1", health: ["INFoD / AulaS-TIC"] },
].map(source => ({ ...source, item: {
  id: source.id, source: source.name, externalId: source.id.split(":").at(-1), kind: source.key === "juntas" ? "junta" : "capacitacion",
  category: source.category, title: `${source.key} sintética`, summary: "", level: "", area: "", junta: "", location: "", shift: "",
  character: "", startsAt: null, endsAt: null, status: "ACTIVE", officialUrl: source.url,
  metadata: JSON.stringify(source.key === "juntas"
    ? { official: { version: 1, sources: [{ url: source.url }] } }
    : { entity: "course", trainingId: source.id, source: source.name, sourceUrl: source.url }),
  contentHash: "c".repeat(64), sourceUpdatedAt: null, sourcePublishedAt: null,
  registrationOpenAt: null, registrationCloseAt: null, expiresAt: null, normalizedStatus: "ACTIVE",
} }));
let mf;
try {
  mf = new Miniflare({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"], bindings: {
      AUTH_DATABASE_BACKEND: "turso", TURSO_DATABASE_URL: publicUrl, TURSO_READ_AUTH_TOKEN: "synthetic-public-read",
      TURSO_SYNC_AUTH_TOKEN: "synthetic-public-token", TURSO_PUBLIC_OWNER_ENABLED: "true",
      TURSO_PUBLIC_OWNER_SOURCES: "SIME,Capacitación Docente,Padrones y Comunicados,CeNET / INET,INFoD / AulaS-TIC",
      TURSO_PRIVATE_DATABASE_URL: privateUrl, TURSO_PRIVATE_AUTH_TOKEN: "synthetic-private-token",
      TURSO_PLATFORM_READ_TOKEN: "synthetic-platform-read", TURSO_PLATFORM_API_BASE: `http://127.0.0.1:${port}`,
      TURSO_LOCAL_SYNTHETIC_MODE: "true", IMPORT_GATE_LEASE_REQUIRED: "true",
      IMPORT_DATABASE_NAME: "synthetic-private", IMPORT_DATABASE_ID: "synthetic-workerd-importer-id",
      FDCI_EXTERNAL_ENABLED: "true",
      SIME_IMPORT_SECRET: secrets.sime, FDCI_IMPORT_SECRET: secrets.fdci, JUNTAS_IMPORT_SECRET: secrets.juntas,
      CENET_IMPORT_SECRET: secrets.cenet, INFD_IMPORT_SECRET: secrets.infd,
    } });
  const gate = async (source, action, owner, secret) => {
    const response = await mf.dispatchFetch("http://local.test/api/internal/import-gate", { method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify({ source, action, owner, ttlSeconds: 60 }) });
    assert.equal(response.status, 200, `${source} ${action}: ${await response.clone().text()}`);
  };
  const send = async (path, payload, owner, secret) => mf.dispatchFetch(`http://local.test${path}`, { method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "x-import-gate-owner": owner },
    body: JSON.stringify(payload) });
  const verifyImport = async (key, source, item, health = null) => {
    const owner = `workerd-${key}`, secret = secrets[key];
    await gate(key, "open", owner, secret);
    if (health) {
      const started = await send(`/api/internal/public-source-import/${key}`, { mode: "start", health }, owner, secret);
      assert.equal(started.status, 200, `${key} start: ${await started.clone().text()}`);
    }
    const path = key === "sime" ? "/api/internal/sime-import" : key === "fdci" ? "/api/internal/fdci-import"
      : `/api/internal/public-source-import/${key}`;
    const imported = await send(path, { mode: "batch", items: [item] }, owner, secret);
    assert.equal(imported.status, 200, `${key} batch: ${await imported.clone().text()} sql=${syntheticSqlError} metrics=${JSON.stringify(metrics)}`);
    assert.equal((await imported.json()).created, 1);
    if (health) {
      const finished = await send(`/api/internal/public-source-import/${key}`, { mode: "finish", health, complete: true, count: 1 }, owner, secret);
      assert.equal(finished.status, 200, `${key} finish: ${await finished.clone().text()}`);
      assert.equal(publicDb.prepare("SELECT sync_status FROM sync_state WHERE source=?").get(health[0]).sync_status, "OK");
    }
    assert.equal(publicDb.prepare("SELECT COUNT(*) AS n FROM publications WHERE id=?").get(item.id).n, 1);
    await gate(key, "close", owner, secret);
  };

  const identity = await mf.dispatchFetch("http://local.test/api/internal/import-identity?source=sime", {
    headers: { authorization: `Bearer ${secrets.sime}` },
  });
  assert.equal(identity.status, 200, await identity.clone().text());
  await verifyImport("sime", "SIME", simeItem);
  await verifyImport("fdci", "Capacitación Docente", fdciItem);
  for (const { key, item, health } of publicSources) await verifyImport(key, item.source, item, health);

  assert.equal(publicDb.prepare("SELECT COUNT(*) AS n FROM publications").get().n, 5);
  assert.equal(publicDb.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='user'").get().n, 0);
  console.log(JSON.stringify({ ok: true, runtime: "Workerd", d1Binding: "absent", importers: ["SIME", "FDCI", "Juntas/Padrones", "CeNET/INET", "INFoD/AulaS-TIC"],
    lease: "open/import/close per source", publicHealth: "Juntas, CeNET and INFoD finished OK", privateIsolation: "no user table in public DB", metrics }));
} finally {
  await mf?.dispose();
  await new Promise(resolve => server.close(resolve));
  privateDb.close();
  publicDb.close();
}
