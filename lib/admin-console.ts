import { adminAIStatus, adminConfiguration, adminNotificationStatus, adminUsers } from "./admin-data.ts";
import { checkTursoFreeResourceBudget } from "../workers/turso-resource-budget.mjs";
import { ANDROID_APP_PACKAGE, ANDROID_TESTER_SUPPORT_EMAIL, GOOGLE_PLAY_APP_URL, GOOGLE_PLAY_TESTING_URL } from "./pwa-install.ts";
import type { CommunityDatabase } from "./community.ts";

type Row = Record<string, unknown>;
type Settings = Record<string, string | undefined>;

const CORE_SOURCES = ["SIME", "Padrones y Comunicados", "Llamados abiertos", "Padrones", "Comunicados", "Capacitación Docente", "INFoD / AulaS-TIC", "CeNET / INET", "Información oficial Tucumán"] as const;
const TRAINING_ACTIVE = new Set(["ACTIVE", "UPCOMING"]);
const TRAINING_CLOSED = new Set(["CLOSED", "EXPIRED", "REMOVED_FROM_SOURCE"]);
const SOURCE_LABELS: Record<string, string> = {
  SIME: "SIME",
  "Padrones y Comunicados": "Juntas · padrones y comunicados",
  "Llamados abiertos": "Juntas · llamados abiertos (registro anterior)",
  Padrones: "Juntas · padrones (registro anterior)",
  Comunicados: "Juntas · comunicados (registro anterior)",
  "Capacitación Docente": "FDCI · Capacitación Docente",
  "INFoD / AulaS-TIC": "INFoD / AulaS-TIC",
  "CeNET / INET": "CeNET / INET",
  "Información oficial Tucumán": "Información oficial de Tucumán",
  Resoluciones: "Juntas · resoluciones",
};

function numberValue(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}
function textValue(value: unknown, max = 500) {
  return typeof value === "string" ? value.normalize("NFC").slice(0, max) : "";
}
function ternaryValue(value: unknown) {
  return value === 1 || value === "1" || value === true ? true : false;
}
function parseTimestamp(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return Number.NaN;
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.trim().replace(" ", "T")}Z`);
}
function isoOrNull(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string" && value.trim()) return value;
  return null;
}
function temporalThreshold(sample: unknown, now: number) {
  if (typeof sample === "number") return now;
  const value = String(sample ?? "");
  return /^\d+$/.test(value) ? now : new Date(now).toISOString();
}

async function allRows<T>(database: CommunityDatabase, sql: string, ...args: unknown[]): Promise<T[]> {
  try {
    const result = await database.prepare(sql).bind(...args).all<T>();
    return result.results || [];
  } catch { return []; }
}
async function firstRow<T>(database: CommunityDatabase, sql: string, ...args: unknown[]): Promise<T | null> {
  const rows = await allRows<T>(database, sql, ...args);
  return rows[0] || null;
}
async function countRows(database: CommunityDatabase, sql: string, ...args: unknown[]) {
  const row = await firstRow<{ count: unknown }>(database, sql, ...args);
  return numberValue(row?.count);
}

function backendLabel(value: string | undefined) {
  const normalized = (value || "").trim().toLowerCase();
  if (normalized === "turso") return "Turso";
  if (normalized === "d1") return "D1";
  return value?.trim() || "No especificado";
}

// ---------- Shared public catalog summaries ----------
type PublicAggregate = { source: string; kind: string; category: string; status: string; count: number };

async function publicationAggregates(publicDatabase: CommunityDatabase): Promise<PublicAggregate[]> {
  const rows = await allRows<Row>(publicDatabase,
    `SELECT source, kind, category, normalized_status AS status, COUNT(*) AS count
     FROM publications WHERE removed_at IS NULL
     GROUP BY source, kind, category, normalized_status`);
  return rows.map((row) => ({
    source: textValue(row.source, 160), kind: textValue(row.kind, 40),
    category: textValue(row.category, 160), status: textValue(row.status, 40).toUpperCase() || "UNKNOWN",
    count: numberValue(row.count),
  }));
}

function opportunitySummary(aggregates: PublicAggregate[]) {
  const sum = (predicate: (row: PublicAggregate) => boolean) => aggregates.filter(predicate).reduce((total, row) => total + row.count, 0);
  const simeTotal = sum((row) => row.source === "SIME");
  const simeActive = sum((row) => row.source === "SIME" && TRAINING_ACTIVE.has(row.status));
  const simeReview = sum((row) => row.source === "SIME" && row.category === "Procedimiento pendiente de verificar");
  const actsTotal = sum((row) => row.category === "Actos de designación");
  const callsTotal = sum((row) => row.category === "Llamado abierto" || row.category === "Llamados abiertos");
  const callsActive = sum((row) => (row.category === "Llamado abierto" || row.category === "Llamados abiertos") && TRAINING_ACTIVE.has(row.status));
  const padronesTotal = sum((row) => row.category === "Padrones");
  const comunicadosTotal = sum((row) => row.category === "Comunicados");
  const pendingClassification = sum((row) => row.category === "Clasificación pendiente");
  const boardOther = sum((row) => row.source === "Padrones y Comunicados" && !["Actos de designación", "Llamado abierto", "Llamados abiertos", "Padrones", "Comunicados", "Clasificación pendiente"].includes(row.category));
  return {
    total: sum(() => true),
    sime: { total: simeTotal, active: simeActive, toReview: simeReview },
    acts: { total: actsTotal, current: sum((row) => row.category === "Actos de designación" && TRAINING_ACTIVE.has(row.status)) },
    calls: { total: callsTotal, active: callsActive },
    padrones: { total: padronesTotal },
    comunicados: { total: comunicadosTotal },
    boardsOther: { total: boardOther },
    pendingClassification: { total: pendingClassification },
  };
}

function trainingSummary(aggregates: PublicAggregate[]) {
  const training = aggregates.filter((row) => row.kind === "capacitacion");
  const bySource = new Map<string, { source: string; label: string; total: number; active: number; upcoming: number; unknown: number; closed: number }>();
  for (const row of training) {
    const current = bySource.get(row.source) || { source: row.source, label: SOURCE_LABELS[row.source] || row.source || "Otra fuente", total: 0, active: 0, upcoming: 0, unknown: 0, closed: 0 };
    current.total += row.count;
    if (row.status === "ACTIVE") current.active += row.count;
    else if (row.status === "UPCOMING") current.upcoming += row.count;
    else if (row.status === "UNKNOWN") current.unknown += row.count;
    else if (TRAINING_CLOSED.has(row.status)) current.closed += row.count;
    bySource.set(row.source, current);
  }
  const platforms = [...bySource.values()].sort((a, b) => b.total - a.total);
  return {
    total: training.reduce((total, row) => total + row.count, 0),
    active: training.filter((row) => TRAINING_ACTIVE.has(row.status)).reduce((total, row) => total + row.count, 0),
    unknown: training.filter((row) => row.status === "UNKNOWN").reduce((total, row) => total + row.count, 0),
    closed: training.filter((row) => TRAINING_CLOSED.has(row.status)).reduce((total, row) => total + row.count, 0),
    platforms,
  };
}

async function safePublicSyncRows(publicDatabase: CommunityDatabase) {
  const rows = await allRows<Row>(publicDatabase,
    `SELECT source, synced_at AS syncedAt, last_attempt_at AS lastAttemptAt,
       last_successful_sync_at AS lastSuccessfulSyncAt, sync_status AS status
     FROM sync_state ORDER BY source`);
  return rows.map((row) => ({
    source: textValue(row.source, 160),
    syncedAt: isoOrNull(row.syncedAt),
    lastAttemptAt: isoOrNull(row.lastAttemptAt),
    lastSuccessfulSyncAt: isoOrNull(row.lastSuccessfulSyncAt),
    status: textValue(row.status, 40).toUpperCase() || "UNKNOWN",
  }));
}

function sourceHealth(row: { source: string; syncedAt: string | null; lastAttemptAt: string | null; lastSuccessfulSyncAt: string | null; status: string }, now: number) {
  const status = row.status.toUpperCase();
  if (status === "OK") {
    const success = parseTimestamp(row.lastSuccessfulSyncAt || row.syncedAt);
    if (!Number.isFinite(success)) return { state: "attention" as const, label: "Sin éxito registrado", reason: "No hay última ejecución exitosa." };
    if (now - success > 48 * 60 * 60_000) return { state: "attention" as const, label: "Actualización antigua", reason: "La última ejecución exitosa tiene más de 48 horas." };
    return { state: "operational" as const, label: "Operativa", reason: "Última ejecución exitosa reciente." };
  }
  if (status === "PARTIAL") return { state: "attention" as const, label: "Recorrido parcial", reason: "La última ejecución no completó todo el recorrido." };
  if (status === "UNKNOWN" || status === "SIN DATOS") return { state: "unknown" as const, label: "Sin verificación", reason: "No hay estado reciente para esta fuente." };
  return { state: "attention" as const, label: "Requiere atención", reason: status === "UNKNOWN" ? "Estado desconocido." : "La última sincronización no finalizó correctamente." };
}

function buildSources(syncRows: Awaited<ReturnType<typeof safePublicSyncRows>>, aggregates: PublicAggregate[], now: number) {
  const bySource = new Map<string, number>();
  for (const row of aggregates) bySource.set(row.source, (bySource.get(row.source) || 0) + row.count);
  const seen = new Set(syncRows.map((row) => row.source));
  const rows = [...syncRows];
  for (const source of CORE_SOURCES) if (!seen.has(source)) rows.push({ source, syncedAt: null, lastAttemptAt: null, lastSuccessfulSyncAt: null, status: "SIN DATOS" });
  return rows.map((row) => ({
    source: row.source,
    label: SOURCE_LABELS[row.source] || row.source,
    status: row.status,
    health: sourceHealth(row, now),
    lastAttemptAt: row.lastAttemptAt,
    lastSuccessfulSyncAt: row.lastSuccessfulSyncAt,
    syncedAt: row.syncedAt,
    itemCount: bySource.get(row.source) ?? null,
    recordsCreated: null as number | null,
    recordsUpdated: null as number | null,
    recordsRemoved: null as number | null,
    historyAvailable: false,
    errorCode: /^[A-Z0-9_]{2,60}$/.test(row.status) && !["OK", "PARTIAL", "UNKNOWN", "SIN DATOS"].includes(row.status) ? row.status : null,
  })).sort((a, b) => a.source.localeCompare(b.source, "es"));
}

// ---------- Resource usage (cached in the Worker isolate) ----------
const RESOURCE_META: Record<string, { label: string; unit: string }> = {
  rows_read: { label: "Filas leídas", unit: "filas" },
  rows_written: { label: "Filas escritas", unit: "filas" },
  storage_bytes: { label: "Almacenamiento", unit: "bytes" },
  bytes_synced: { label: "Datos sincronizados", unit: "bytes" },
};
const RESOURCE_REASONS: Record<string, string> = {
  PLATFORM_TOKEN_REQUIRED: "No hay credencial de lectura de plataforma configurada en este entorno.",
  BUDGET_CONFIGURATION_INVALID: "La configuración de lectura de consumo no es válida.",
  ORG_USAGE_FORBIDDEN: "La credencial no tiene permiso para consultar el consumo de la organización.",
  USAGE_API_UNAVAILABLE: "La API de consumo de Turso no respondió en este momento.",
  USAGE_RESPONSE_INVALID: "La respuesta de consumo de Turso no tuvo el formato esperado.",
  SUBSCRIPTION_API_UNAVAILABLE: "No se pudo verificar el plan contratado.",
  SUBSCRIPTION_RESPONSE_INVALID: "La respuesta del plan contratado no tuvo el formato esperado.",
  FREE_PLAN_REQUIRED: "El plan consultado no coincide con el plan gratuito configurado.",
  OVERAGES_MUST_BE_DISABLED: "El plan tiene cargos por exceso habilitados; revisar configuración.",
  USAGE_METRIC_MISSING: "La API de Turso no informó todas las métricas necesarias.",
  USAGE_HEADROOM_LOW: "El consumo superó el umbral de resguardo configurado.",
};

export type AdminResourceUsage = {
  available: boolean;
  source: string;
  checkedAt: string;
  plan: string | null;
  freeTier: boolean | null;
  overages: boolean | null;
  reason: string | null;
  message: string;
  metrics: { key: string; label: string; unit: string; used: number; limit: number; remaining: number; percent: number }[];
};

let resourceCache: { expiresAt: number; value: AdminResourceUsage } | null = null;

export async function adminResourceUsage(settings: Settings, options: { fetcher?: typeof fetch; now?: number; bypassCache?: boolean } = {}): Promise<AdminResourceUsage> {
  const now = options.now ?? Date.now();
  if (!options.fetcher && !options.bypassCache && resourceCache && resourceCache.expiresAt > now) return resourceCache.value;
  let result: {
    ok?: boolean; organization?: string; plan?: string; freeTier?: boolean; overages?: boolean; reason?: string;
    metrics?: { name: string; used: number; limit: number; remaining: number; percent: number }[];
  };
  try {
    result = await checkTursoFreeResourceBudget(settings, options.fetcher || fetch) as typeof result;
  } catch {
    result = { ok: false, reason: "USAGE_API_UNAVAILABLE" };
  }
  const metrics = (result.metrics || []).map((metric) => ({
    key: metric.name,
    label: RESOURCE_META[metric.name]?.label || metric.name,
    unit: RESOURCE_META[metric.name]?.unit || "unidades",
    used: numberValue(metric.used), limit: numberValue(metric.limit), remaining: numberValue(metric.remaining), percent: numberValue(metric.percent),
  }));
  const reason = result.ok ? null : (result.reason || "USAGE_API_UNAVAILABLE");
  const value: AdminResourceUsage = {
    available: Boolean(result.ok), source: "API de organización de Turso", checkedAt: new Date(now).toISOString(),
    plan: result.plan || null, freeTier: result.freeTier ?? null, overages: result.overages ?? null,
    reason, message: result.ok ? "Consumo verificado con la API de Turso." : (RESOURCE_REASONS[reason || ""] || "No se pudo verificar el consumo en este momento."),
    metrics,
  };
  if (!options.fetcher && !options.bypassCache) resourceCache = { expiresAt: now + 5 * 60_000, value };
  return value;
}

// ---------- Recent activity / security ----------
const ACTION_LABELS: Record<string, string> = {
  create_candidate: "Creó una candidata", create_draft: "Creó un borrador", edit: "Editó contenido", approve: "Aprobó contenido",
  publish: "Publicó contenido", reject: "Rechazó contenido", archive: "Archivó contenido", reopen: "Reabrió contenido",
  feature: "Destacó contenido", unfeature: "Quitó destaque", source_add: "Agregó una fuente", source_remove: "Quitó una fuente",
  create: "Creó un aviso", manual_approved: "Aprobó una revisión preventiva", manual_rejected: "Rechazó una revisión preventiva",
  hide: "Ocultó contenido", restore: "Restauró contenido", remove: "Eliminó contenido", block: "Restringió una cuenta", resolve: "Resolvió un reporte", dismiss: "Descartó un reporte",
};

export async function adminRecentActivity(database: CommunityDatabase, limit = 24) {
  const [news, notices, premod, moderation] = await Promise.all([
    allRows<Row>(database, `SELECT e.action, COALESCE(u.name,'Sistema') AS actor, e.created_at AS createdAt
      FROM news_events e LEFT JOIN "user" u ON u.id=e.actor_user_id ORDER BY e.created_at DESC LIMIT 12`),
    allRows<Row>(database, `SELECT e.action, COALESCE(u.name,'Administrador') AS actor, e.created_at AS createdAt
      FROM admin_notice_events e LEFT JOIN "user" u ON u.id=e.actor_user_id ORDER BY e.created_at DESC LIMIT 8`),
    allRows<Row>(database, `SELECT e.action, CASE WHEN e.actor_user_id IS NULL THEN 'Sistema' ELSE COALESCE(u.name,'Administrador') END AS actor,
      e.created_at AS createdAt FROM community_pre_moderation_events e LEFT JOIN "user" u ON u.id=e.actor_user_id
      ORDER BY e.created_at DESC LIMIT 8`),
    allRows<Row>(database, `SELECT action, created_at AS createdAt FROM community_moderation_events ORDER BY created_at DESC LIMIT 8`),
  ]);
  const items = [
    ...news.map((row) => ({ area: "Noticias", action: textValue(row.action, 60), actionLabel: ACTION_LABELS[textValue(row.action)] || "Actividad editorial", actor: textValue(row.actor, 120) || "Sistema", createdAt: isoOrNull(row.createdAt) })),
    ...notices.map((row) => ({ area: "Avisos", action: textValue(row.action, 60), actionLabel: ACTION_LABELS[textValue(row.action)] || "Actualizó un aviso", actor: textValue(row.actor, 120) || "Administrador", createdAt: isoOrNull(row.createdAt) })),
    ...premod.map((row) => ({ area: "Comunidad", action: textValue(row.action, 60), actionLabel: ACTION_LABELS[textValue(row.action)] || "Revisión preventiva", actor: textValue(row.actor, 120) || "Sistema", createdAt: isoOrNull(row.createdAt) })),
    ...moderation.map((row) => ({ area: "Comunidad", action: textValue(row.action, 60), actionLabel: ACTION_LABELS[textValue(row.action)] || "Moderación", actor: "Administrador", createdAt: isoOrNull(row.createdAt) })),
  ];
  return items.filter((item) => item.createdAt).sort((a, b) => (parseTimestamp(b.createdAt) || 0) - (parseTimestamp(a.createdAt) || 0)).slice(0, limit);
}

// ---------- Overview ----------
export async function adminConsoleOverview(database: CommunityDatabase, publicDatabase: CommunityDatabase, settings: Settings, now = new Date()) {
  const sessionSample = await firstRow<{ value: unknown }>(database, 'SELECT expiresAt AS value FROM "session" LIMIT 1');
  const sessionThreshold = temporalThreshold(sessionSample?.value, now.getTime());
  const [aggregates, syncRows, usersCount, profilesCount, linkedInstallationsCount, publicProfilesCount,
    communityPostsCount, communityCommentsCount, openReportsCount, pendingPreModerationCount,
    activeSessions, newsCounts, newsSync, newsAuto, notices, activePushSubscriptions,
    savedPublicationsCount, manualEventsCount, notifications, activity, resources] = await Promise.all([
    publicationAggregates(publicDatabase),
    safePublicSyncRows(publicDatabase),
    countRows(database, 'SELECT COUNT(*) AS count FROM "user"'),
    countRows(database, 'SELECT COUNT(*) AS count FROM profiles'),
    countRows(database, 'SELECT COUNT(*) AS count FROM account_installations'),
    countRows(database, 'SELECT COUNT(*) AS count FROM public_profiles'),
    countRows(database, 'SELECT COUNT(*) AS count FROM community_posts'),
    countRows(database, 'SELECT COUNT(*) AS count FROM community_comments'),
    countRows(database, "SELECT COUNT(*) AS count FROM community_reports WHERE status='open'"),
    countRows(database, "SELECT COUNT(*) AS count FROM community_pre_moderation WHERE decision='pending_review'"),
    countRows(database, 'SELECT COUNT(DISTINCT userId) AS count FROM "session" WHERE expiresAt>?', sessionThreshold),
    allRows<Row>(database, 'SELECT status, COUNT(*) AS count FROM news_items GROUP BY status'),
    firstRow<Row>(database, 'SELECT last_attempt_at AS lastAttemptAt, last_successful_at AS lastSuccessfulAt, status, pending_candidates AS pendingCandidates FROM news_sync_status WHERE id=1'),
    firstRow<Row>(database, 'SELECT auto_publish_enabled AS enabled, policy_version AS policyVersion, updated_at AS updatedAt FROM news_automation_control WHERE id=1'),
    countRows(database, 'SELECT COUNT(*) AS count FROM admin_notices WHERE active=1'),
    countRows(database, 'SELECT COUNT(*) AS count FROM push_subscriptions WHERE active=1'),
    countRows(database, 'SELECT COUNT(*) AS count FROM saved_publications'),
    countRows(database, 'SELECT COUNT(*) AS count FROM manual_events'),
    adminNotificationStatus(database, settings),
    adminRecentActivity(database, 10),
    adminResourceUsage(settings, { now: now.getTime() }),
  ]);
  const news = Object.fromEntries(newsCounts.map((row) => [textValue(row.status, 30) || "unknown", numberValue(row.count)]));
  const opportunities = opportunitySummary(aggregates);
  const trainings = trainingSummary(aggregates);
  const sources = buildSources(syncRows, aggregates, now.getTime());
  const operationalSources = sources.filter((row) => row.health.state === "operational").length;
  const attentionSources = sources.filter((row) => row.health.state === "attention").length;
  const failedDeliveries = numberValue(notifications.deliveries.failed);
  const tasks = [
    { id: "news-candidates", label: "Noticias candidatas pendientes de revisión", count: numberValue(news.candidate), detail: "Revisar, editar o descartar candidatas en Noticias.", section: "news", tone: numberValue(news.candidate) > 0 ? "warning" : "ok" },
    { id: "news-unknown", label: "Publicaciones pendientes de aprobación", count: numberValue(news.approved), detail: "Noticias aprobadas todavía no publicadas.", section: "news", tone: numberValue(news.approved) > 0 ? "warning" : "ok" },
    { id: "community-reports", label: "Reportes de Comunidad abiertos", count: openReportsCount, detail: "Revisar reportes pendientes de moderación.", section: "community", tone: openReportsCount > 0 ? "warning" : "ok" },
    { id: "community-pre", label: "Contenidos en revisión preventiva", count: pendingPreModerationCount, detail: "Aprobar, rechazar o restringir participación.", section: "community", tone: pendingPreModerationCount > 0 ? "warning" : "ok" },
    { id: "sources", label: "Fuentes que requieren atención", count: attentionSources, detail: "Revisar fuentes parciales, antiguas o sin éxito reciente.", section: "sources", tone: attentionSources > 0 ? "warning" : "ok" },
    { id: "push", label: "Entregas push fallidas registradas", count: failedDeliveries, detail: "Revisar errores y estado del servicio de notificaciones.", section: "notifications", tone: failedDeliveries > 0 ? "danger" : "ok" },
  ];
  const newsAutoEnabled = ternaryValue(newsAuto?.enabled);
  return {
    generatedAt: now.toISOString(),
    counts: {
      users: usersCount, activeSessions, profiles: profilesCount,
      linkedInstallations: linkedInstallationsCount, publicProfiles: publicProfilesCount,
      communityPosts: communityPostsCount, communityComments: communityCommentsCount,
      openReports: openReportsCount, pendingPreModeration: pendingPreModerationCount,
      newsPublished: numberValue(news.published), newsCandidates: numberValue(news.candidate), newsApproved: numberValue(news.approved),
      newsRejected: numberValue(news.rejected), newsArchived: numberValue(news.archived),
      activeNotices: notices, pushSubscriptionsActive: activePushSubscriptions,
      savedPublications: savedPublicationsCount, manualEvents: manualEventsCount,
    },
    opportunities, trainings, sources: { rows: sources, operational: operationalSources, attention: attentionSources },
    services: {
      publicCatalog: { status: attentionSources === 0 ? "operational" : "attention", detail: `${operationalSources} de ${sources.length} fuentes operativas` },
      news: {
        status: String(newsSync?.status || "unknown"),
        lastAttemptAt: isoOrNull(newsSync?.lastAttemptAt), lastSuccessfulAt: isoOrNull(newsSync?.lastSuccessfulAt),
        pendingCandidates: numberValue(newsSync?.pendingCandidates), autoPublishEnabled: newsAutoEnabled,
        policyVersion: textValue(newsAuto?.policyVersion, 60) || "No disponible",
      },
      notifications: {
        mode: notifications.mode, workerDispatchEnabled: notifications.workerDispatchEnabled,
        deliveries: notifications.deliveries, lastAcceptedAt: notifications.lastAcceptedAt, lastAttemptAt: notifications.lastAttemptAt,
        recentErrorCodes: notifications.recentErrorCodes,
      },
      ai: { configured: Boolean(settings.AI_PROVIDER && settings.AI_MODEL && settings.AI_API_KEY), provider: settings.AI_PROVIDER || "No configurado", model: settings.AI_MODEL || "No configurado" },
      dataAuthority: { publicCatalog: backendLabel(settings.PUBLIC_APP_BACKEND), auth: backendLabel(settings.AUTH_DATABASE_BACKEND) },
    },
    tasks,
    recent: activity,
    resources,
  };
}

// ---------- Users ----------
export async function adminUsersDirectory(database: CommunityDatabase, search = "", now = new Date()) {
  const term = search.trim().slice(0, 120);
  const sessionSample = await firstRow<{ value: unknown }>(database, 'SELECT expiresAt AS value FROM "session" LIMIT 1');
  const sessionThreshold = temporalThreshold(sessionSample?.value, now.getTime());
  let rows: Row[] = [];
  try {
    rows = await allRows<Row>(database, `SELECT u.name, u.email, u.createdAt,
      CASE WHEN EXISTS (SELECT 1 FROM "session" s WHERE s.userId=u.id AND s.expiresAt>?) THEN 1 ELSE 0 END AS activeSession,
      COALESCE(m.role, 'usuario') AS role,
      CASE WHEN p.user_id IS NOT NULL THEN 1 ELSE 0 END AS hasPrivateProfile,
      CASE WHEN pp.user_id IS NOT NULL THEN 1 ELSE 0 END AS hasPublicProfile,
      CASE WHEN EXISTS (SELECT 1 FROM account a WHERE a.userId=u.id) THEN 1 ELSE 0 END AS hasGoogleAccount,
      (SELECT COUNT(*) FROM account_installations ai WHERE ai.account_id=u.id) AS linkedInstallations
      FROM "user" u
      LEFT JOIN community_moderators m ON m.user_id=u.id
      LEFT JOIN profiles p ON p.user_id=u.id
      LEFT JOIN public_profiles pp ON pp.user_id=u.id
      WHERE (?='' OR u.email LIKE ? OR u.name LIKE ?)
      ORDER BY u.createdAt DESC LIMIT 100`, sessionThreshold, term, `%${term}%`, `%${term}%`);
  } catch {
    rows = (await adminUsers(database, search)).map((row) => ({
      name: row.name, email: row.email, createdAt: row.createdAt, activeSession: String(row.status).startsWith("Con") ? 1 : 0,
      role: row.role, hasPrivateProfile: 0, hasPublicProfile: 0, hasGoogleAccount: 0, linkedInstallations: 0,
    }));
  }
  const userSample = await firstRow<{ value: unknown }>(database, 'SELECT createdAt AS value FROM "user" LIMIT 1');
  const threshold7 = temporalThreshold(userSample?.value, now.getTime() - 7 * 86_400_000);
  const threshold30 = temporalThreshold(userSample?.value, now.getTime() - 30 * 86_400_000);
  const growth = await firstRow<Row>(database, `SELECT COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN createdAt>=? THEN 1 ELSE 0 END),0) AS last7,
    COALESCE(SUM(CASE WHEN createdAt>=? THEN 1 ELSE 0 END),0) AS last30 FROM "user"`, threshold7, threshold30);
  const activeUsers = await countRows(database, 'SELECT COUNT(DISTINCT userId) AS count FROM "session" WHERE expiresAt>?', sessionThreshold);
  const [linkedInstallations, privateProfiles, publicProfiles] = await Promise.all([
    countRows(database, 'SELECT COUNT(*) AS count FROM account_installations'),
    countRows(database, 'SELECT COUNT(*) AS count FROM profiles'),
    countRows(database, 'SELECT COUNT(*) AS count FROM public_profiles'),
  ]);
  const items = rows.map((row) => ({
    name: textValue(row.name, 120) || "Sin nombre", email: textValue(row.email, 254),
    createdAt: isoOrNull(row.createdAt), status: ternaryValue(row.activeSession) ? "Sesión vigente" : "Sin sesión vigente",
    role: textValue(row.role, 30) || "usuario", lastAccess: null as string | null,
    hasPrivateProfile: ternaryValue(row.hasPrivateProfile), hasPublicProfile: ternaryValue(row.hasPublicProfile),
    hasGoogleAccount: ternaryValue(row.hasGoogleAccount), linkedInstallations: numberValue(row.linkedInstallations),
  }));
  return {
    items,
    stats: {
      total: numberValue(growth?.total), activeSessions: activeUsers, last7: numberValue(growth?.last7), last30: numberValue(growth?.last30),
      admins: items.filter((item) => item.role === "admin").length, moderators: items.filter((item) => item.role === "moderator").length,
      linkedInstallations, privateProfiles, publicProfiles,
    },
    generatedAt: now.toISOString(),
  };
}

// ---------- Opportunities ----------
export async function adminOpportunities(publicDatabase: CommunityDatabase, filters: URLSearchParams, now = new Date()) {
  const tab = (["sime", "actos", "llamados", "padrones", "comunicados", "juntas_otros", "all"].includes(filters.get("tab") || "") ? filters.get("tab") : "sime") as "sime" | "actos" | "llamados" | "padrones" | "comunicados" | "juntas_otros" | "all";
  const status = (filters.get("status") || "").trim().slice(0, 40).toUpperCase();
  const query = (filters.get("q") || "").trim().slice(0, 100);
  const page = Math.min(1000, Math.max(0, Number.parseInt(filters.get("page") || "0", 10) || 0));
  const aggregates = await publicationAggregates(publicDatabase);
  const summary = opportunitySummary(aggregates);
  const clauses = ["removed_at IS NULL"];
  const values: unknown[] = [];
  if (tab === "sime") clauses.push("source='SIME'");
  else if (tab === "actos") clauses.push("category='Actos de designación' AND source='Padrones y Comunicados'");
  else if (tab === "llamados") clauses.push("category IN ('Llamado abierto','Llamados abiertos')");
  else if (tab === "padrones") clauses.push("category='Padrones'");
  else if (tab === "comunicados") clauses.push("category='Comunicados'");
  else if (tab === "juntas_otros") clauses.push("source='Padrones y Comunicados' AND category NOT IN ('Actos de designación','Llamados abiertos','Padrones','Comunicados')");
  if (/^[A-Z_]{2,40}$/.test(status)) { clauses.push("normalized_status=?"); values.push(status); }
  if (query) { clauses.push("(title LIKE ? OR source LIKE ? OR category LIKE ?)"); values.push(`%${query}%`, `%${query}%`, `%${query}%`); }
  const rows = await allRows<Row>(publicDatabase, `SELECT id, title, kind, category, source, junta, level, location, character,
    normalized_status AS status, source_status AS sourceStatus, starts_at AS startsAt, ends_at AS endsAt, official_url AS officialUrl,
    source_published_at AS sourcePublishedAt, updated_at AS updatedAt, metadata
    FROM publications WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC LIMIT 41 OFFSET ?`, ...values, page * 40);
  const items = rows.slice(0, 40).map((row) => {
    const source = textValue(row.source, 160), category = textValue(row.category, 160), normalizedStatus = textValue(row.status, 40).toUpperCase() || "UNKNOWN";
    const issues: string[] = [];
    const url = textValue(row.officialUrl, 2048);
    if (!/^https:\/\//i.test(url)) issues.push("Sin enlace oficial HTTPS");
    if (source === "SIME" && TRAINING_ACTIVE.has(normalizedStatus) && !row.endsAt) issues.push("Sin fecha de cierre informada");
    if (category === "Clasificación pendiente") issues.push("Clasificación pendiente");
    if (source !== "Padrones y Comunicados" && normalizedStatus === "UNKNOWN") issues.push("Vigencia no confirmada");
    const metadata = (() => { try { return JSON.parse(textValue(row.metadata, 20_000) || "{}") as Record<string, unknown>; } catch { return {}; } })();
    return {
      id: textValue(row.id, 240), title: textValue(row.title, 300) || "Sin título", kind: textValue(row.kind, 40), category,
      source, sourceLabel: SOURCE_LABELS[source] || source, junta: textValue(row.junta, 120), level: textValue(row.level, 80),
      location: textValue(row.location, 160), character: textValue(row.character, 80), status: normalizedStatus,
      sourceStatus: textValue(row.sourceStatus, 80), startsAt: isoOrNull(row.startsAt), endsAt: isoOrNull(row.endsAt),
      officialUrl: /^https:\/\//i.test(url) ? url : null, sourcePublishedAt: isoOrNull(row.sourcePublishedAt),
      updatedAt: isoOrNull(row.updatedAt), issues,
      dateStatus: textValue(metadata.dateStatus, 40) || null,
    };
  });
  const simeMissingEnd = await countRows(publicDatabase, `SELECT COUNT(*) AS count FROM publications WHERE removed_at IS NULL
    AND source='SIME' AND normalized_status IN ('ACTIVE','UPCOMING') AND (ends_at IS NULL OR ends_at='')`);
  const issues = [
    { id: "sime-missing-end", label: "Inscripciones SIME activas sin fecha de cierre", count: simeMissingEnd, detail: "Registros activos que no informan fecha de cierre; conviene verificar en SIME antes de difundir." },
    { id: "pending-classification", label: "Documentos de Juntas con clasificación pendiente", count: summary.pendingClassification.total, detail: "Publicaciones de Juntas que aún requieren clasificación editorial." },
    { id: "training-unknown", label: "Capacitaciones sin fecha confirmada", count: (await trainingSummary(aggregates)).unknown, detail: "Registros históricos o con fechas no confirmadas por la fuente; no se presentan como aperturas vigentes." },
  ].filter((item) => item.count > 0);
  return {
    tab, status: status || null, q: query, page, hasMore: rows.length > 40,
    items, summary, issues,
    generatedAt: now.toISOString(),
  };
}

// ---------- Trainings ----------
export async function adminTrainings(privateDatabase: CommunityDatabase, publicDatabase: CommunityDatabase, filters: URLSearchParams, now = new Date()) {
  const source = (filters.get("source") || "").trim().slice(0, 100);
  const status = (filters.get("status") || "").trim().slice(0, 40).toUpperCase();
  const query = (filters.get("q") || "").trim().slice(0, 100);
  const page = Math.min(1000, Math.max(0, Number.parseInt(filters.get("page") || "0", 10) || 0));
  const [aggregates, syncRows] = await Promise.all([publicationAggregates(publicDatabase), safePublicSyncRows(publicDatabase)]);
  const summary = trainingSummary(aggregates);
  const clauses = ["kind='capacitacion'", "removed_at IS NULL"];
  const values: unknown[] = [];
  if (source) { clauses.push("source LIKE ?"); values.push(`%${source}%`); }
  if (/^[A-Z_]{2,40}$/.test(status)) { clauses.push("normalized_status=?"); values.push(status); }
  if (query) { clauses.push("(title LIKE ? OR source LIKE ? OR category LIKE ?)"); values.push(`%${query}%`, `%${query}%`, `%${query}%`); }
  const rows = await allRows<Row>(publicDatabase, `SELECT id, title, kind, category, source, status, normalized_status AS normalizedStatus,
    starts_at AS startsAt, ends_at AS endsAt, registration_open_at AS registrationOpenAt, registration_close_at AS registrationCloseAt,
    expires_at AS expiresAt, official_url AS officialUrl, source_published_at AS sourcePublishedAt, updated_at AS updatedAt, metadata
    FROM publications WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC LIMIT 41 OFFSET ?`, ...values, page * 40);
  const items = rows.slice(0, 40).map((row) => ({
    id: textValue(row.id, 240), title: textValue(row.title, 300) || "Sin título", category: textValue(row.category, 160),
    source: textValue(row.source, 160), sourceLabel: SOURCE_LABELS[textValue(row.source, 160)] || textValue(row.source, 160),
    status: textValue(row.normalizedStatus, 40).toUpperCase() || "UNKNOWN",
    startsAt: isoOrNull(row.startsAt), endsAt: isoOrNull(row.endsAt),
    registrationOpenAt: isoOrNull(row.registrationOpenAt), registrationCloseAt: isoOrNull(row.registrationCloseAt),
    expiresAt: isoOrNull(row.expiresAt), sourcePublishedAt: isoOrNull(row.sourcePublishedAt), updatedAt: isoOrNull(row.updatedAt),
    officialUrl: /^https:\/\//i.test(textValue(row.officialUrl, 2048)) ? textValue(row.officialUrl, 2048) : null,
  }));
  const trainingSources = syncRows.filter((row) => ["Capacitación Docente", "INFoD / AulaS-TIC", "CeNET / INET"].includes(row.source)).map((row) => ({
    ...row, label: SOURCE_LABELS[row.source] || row.source, health: sourceHealth(row, now.getTime()),
  }));
  const fdciControl = await firstRow<Row>(privateDatabase, "SELECT status, last_result AS lastResult FROM fdci_automation_control WHERE id=1");
  return {
    source, status: status || null, q: query, page, hasMore: rows.length > 40,
    summary, items, sync: trainingSources,
    fdciControl: { status: textValue(fdciControl?.status, 30) || "HALTED", lastResult: /^[A-Z0-9_]{2,60}$/.test(textValue(fdciControl?.lastResult, 60)) ? textValue(fdciControl?.lastResult, 60) : null },
    generatedAt: now.toISOString(),
  };
}

// ---------- Sources & automations ----------
export async function adminSources(database: CommunityDatabase, publicDatabase: CommunityDatabase, now = new Date()) {
  const [syncRows, aggregates, newsSync, newsAuto, fdciControl, fdciCheckpoint] = await Promise.all([
    safePublicSyncRows(publicDatabase), publicationAggregates(publicDatabase),
    firstRow<Row>(database, 'SELECT last_attempt_at AS lastAttemptAt, last_successful_at AS lastSuccessfulAt, status, pending_candidates AS pendingCandidates FROM news_sync_status WHERE id=1'),
    firstRow<Row>(database, 'SELECT auto_publish_enabled AS enabled, policy_version AS policyVersion, updated_at AS updatedAt FROM news_automation_control WHERE id=1'),
    firstRow<Row>(database, 'SELECT status, last_result AS lastResult FROM fdci_automation_control WHERE id=1'),
    firstRow<Row>(database, 'SELECT revision, cycle, last_cycle_status AS lastCycleStatus, last_completed_at AS lastCompletedAt FROM fdci_import_checkpoint WHERE id=1'),
  ]);
  const sources = buildSources(syncRows, aggregates, now.getTime());
  return {
    sources,
    news: {
      lastAttemptAt: isoOrNull(newsSync?.lastAttemptAt), lastSuccessfulAt: isoOrNull(newsSync?.lastSuccessfulAt),
      status: textValue(newsSync?.status, 40) || "unknown", pendingCandidates: numberValue(newsSync?.pendingCandidates),
      autoPublishEnabled: ternaryValue(newsAuto?.enabled), policyVersion: textValue(newsAuto?.policyVersion, 60) || "No disponible",
      updatedAt: isoOrNull(newsAuto?.updatedAt),
    },
    fdci: {
      controlStatus: /^[A-Z0-9_]{2,30}$/.test(textValue(fdciControl?.status, 30)) ? textValue(fdciControl?.status, 30) : "UNKNOWN",
      lastResult: /^[A-Z0-9_]{2,60}$/.test(textValue(fdciControl?.lastResult, 60)) ? textValue(fdciControl?.lastResult, 60) : null,
      checkpointRevision: numberValue(fdciCheckpoint?.revision), checkpointCycle: numberValue(fdciCheckpoint?.cycle),
      lastCycleStatus: textValue(fdciCheckpoint?.lastCycleStatus, 30) || null, lastCompletedAt: isoOrNull(fdciCheckpoint?.lastCompletedAt),
    },
    notes: [
      "La próxima ejecución por fuente no se puede inferir desde sync_state; el panel no promete horarios.",
      "El historial de corridas y los contadores de altas/cambios no están expuestos en la proyección pública de estado.",
      "Los controles manuales existentes están en Noticias (publicación automática y publicar candidatas aptas, con confirmación).",
    ],
    generatedAt: now.toISOString(),
  };
}

// ---------- Notifications ----------
export async function adminNotifications(database: CommunityDatabase, settings: Settings, now = new Date()) {
  const [status, history, subscriptionSummary, subscriptionRows, preferenceCount] = await Promise.all([
    adminNotificationStatus(database, settings),
    allRows<Row>(database, `SELECT status, attempts, failure_reason AS failureReason, attempted_at AS attemptedAt,
      accepted_at AS acceptedAt, event_key AS eventKey FROM push_deliveries
      ORDER BY COALESCE(attempted_at, scheduled_at, created_at) DESC LIMIT 25`),
    firstRow<Row>(database, 'SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN active=1 THEN 1 ELSE 0 END),0) AS active FROM push_subscriptions'),
    allRows<Row>(database, `SELECT user_agent AS userAgent, COUNT(*) AS count FROM push_subscriptions
      WHERE active=1 GROUP BY user_agent LIMIT 200`),
    countRows(database, 'SELECT COUNT(*) AS count FROM push_preferences WHERE enabled=1'),
  ]);
  const platforms = { android: 0, ios: 0, desktop: 0, unknown: 0 };
  for (const row of subscriptionRows) {
    const agent = textValue(row.userAgent, 500), count = numberValue(row.count);
    if (/android/i.test(agent)) platforms.android += count;
    else if (/iphone|ipad|ipod/i.test(agent)) platforms.ios += count;
    else if (agent) platforms.desktop += count;
    else platforms.unknown += count;
  }
  const items = history.map((row) => {
    const eventKey = textValue(row.eventKey, 120);
    const code = textValue(row.failureReason, 60);
    const status = textValue(row.status, 30) || "unknown";
    return {
      status, attempts: numberValue(row.attempts),
      errorCode: status === "failed" && /^[A-Z0-9_]{2,60}$/.test(code) ? code : null,
      attemptedAt: isoOrNull(row.attemptedAt), acceptedAt: isoOrNull(row.acceptedAt),
      category: eventKey.startsWith("notice:") ? "Aviso" : eventKey.startsWith("manual:") ? "Evento manual" : eventKey.startsWith("agenda") ? "Agenda" : "Recordatorio",
    };
  });
  return {
    ...status,
    history: items,
    subscriptions: {
      total: numberValue(subscriptionSummary?.total), active: numberValue(subscriptionSummary?.active),
      byPlatform: platforms, preferencesEnabled: preferenceCount,
    },
    segmentationNote: "Segmentación disponible: estado activo/inactivo y plataforma aproximada según el navegador que registró la suscripción. No hay segmentos guardados ni envío masivo.",
    massSendAvailable: false,
    generatedAt: now.toISOString(),
  };
}

// ---------- AI ----------
export async function adminAISection(database: CommunityDatabase, publicDatabase: CommunityDatabase, settings: Settings, now = new Date()) {
  const status = await adminAIStatus(database, settings);
  const [catalogCount, newsPublished] = await Promise.all([
    countRows(publicDatabase, 'SELECT COUNT(*) AS count FROM publications WHERE removed_at IS NULL'),
    countRows(database, "SELECT COUNT(*) AS count FROM news_items WHERE status='published'"),
  ]);
  return {
    ...status,
    knowledgeSources: [
      { label: "Catálogo público de DocenteTuc", detail: `${catalogCount} publicaciones disponibles en Turso público`, available: true },
      { label: "Noticias publicadas", detail: `${newsPublished} noticias publicadas`, available: true },
      { label: "Perfil docente del usuario que autoriza la consulta", detail: "Solo se usa con autorización explícita en cada conversación; no se exponen conversaciones ni perfiles privados en Administración.", available: true },
      { label: "Búsqueda web", detail: `Estado configurado: ${status.webFallback}`, available: status.webFallback !== "Desactivado" },
    ],
    privacyNote: "Este panel no muestra claves, prompts ni conversaciones privadas. La disponibilidad es de configuración, no una prueba de conectividad.",
    generatedAt: now.toISOString(),
  };
}

// ---------- Infrastructure ----------
export async function adminInfrastructure(database: CommunityDatabase, publicDatabase: CommunityDatabase, settings: Settings, now = new Date()) {
  const [resources, aggregates, syncRows] = await Promise.all([
    adminResourceUsage(settings, { now: now.getTime() }),
    publicationAggregates(publicDatabase),
    safePublicSyncRows(publicDatabase),
  ]);
  const sources = buildSources(syncRows, aggregates, now.getTime());
  const [users, profiles, news] = await Promise.all([
    countRows(database, 'SELECT COUNT(*) AS count FROM "user"'),
    countRows(database, 'SELECT COUNT(*) AS count FROM profiles'),
    countRows(database, 'SELECT COUNT(*) AS count FROM news_items'),
  ]);
  return {
    resources,
    backends: {
      publicCatalog: backendLabel(settings.PUBLIC_APP_BACKEND),
      auth: backendLabel(settings.AUTH_DATABASE_BACKEND),
      news: backendLabel(settings.PUBLIC_NEWS_BACKEND || settings.PUBLIC_APP_BACKEND),
    },
    worker: { name: "docentetuc", runtime: "Cloudflare Workers", version: null as string | null, note: "La versión y el historial de despliegues no están disponibles dentro del Worker; no se consultan APIs adicionales." },
    dataVolume: { publicRecords: aggregates.reduce((total, row) => total + row.count, 0), users, profiles, news },
    services: { sourcesOperational: sources.filter((row) => row.health.state === "operational").length, sourcesAttention: sources.filter((row) => row.health.state === "attention").length, sourcesTotal: sources.length },
    limits: [
      { label: "Plan de datos", value: "Turso free/Starter según configuración", note: "Los valores de consumo se consultan a la API de Turso y pueden ser estimaciones del proveedor." },
      { label: "Cloudflare Worker", value: "Sin costo adicional configurado", note: "El panel no consulta la API de facturación de Cloudflare ni muestra límites de CPU/requests." },
      { label: "Almacenamiento local", value: "D1 local no es autoridad", note: "En producción la autoridad es Turso; D1 no se usa como fuente productiva." },
    ],
    generatedAt: now.toISOString(),
  };
}

// ---------- Security ----------
export async function adminSecurity(database: CommunityDatabase, settings: Settings, now = new Date()) {
  const [admins, recent] = await Promise.all([
    allRows<Row>(database, `SELECT COALESCE(u.name,'Cuenta no disponible') AS name, COALESCE(u.email,'') AS email, m.role, m.added_at AS addedAt
      FROM community_moderators m LEFT JOIN "user" u ON u.id=m.user_id ORDER BY CASE m.role WHEN 'admin' THEN 0 ELSE 1 END, m.added_at`),
    adminRecentActivity(database, 40),
  ]);
  return {
    admins: admins.map((row) => ({ name: textValue(row.name, 120) || "Cuenta no disponible", email: textValue(row.email, 254), role: textValue(row.role, 30) || "moderator", addedAt: isoOrNull(row.addedAt) })),
    recent,
    config: adminConfiguration(settings, true),
    controls: [
      "La página /admin y todas las rutas /api/admin/* exigen sesión Better Auth válida y rol admin verificado en el servidor.",
      "Las mutaciones administrativas exigen mismo origen y leen un cuerpo JSON acotado antes de autorizar.",
      "Noticias: transiciones con control de versión, auditoría y confirmaciones para aprobar imágenes, publicar, rechazar o archivar.",
      "Comunidad: revisión preventiva, moderación y restricción de participación con auditoría y confirmación.",
      "Avisos de Inicio: sin borrado físico; cada creación o edición queda auditada y los enlaces solo aceptan HTTPS.",
      "Las respuestas administrativas no exponen contraseñas, tokens, claves, endpoints push ni mensajes crudos de error.",
      "No existe una API para asignarse roles ni elevar privilegios; los permisos se administran fuera del panel.",
    ],
    unavailable: [
      "Cambio de rol o suspensión de cuentas: no existe un modelo de estados de usuario implementado; no se simula una acción.",
      "Historial completo de accesos: Better Auth no guarda un último acceso confiable por cuenta.",
    ],
    generatedAt: now.toISOString(),
  };
}

// ---------- Android ----------
export function adminAndroid(now = new Date()) {
  return {
    packageId: ANDROID_APP_PACKAGE,
    versionName: "1.3.0", versionCode: 13,
    distribution: "Prueba cerrada para testers invitados",
    testingUrl: GOOGLE_PLAY_TESTING_URL,
    supportEmail: ANDROID_TESTER_SUPPORT_EMAIL,
    publicListingConfigured: Boolean(GOOGLE_PLAY_APP_URL),
    publicListingUrl: GOOGLE_PLAY_APP_URL,
    features: [
      "Abre la misma experiencia web 1.3 de DocenteTuc como Trusted Web Activity (TWA).",
      "Comparte el Service Worker, las notificaciones push y el inicio de sesión de la plataforma web.",
      "La instalación gratuita de la PWA sigue disponible desde el navegador sin Google Play.",
    ],
    exclusiveFeatures: [] as string[],
    metrics: { installations: null as number | null, androidUsers: null as number | null, webUsers: null as number | null },
    notes: [
      "La app Android no envía telemetría nativa al panel; no se puede diferenciar con fiabilidad cuántas personas usan web o Android.",
      "No hay funcionalidades exclusivas de Android en esta versión.",
      "El acceso a Google Play es solo para testers; no hay enlace público de tienda configurado.",
    ],
    generatedAt: now.toISOString(),
  };
}

// ---------- Future monetization ----------
export function adminMonetization(now = new Date()) {
  return {
    status: "not-activated",
    title: "DocenteTuc Plus · etapa futura",
    description: "Espacio preparado para una eventual administración de funcionalidades exclusivas y suscripciones. No hay cobros, planes comerciales definitivos ni integraciones de pago activas.",
    planned: [
      { label: "Planes y suscripciones", detail: "Pendiente de definición y autorización.", active: false },
      { label: "Funcionalidades exclusivas", detail: "Pendiente de diseño; no hay funcionalidades Plus activas.", active: false },
      { label: "Facturación", detail: "No integrada; no se realizan cobros.", active: false },
    ],
    activePlans: [] as string[],
    paymentsEnabled: false,
    generatedAt: now.toISOString(),
  };
}
