// Bounded, authenticated materialization of internal reminders. The caller sends
// one fixed operation, never SQL: Node never needs a broad D1 write token.
import { materializeExternalReminderBatch } from "../scripts/external-reminders.mjs";
import { configuredDatabaseBackend } from "../lib/private-auth-settings.ts";
import { checkTursoFreeResourceBudget } from "./turso-resource-budget.mjs";
import { verifyTursoProductionTargets } from "./turso-target-identity.mjs";

const reply = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const encoder = new TextEncoder();
const secrets = new Map();
const secretDigest = (secret) => {
  let digest = secrets.get(secret);
  if (!digest) { digest = crypto.subtle.digest("SHA-256", encoder.encode(secret)); if (secrets.size < 4) secrets.set(secret, digest); }
  return digest;
};

async function authorized(header, secret) {
  const token = header?.match(/^Bearer ([A-Za-z0-9_-]{32,})$/)?.[1];
  if (!secret || !token) return false;
  const [expected, actual] = await Promise.all([secretDigest(secret), crypto.subtle.digest("SHA-256", encoder.encode(token))]);
  const a = new Uint8Array(expected), b = new Uint8Array(actual);
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}

export function createNoticesReceiver(dependencies = {}) { return { async fetch(request, env) {
  if (env.DOCENTETUC_MAINTENANCE_MODE === "true") return reply({ error: "Mantenimiento." }, 503);
  const url = new URL(request.url);
  if (url.pathname !== "/api/internal/notices/reminders") return reply({ error: "No encontrado." }, 404);
  let backend;
  try { backend = configuredDatabaseBackend(env); } catch { return reply({ error: "Base de datos no disponible." }, 503); }
  const privateBackend = backend === "turso";
  if ((!env.DB && !privateBackend) || !env.NOTICES_IMPORT_SECRET || env.NOTICES_ENABLED !== "true") return reply({ error: "No configurado." }, 503);
  if (!await authorized(request.headers.get("authorization"), env.NOTICES_IMPORT_SECRET)) return reply({ error: "No autorizado." }, 401);
  if (request.method !== "POST") return reply({ error: "Método no permitido." }, 405);
  if (Number(request.headers.get("content-length") || 0) > 1_000) return reply({ error: "Solicitud demasiado grande." }, 413);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return reply({ error: "Se requiere JSON." }, 415);
  let payload;
  try { payload = await request.json(); } catch { return reply({ error: "JSON inválido." }, 400); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.mode !== "reminders")
    return reply({ error: "Operación inválida." }, 400);
  const limit = payload.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) return reply({ error: "Límite inválido." }, 400);
  let database;
  try {
    if (privateBackend) {
      const budget = await (dependencies.checkResourceBudget || checkTursoFreeResourceBudget)(env);
      if (!budget.ok) throw new Error("TURSO_RESOURCE_BUDGET_BLOCKED");
      const [{ createClient }, { privateDatabaseFor }] = await Promise.all([
        dependencies.createClient ? Promise.resolve({ createClient: dependencies.createClient }) : import("@libsql/client/web"),
        dependencies.privateDatabaseFor ? Promise.resolve({ privateDatabaseFor: dependencies.privateDatabaseFor }) : import("../lib/private-database-factory.ts"),
      ]);
      const identity = await (dependencies.verifyTursoTargets || verifyTursoProductionTargets)({
        platformToken: env.TURSO_PLATFORM_READ_TOKEN,
        private: { url: env.TURSO_PRIVATE_DATABASE_URL, token: env.TURSO_PRIVATE_AUTH_TOKEN },
        public: { url: env.TURSO_DATABASE_URL, token: env.TURSO_READ_AUTH_TOKEN },
      }, { createClient });
      if (identity?.verified !== true) throw new Error("TURSO_IDENTITY_UNAVAILABLE");
      database = privateDatabaseFor(env, createClient);
      const url = env.TURSO_DATABASE_URL?.trim(), authToken = env.TURSO_READ_AUTH_TOKEN?.trim();
      if (!url || !authToken) throw new Error("PUBLIC_CATALOG_NOT_CONFIGURED");
      let parsed;
      try { parsed = new URL(url.replace(/^libsql:/, "https:")); } catch { throw new Error("PUBLIC_CATALOG_URL_INVALID"); }
      if (!parsed.hostname || !["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash
        || parsed.protocol === "http:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) throw new Error("PUBLIC_CATALOG_URL_INVALID");
      const client = createClient({ url, authToken });
      database.catalogClient = client;
      database.catalogDb = {
        prepare(sql) {
          let args = [];
          return { bind(...values) { args = values; return { all: async () => {
            const result = await client.execute({ sql, args });
            return { results: result.rows };
          } }; } };
        },
      };
      await database.prepare("SELECT 1 FROM manual_event_push_queue LIMIT 1").first();
    } else {
      database = env.DB;
      const identity = await database.prepare("SELECT database_name,database_id FROM import_gateway_identity WHERE id=1").first();
      if (identity?.database_name !== env.NOTICES_DATABASE_NAME || identity?.database_id !== env.NOTICES_DATABASE_ID)
        return reply({ error: "D1 incorrecta." }, 503);
    }
  } catch { return reply({ error: privateBackend ? "Base privada no disponible." : "D1 no disponible." }, 503); }
  try {
    // Deduplication, per-row confirmation and resumption stay in the shared routine.
    const result = await materializeExternalReminderBatch(database, { limit, now: new Date(), catalogDb: database.catalogDb || database });
    return reply({ ok: true, ...result });
  } catch { return reply({ error: "Materialización fallida." }, 503); }
  finally { database.catalogClient?.close(); }
} }; }
const worker = createNoticesReceiver();
export default worker;
