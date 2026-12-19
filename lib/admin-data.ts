import { hasOfficialTopic, officialMetadata } from "./official-publication.ts";
import { boardItems, type BoardPublication } from "./board-view.ts";
import { parseMixedTimestamp } from "./admin-growth.ts";
import type { CommunityDatabase } from "./community.ts";

type Row = Record<string, unknown>;
const SOURCES = ["SIME", "Comunicados", "Padrones", "Llamados abiertos", "Capacitación Docente", "INFoD / AulaS-TIC", "CeNET / INET"];

export async function adminDashboard(database: CommunityDatabase, publicDatabaseOrNow: CommunityDatabase | Date = database, requestedNow = new Date()) {
  const publicDatabase = publicDatabaseOrNow instanceof Date ? database : publicDatabaseOrNow;
  const now = publicDatabaseOrNow instanceof Date ? publicDatabaseOrNow : requestedNow;
  const [users, rows, sync] = await Promise.all([
    database.prepare('SELECT COUNT(*) AS count FROM "user"').bind().first<{ count: number }>(),
    publicDatabase.prepare("SELECT id, kind, source, category, metadata, starts_at, ends_at, updated_at, source_published_at, removed_at, normalized_status FROM publications WHERE removed_at IS NULL").bind().all<BoardPublication & { source: string }>(),
    adminSyncStatus(publicDatabase),
  ]);
  const counts = { users: Number(users?.count || 0), sime: 0, acts: 0, calls: 0, communiques: 0, padrones: 0, fdci: 0, infod: 0, cenet: 0 };
  for (const row of rows.results || []) {
    const item = { kind: String(row.kind || ""), source: String(row.source || ""), category: String(row.category || ""), metadata: String(row.metadata || "") };
    if (hasOfficialTopic(item, "INSCRIPCION_SIME")) counts.sime++;
    if (hasOfficialTopic(item, "ACTO_DESIGNACION")) counts.acts++;
    if (hasOfficialTopic(item, "LLAMADO_ABIERTO")) counts.calls++;
    if (hasOfficialTopic(item, "OTRO_COMUNICADO")) counts.communiques++;
    if (hasOfficialTopic(item, "PADRON")) counts.padrones++;
    if (item.kind === "capacitacion") {
      const source = item.source.toLowerCase();
      if (/fdci|capacitaci[oó]n docente/.test(source)) counts.fdci++;
      else if (/infod|aulas.tic/.test(source)) counts.infod++;
      else if (/cenet|inet/.test(source)) counts.cenet++;
    }
  }
  const publications = rows.results || [];
  const classified = (topic: "ACTO_DESIGNACION" | "LLAMADO_ABIERTO", entity: "event" | "opportunity") => publications.filter(item => {
    if (!hasOfficialTopic(item, topic)) return false;
    const metadata = officialMetadata(item);
    return metadata ? metadata.entity === entity : !item.id.startsWith("padrones:") && Number.isFinite(Date.parse(item.starts_at || ""));
  }).length;
  const boardCounts = {
    acts: { indexed: counts.acts, classified: classified("ACTO_DESIGNACION", "event"), current: boardItems(publications, "actos", now).length },
    calls: { indexed: counts.calls, classified: classified("LLAMADO_ABIERTO", "opportunity"), current: boardItems(publications, "llamados", now).length },
  };
  counts.acts = boardCounts.acts.current;
  counts.calls = boardCounts.calls.current;
  return { counts, boardCounts, sync };
}

export async function adminSyncStatus(database: CommunityDatabase) {
  let results: Row[] = [];
  try {
    const rows = await database.prepare(`SELECT source, synced_at AS syncedAt, last_attempt_at AS lastAttemptAt,
      last_successful_sync_at AS lastSuccessfulSyncAt, sync_status AS status, item_count AS itemCount,
      error_code AS errorCode FROM sync_state ORDER BY source`).bind().all<Row>();
    results = rows.results || [];
  } catch {
    // La proyección pública de Turso no conserva item_count/error_code; el panel debe seguir disponible.
    const rows = await database.prepare(`SELECT source, synced_at AS syncedAt, last_attempt_at AS lastAttemptAt,
      last_successful_sync_at AS lastSuccessfulSyncAt, sync_status AS status FROM sync_state ORDER BY source`).bind().all<Row>();
    results = (rows.results || []).map((row) => ({
      ...row,
      itemCount: null,
      errorCode: ["OK", "PARTIAL", "UNKNOWN", "SIN DATOS"].includes(String(row.status || "").toUpperCase()) ? null : row.status,
    }));
  }
  const bySource = new Map(results.map((row) => [String(row.source), row]));
  return [...SOURCES.map((source) => bySource.get(source) || { source, status: "SIN DATOS", itemCount: 0 }),
    ...results.filter((row) => !SOURCES.includes(String(row.source)))].map((row) => ({
      source: String(row.source), lastAttemptAt: row.lastAttemptAt || null,
      lastSuccessfulSyncAt: row.lastSuccessfulSyncAt || null, status: String(row.status || "UNKNOWN"),
      itemCount: row.itemCount == null ? null : Number(row.itemCount || 0),
      // Raw error_message may contain URLs/headers; only controlled error codes reach Admin.
      errorCode: typeof row.errorCode === "string" && /^[A-Z0-9_]{2,60}$/.test(row.errorCode) ? row.errorCode : null,
    }));
}

export async function adminUsers(database: CommunityDatabase, search = "", now = new Date()) {
  const term = search.trim().slice(0, 120);
  const [result, sessionResult] = await Promise.all([
    database.prepare(`SELECT u.id AS id, u.name, u.email, u.createdAt AS createdAt,
      COALESCE(m.role, 'usuario') AS role
      FROM "user" u LEFT JOIN community_moderators m ON m.user_id=u.id
      WHERE (?='' OR u.email LIKE ? OR u.name LIKE ?)`)
      .bind(term, `%${term}%`, `%${term}%`).all<Row>(),
    database.prepare('SELECT userId, expiresAt FROM "session"').bind().all<Row>(),
  ]);
  const nonExpired = new Set<string>();
  for (const session of sessionResult.results || []) {
    const expires = parseMixedTimestamp(session.expiresAt);
    const userId = typeof session.userId === "string" ? session.userId : "";
    if (userId && expires !== null && expires > now.getTime()) nonExpired.add(userId);
  }
  return (result.results || []).map((row) => ({
    name: row.name, email: row.email, createdAt: row.createdAt,
    // Better Auth does not persist a reliable last-access timestamp. Do not infer one from session refresh.
    lastAccess: null,
    status: nonExpired.has(String(row.id || "")) ? "Con sesión no vencida" : "Sin sesión vigente",
    role: row.role,
  })).sort((a, b) => (parseMixedTimestamp(b.createdAt) ?? 0) - (parseMixedTimestamp(a.createdAt) ?? 0)).slice(0, 100);
}

export async function adminPublications(database: CommunityDatabase, filters: URLSearchParams) {
  const read = (key: string) => (filters.get(key) || "").trim().slice(0, 100);
  const source = read("source"), status = read("status"), board = read("board"), level = read("level"), since = read("since"), kind = read("kind");
  const page = Math.min(1000, Math.max(0, Number.parseInt(read("page"), 10) || 0));
  const clauses = ["removed_at IS NULL"], values: unknown[] = [];
  for (const [column, value] of [["source", source], ["normalized_status", status], ["junta", board], ["level", level], ["kind", kind]]) {
    if (value) { clauses.push(["source", "junta", "level"].includes(column) ? `${column} LIKE ?` : `${column}=?`); values.push(["source", "junta", "level"].includes(column) ? `%${value}%` : value); }
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(since)) { clauses.push("COALESCE(source_published_at, updated_at)>=?"); values.push(since); }
  const result = await database.prepare(`SELECT title, kind, category, source, source_published_at AS publishedAt,
    official_url AS url, normalized_status AS status, updated_at AS updatedAt, metadata
    FROM publications WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC LIMIT 50 OFFSET ?`)
    .bind(...values, page * 50).all<Row>();
  return (result.results || []).map((row) => {
    const item = { kind: String(row.kind), category: String(row.category), source: String(row.source), metadata: String(row.metadata || "") };
    const type = item.kind === "capacitacion" ? "Capacitación"
      : item.kind === "informacion" ? "Información útil"
      : hasOfficialTopic(item, "ACTO_DESIGNACION") ? "Acto de designación"
      : hasOfficialTopic(item, "LLAMADO_ABIERTO") ? "Llamado abierto"
      : hasOfficialTopic(item, "PADRON") ? "Padrón"
      : hasOfficialTopic(item, "INSCRIPCION_SIME") ? "Inscripción SIME"
      : item.kind === "vacante" ? "Procedimiento pendiente" : "Comunicado";
    return { title: row.title, type, source: row.source, publishedAt: row.publishedAt || null,
      url: typeof row.url === "string" && row.url.startsWith("https://") ? row.url : null,
      status: row.status, updatedAt: row.updatedAt };
  });
}

export async function adminAIStatus(database: CommunityDatabase, settings: Record<string, string | undefined>) {
  const usage = await database.prepare("SELECT COALESCE(SUM(request_count),0) AS count FROM ai_rate_limits WHERE expires_at>?")
    .bind(new Date().toISOString()).first<{ count: number }>();
  return { provider: settings.AI_PROVIDER || "No configurado", model: settings.AI_MODEL || "No configurado",
    available: Boolean(settings.AI_PROVIDER && settings.AI_MODEL && settings.AI_API_KEY),
    recentRequests: Number(usage?.count || 0), requestWindow: "ventana activa de 15 minutos",
    recentErrors: "No se conserva un historial de errores de IA.",
    webFallback: settings.AI_WEB_SEARCH_PROVIDER || "Desactivado" };
}

export async function adminNotificationStatus(database: CommunityDatabase, settings: Record<string, string | undefined>) {
  const [rows, errors] = await Promise.all([
    database.prepare(`SELECT status, COUNT(*) AS count,
      MAX(attempted_at) AS lastAttemptAt, MAX(accepted_at) AS lastAcceptedAt
      FROM push_deliveries GROUP BY status`).bind().all<{ status: string; count: number;
        lastAttemptAt: string | null; lastAcceptedAt: string | null }>(),
    database.prepare("SELECT failure_reason AS code FROM push_deliveries WHERE status='failed' ORDER BY attempted_at DESC LIMIT 5")
      .bind().all<{ code: string | null }>(),
  ]);
  const deliveries = Object.fromEntries((rows.results || []).map((row) => [row.status, Number(row.count)]));
  const mode = settings.PUSH_DISPATCH_MODE === "disabled" ? "disabled"
    : settings.PUSH_DISPATCH_MODE === "external" ? "external"
    : settings.VAPID_PUBLIC_KEY && settings.VAPID_PRIVATE_KEY && settings.VAPID_SUBJECT ? "worker" : "disabled";
  return { mode, workerDispatchEnabled: mode === "worker", externalExecutionVerified: false,
    simulation: "Solo disponible en canary; no hay registro de ensayos en esta base.", deliveries,
    recentErrorCodes: (errors.results || []).map((row) => row.code).filter((code): code is string =>
      typeof code === "string" && /^[A-Z0-9_]{2,60}$/.test(code)),
    lastAttemptAt: (rows.results || []).map((row) => row.lastAttemptAt).filter(Boolean).sort().at(-1) || null,
    lastAcceptedAt: (rows.results || []).map((row) => row.lastAcceptedAt).filter(Boolean).sort().at(-1) || null,
    lastJobRunAt: null };
}

export function adminConfiguration(settings: Record<string, string | undefined>, databaseAvailable: boolean) {
  return { databaseAvailable, pushMode: settings.PUSH_DISPATCH_MODE === "disabled" ? "disabled"
    : settings.PUSH_DISPATCH_MODE === "external" ? "external" : "worker",
    legacySyncPaused: settings.LEGACY_SYNC_PAUSED === "true",
    note: "Esta vista no cambia sincronizadores, cron ni credenciales." };
}
