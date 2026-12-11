// Narrow checkpoint operations for the external Junta runner. Never accepts SQL from the caller.
import { JUNTA_EXTERNAL_SOURCES } from "../lib/junta-external-sources.ts";
import { configuredDatabaseBackend } from "../lib/private-auth-settings.ts";
import { checkTursoFreeResourceBudget } from "./turso-resource-budget.mjs";

const roots = new Map(JUNTA_EXTERNAL_SOURCES.flatMap(([id, category]) =>
  category === "Padrones" ? [[id, category], [`probe:${id}`, category]] : [[id, category]]));
const categories = ["Padrones", "Comunicados", "Llamados abiertos"];
const validText = (value, max = 200) => typeof value === "string" && value.length > 0 && value.length <= max &&
  !/[\u0000-\u001f]/.test(value);
const validDate = (value) => validText(value, 40) && !Number.isNaN(Date.parse(value));
const root = (value) => roots.has(value);
const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const operations = {
  prior: (db, [id]) => root(id) && db.prepare("SELECT status,last_success_at FROM juntas_import_checkpoint WHERE root_id=?").bind(id),
  noticePrior: (_db, [id], publicDb = _db) => roots.get(id) === "Comunicados" && publicDb.prepare("SELECT id,CASE WHEN json_valid(metadata) THEN json_extract(metadata,'$.official.noticeKey') END AS notice_key,CASE WHEN json_valid(metadata) AND json_extract(metadata,'$.official.bodyHash') IS NOT NULL THEN '' ELSE summary END AS summary,source_published_at FROM publications WHERE source='Padrones y Comunicados' AND id >= 'notice:' || ?1 || ':' AND id < 'notice:' || ?1 || ';' ORDER BY source_published_at DESC,id LIMIT 1000").bind(id),
  init: (db, [id, category, state]) => root(id) && roots.get(id) === category && validText(state, 100_000) &&
    db.prepare("INSERT OR IGNORE INTO juntas_import_checkpoint(root_id,category,state_json,status) VALUES(?,?,?,'PARTIAL')").bind(id, category, state),
  claim: (db, [owner, until, now, id, clock]) => root(id) && validText(owner, 80) && validDate(until) && validDate(now) && validDate(clock) &&
    db.prepare("UPDATE juntas_import_checkpoint SET lease_owner=?,lease_until=?,last_attempt_at=? WHERE root_id=? AND (lease_until IS NULL OR lease_until<=?)").bind(owner, until, now, id, clock),
  get: (db, [id]) => root(id) && db.prepare("SELECT state_json,status,last_success_at FROM juntas_import_checkpoint WHERE root_id=?").bind(id),
  save: (db, [state, status, complete, now, id, owner, clock]) => root(id) && validText(state, 100_000) &&
    ["OK", "PARTIAL"].includes(status) && [0, 1].includes(complete) && validDate(now) && validDate(clock) && validText(owner, 80) &&
    db.prepare("UPDATE juntas_import_checkpoint SET state_json=?,status=?,error_code=NULL,last_success_at=CASE WHEN ? THEN ? ELSE last_success_at END WHERE root_id=? AND lease_owner=? AND lease_until>?")
      .bind(state, status, complete, now, id, owner, clock),
  release: (db, [id, owner]) => root(id) && validText(owner, 80) &&
    db.prepare("UPDATE juntas_import_checkpoint SET lease_owner=NULL,lease_until=NULL WHERE root_id=? AND lease_owner=?").bind(id, owner),
  partial: (db, [code, id, owner]) => root(id) && /^JUNTAS_[A-Z_0-9]{1,70}$/.test(code || "") && validText(owner, 80) &&
    db.prepare("UPDATE juntas_import_checkpoint SET status='PARTIAL',error_code=? WHERE root_id=? AND lease_owner=?").bind(code, id, owner),
  signatures: (db, [id, ...fileIds]) => root(id) && fileIds.length > 0 && fileIds.length <= 25 && fileIds.every((file) => validText(file, 200)) &&
    db.prepare(`SELECT file_id,signature FROM juntas_import_applied WHERE root_id=? AND file_id IN (${fileIds.map(() => "?").join(",")})`).bind(id, ...fileIds),
  applied: (db, [id, file, signature]) => root(id) && validText(file, 200) && /^[a-f0-9]{64}$/.test(signature || "") &&
    db.prepare("INSERT INTO juntas_import_applied(root_id,file_id,signature) VALUES(?,?,?) ON CONFLICT(root_id,file_id) DO UPDATE SET signature=excluded.signature WHERE signature<>excluded.signature")
      .bind(id, file, signature),
  health: (db, args) => args.length === 0 && db.prepare("SELECT root_id,category,status,last_success_at,error_code FROM juntas_import_checkpoint ORDER BY root_id"),
  syncHealth: (_db, args, publicDb = _db) => args.length === 0 && publicDb.prepare("SELECT source,sync_status,last_successful_sync_at FROM sync_state WHERE source IN ('Padrones','Comunicados','Llamados abiertos')"),
  syncSave: (_db, [category, attempt, success, status, code], publicDb = _db) => categories.includes(category) && validDate(attempt) &&
    (success === null || validDate(success)) && ["OK", "PARTIAL"].includes(status) &&
    (code === null || code === "JUNTAS_PARTIAL_SOURCE") &&
    publicDb.prepare(`INSERT INTO sync_state(source,synced_at,last_attempt_at,last_successful_sync_at,sync_status)
      VALUES(?,'',?,?,?) ON CONFLICT(source) DO UPDATE SET
      last_attempt_at=excluded.last_attempt_at,last_successful_sync_at=excluded.last_successful_sync_at,
      sync_status=excluded.sync_status`).bind(category, attempt, success, status),
};
const reads = new Set(["prior", "noticePrior", "get", "signatures", "health", "syncHealth"]);
const firsts = new Set(["prior", "get"]);
const arity = { prior: 1, noticePrior: 1, init: 3, claim: 5, get: 1, save: 7, release: 2, partial: 3,
  applied: 3, health: 0, syncHealth: 0, syncSave: 5 };
async function readBody(request) {
  if (Number(request.headers.get("content-length") || 0) > 100_000) throw new Error("TOO_LARGE");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("INVALID_REQUEST");
  const chunks = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 100_000) { await reader.cancel(); throw new Error("TOO_LARGE"); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error("INVALID_REQUEST"); }
}

async function handleRequest(request, env, dependencies = {}) {
  let backend;
  try { backend = configuredDatabaseBackend(env); } catch { return reply({ error: "DATABASE_UNAVAILABLE" }, 503); }
  if (request.method !== "POST" || !request.headers.get("content-type")?.startsWith("application/json")) return reply({ error: "INVALID_REQUEST" }, 400);
  let payload;
  try { payload = await readBody(request); }
  catch (error) { return reply({ error: error?.message === "TOO_LARGE" ? "TOO_LARGE" : "INVALID_REQUEST" },
    error?.message === "TOO_LARGE" ? 413 : 400); }
  const { op, args } = payload || {};
  if (!Object.hasOwn(operations, op) || !Array.isArray(args) ||
      (op === "signatures" ? args.length < 2 || args.length > 26 : args.length !== arity[op]))
    return reply({ error: "INVALID_OPERATION" }, 400);
  const execute = async (database, publicDatabase = database) => {
    const statement = operations[op](database, args, publicDatabase);
    if (!statement) return reply({ error: "INVALID_ARGUMENTS" }, 400);
    const result = reads.has(op) ? firsts.has(op) ? await statement.first() : await statement.all() : await statement.run();
    return reply({ ok: true, result: reads.has(op) ? result : { meta: result.meta } });
  };
  try {
    if (backend !== "turso") return await execute(env.DB);
    if (!env.TURSO_PRIVATE_DATABASE_URL || !env.TURSO_PRIVATE_AUTH_TOKEN) return reply({ error: "PRIVATE_DATABASE_UNAVAILABLE" }, 503);
    const budget = await (dependencies.checkResourceBudget || checkTursoFreeResourceBudget)(env);
    if (!budget.ok) return reply({ error: "TURSO_RESOURCE_BUDGET_BLOCKED" }, 503);
    const [{ createClient }, { privateDatabaseFor }, { createTursoPublicDatabase, isTursoPublicOwner }] = await Promise.all([
      dependencies.createClient ? Promise.resolve({ createClient: dependencies.createClient }) : import("@libsql/client/web"),
      dependencies.privateDatabaseFor ? Promise.resolve({ privateDatabaseFor: dependencies.privateDatabaseFor }) : import("../lib/private-database-factory.ts"),
      import("./turso-public-owner.mjs")]);
    let privateClient, publicClient;
    try {
      privateClient = createClient({ url: env.TURSO_PRIVATE_DATABASE_URL, authToken: env.TURSO_PRIVATE_AUTH_TOKEN });
      const privateBindings = { AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: env.TURSO_PRIVATE_DATABASE_URL,
        TURSO_PRIVATE_AUTH_TOKEN: env.TURSO_PRIVATE_AUTH_TOKEN };
      const privateDb = privateDatabaseFor(privateBindings, () => privateClient);
      const publicOperation = op === "noticePrior" || op === "syncHealth" || op === "syncSave";
      let publicDb = privateDb;
      if (publicOperation) {
        if (op === "syncSave" && !isTursoPublicOwner(env, "Padrones y Comunicados"))
          return reply({ error: "PUBLIC_CATALOG_OWNER_NOT_CONFIGURED" }, 503);
        const token = op === "syncSave" ? env.TURSO_SYNC_AUTH_TOKEN : env.TURSO_READ_AUTH_TOKEN;
        if (!env.TURSO_DATABASE_URL || !token) return reply({ error: "PUBLIC_CATALOG_UNAVAILABLE" }, 503);
        publicClient = createClient({ url: env.TURSO_DATABASE_URL, authToken: token });
        publicDb = createTursoPublicDatabase(publicClient);
      }
      return await execute(privateDb, publicDb);
    } finally { publicClient?.close(); privateClient?.close(); }
  } catch { return reply({ error: "DATABASE_OPERATION_FAILED" }, 503); }
}

export function createJuntasCheckpointGateway(dependencies = {}) {
  return { async fetch(request, env) { return handleRequest(request, env, dependencies); } };
}

const worker = createJuntasCheckpointGateway();
export default worker;
