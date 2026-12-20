import { adminAIStatus, adminConfiguration, adminNotificationStatus, adminUsers } from "./admin-data.ts";
import { adminGrowthStats, parseMixedTimestamp, PROFILE_DEFAULT_SQL, toIsoTimestamp } from "./admin-growth.ts";
import { checkTursoFreeResourceBudget } from "../workers/turso-resource-budget.mjs";
import { ANDROID_APP_PACKAGE, ANDROID_TESTER_SUPPORT_EMAIL, GOOGLE_PLAY_APP_URL, GOOGLE_PLAY_TESTING_URL } from "./pwa-install.ts";
import type { CommunityDatabase } from "./community.ts";
import {
  classifyOperationalCode, classifyOperationalCodes, fetchOperationalLedgers, ledgerFailureStatus, mergeOperationalTimestamps,
  normalizeNewsErrorCode,
  type OperationalCondition, type OperationalFailure, type OperationalLedgerMap, type OperationalLedgerSnapshot,
  type OperationalLedgerSource, type OperationalStatus,
} from "./operational-status.ts";

type Row = Record<string, unknown>;
type Settings = Record<string, string | undefined>;

const CORE_SOURCES = ["SIME", "Padrones y Comunicados", "Llamados abiertos", "Padrones", "Comunicados", "Capacitación Docente", "INFoD / AulaS-TIC", "CeNET / INET", "Información oficial Tucumán", "Resoluciones"] as const;
const TRAINING_ACTIVE = new Set(["ACTIVE", "UPCOMING"]);
const TRAINING_CLOSED = new Set(["CLOSED", "EXPIRED", "REMOVED_FROM_SOURCE"]);
const SOURCE_LABELS: Record<string, string> = {
  SIME: "SIME",
  "Padrones y Comunicados": "Juntas · padrones y comunicados",
  "Llamados abiertos": "Juntas · llamados abiertos (registro histórico)",
  Padrones: "Juntas · padrones",
  Comunicados: "Juntas · comunicados",
  "Capacitación Docente": "FDCI · Capacitación Docente",
  "INFoD / AulaS-TIC": "INFoD / AulaS-TIC",
  "CeNET / INET": "CeNET / INET",
  "Información oficial Tucumán": "Información oficial de Tucumán",
  Resoluciones: "Juntas · resoluciones (registro histórico)",
};

// Estados visibles para fuentes: no se confunde una fuente deshabilitada o un
// registro histórico con una falla operativa actual.
export type SourceHealthState = "operational" | "degraded" | "disabled" | "unknown";
export type SourceLifecycle = "active" | "legacy" | "static" | "manual";
export type SourceHealth = { state: SourceHealthState; label: string; reason: string; subtype: string };
type JuntaCheckpoint = { rootId: string; category: string; status: string; lastAttemptAt: string | null;
  lastSuccessAt: string | null; errorCode: string | null; docIndex: number; queueLength: number };
type JuntaSummary = { categories: string[]; status: "OK" | "PARTIAL"; totalRoots: number; partialRoots: string[];
  pendingDocs: number; pendingFolders: number; errors: string[]; latestAttemptAt: string | null; latestSuccessAt: string | null };
type SourceContext = { legacyPaused: boolean; fdciControlStatus: string | null; fdciLastResult: string | null;
  fdciCheckpointRevision: number; fdciCheckpointCycle: number; fdciCheckpointStatus: string | null;
  fdciCheckpointCompletedAt: string | null; fdciQueue: number | null; juntas: JuntaCheckpoint[];
  fdciLastErrorCode?: string | null; fdciFailures?: number | null;
  operationalLedgers?: OperationalLedgerMap; };

const DAILY_ACTIVE_SOURCES = new Set(["SIME", "INFoD / AulaS-TIC", "CeNET / INET"]);
const STATIC_SOURCE_ROWS = new Set(["Información oficial Tucumán", "Informacion oficial Tucuman"]);
const JUNTAS_LEGACY_SOURCE = "Llamados abiertos";
const DAILY_FRESHNESS_MS = 26 * 60 * 60_000;
const DEFAULT_FRESHNESS_MS = 48 * 60 * 60_000;
const EXTERNAL_SOURCE_STATUSES = new Set(["DNS_ERROR", "NETWORK_ERROR", "TIMEOUT", "HTTP_ERROR", "REDIRECT_ERROR", "HTML_RESPONSE", "EMPTY_RESPONSE", "PARSE_ERROR", "SCHEMA_ERROR", "FORMAT_CHANGED"]);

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
  return parseMixedTimestamp(value) ?? Number.NaN;
}
function isoOrNull(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string" && value.trim()) {
    if (/^\d{10,13}(?:\.0+)?$/.test(value.trim())) return toIsoTimestamp(value);
    return value;
  }
  return null;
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

function parseCheckpointState(value: unknown) {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

async function loadSourceContext(database: CommunityDatabase, settings: Settings): Promise<SourceContext> {
  const [fdciControl, fdciCheckpoint, fdciQueue, juntasRows, fdciCheckpointDetails] = await Promise.all([
    firstRow<Row>(database, "SELECT status, last_result AS lastResult FROM fdci_automation_control WHERE id=1"),
    firstRow<Row>(database, "SELECT revision, cycle, last_cycle_status AS lastCycleStatus, last_completed_at AS lastCompletedAt FROM fdci_import_checkpoint WHERE id=1"),
    firstRow<Row>(database, "SELECT COUNT(*) AS count FROM fdci_delta_queue"),
    allRows<Row>(database, `SELECT root_id AS rootId, category, status, last_attempt_at AS lastAttemptAt,
      last_success_at AS lastSuccessAt, error_code AS errorCode, state_json AS stateJson
      FROM juntas_import_checkpoint WHERE category IN ('Padrones','Comunicados','Llamados abiertos') ORDER BY category, root_id`),
    firstRow<Row>(database, "SELECT last_error_code AS lastErrorCode, failures FROM fdci_import_checkpoint WHERE id=1").catch(() => null),
  ]);
  const juntas: JuntaCheckpoint[] = juntasRows.map((row) => {
    const state = parseCheckpointState(row.stateJson);
    return {
      rootId: textValue(row.rootId, 120), category: textValue(row.category, 40),
      status: textValue(row.status, 30).toUpperCase() || "UNKNOWN",
      lastAttemptAt: isoOrNull(row.lastAttemptAt), lastSuccessAt: isoOrNull(row.lastSuccessAt),
      errorCode: /^[A-Z0-9_]{2,80}$/.test(textValue(row.errorCode, 80)) ? textValue(row.errorCode, 80) : null,
      docIndex: numberValue(state.docIndex),
      queueLength: Array.isArray(state.queue) ? state.queue.length : 0,
    };
  });
  const fdciQueueRow = fdciQueue?.count;
  return {
    legacyPaused: settings.LEGACY_SYNC_PAUSED === "true",
    fdciControlStatus: /^[A-Z0-9_]{2,30}$/.test(textValue(fdciControl?.status, 30)) ? textValue(fdciControl?.status, 30) : null,
    fdciLastResult: /^[A-Z0-9_]{2,60}$/.test(textValue(fdciControl?.lastResult, 60)) ? textValue(fdciControl?.lastResult, 60) : null,
    fdciCheckpointRevision: numberValue(fdciCheckpoint?.revision), fdciCheckpointCycle: numberValue(fdciCheckpoint?.cycle),
    fdciCheckpointStatus: textValue(fdciCheckpoint?.lastCycleStatus, 30) || null,
    fdciCheckpointCompletedAt: isoOrNull(fdciCheckpoint?.lastCompletedAt),
    fdciQueue: fdciQueueRow == null ? null : numberValue(fdciQueueRow),
    fdciLastErrorCode: /^[A-Z0-9_]{2,60}$/.test(textValue(fdciCheckpointDetails?.lastErrorCode, 60)) ? textValue(fdciCheckpointDetails?.lastErrorCode, 60) : null,
    fdciFailures: fdciCheckpointDetails?.failures == null ? null : numberValue(fdciCheckpointDetails.failures),
    juntas,
  };
}

function summarizeJuntas(rows: JuntaCheckpoint[], categories: string[]): JuntaSummary | null {
  const relevant = rows.filter((row) => categories.includes(row.category));
  if (!relevant.length) return null;
  const full = relevant.filter((row) => !row.rootId.startsWith("probe:"));
  if (!full.length) return null;
  const partial = full.filter((row) => row.status !== "OK");
  const attempts = relevant.map((row) => row.lastAttemptAt).filter((value): value is string => Boolean(value))
    .map((value) => parseTimestamp(value)).filter(Number.isFinite);
  const successes = relevant.map((row) => row.lastSuccessAt).filter((value): value is string => Boolean(value))
    .map((value) => parseTimestamp(value)).filter(Number.isFinite);
  const errors = [...new Set(full.map((row) => row.errorCode).filter((value): value is string => Boolean(value)))];
  return {
    categories, status: partial.length === 0 ? "OK" : "PARTIAL", totalRoots: full.length,
    partialRoots: partial.map((row) => row.rootId),
    pendingDocs: partial.filter((row) => row.docIndex > 0).length,
    pendingFolders: partial.reduce((total, row) => total + row.queueLength, 0),
    errors,
    latestAttemptAt: attempts.length ? new Date(Math.max(...attempts)).toISOString() : null,
    latestSuccessAt: successes.length ? new Date(Math.max(...successes)).toISOString() : null,
  };
}

function mergeJuntasSummaries(items: (JuntaSummary | null)[]): JuntaSummary | null {
  const present = items.filter((item): item is JuntaSummary => Boolean(item));
  if (!present.length) return null;
  const attempts = present.map((item) => item.latestAttemptAt).filter((value): value is string => Boolean(value)).map((value) => parseTimestamp(value));
  const successes = present.map((item) => item.latestSuccessAt).filter((value): value is string => Boolean(value)).map((value) => parseTimestamp(value));
  const partialRoots = present.flatMap((item) => item.partialRoots);
  return {
    categories: present.flatMap((item) => item.categories),
    status: partialRoots.length === 0 ? "OK" : "PARTIAL",
    totalRoots: present.reduce((total, item) => total + item.totalRoots, 0),
    partialRoots,
    pendingDocs: present.reduce((total, item) => total + item.pendingDocs, 0),
    pendingFolders: present.reduce((total, item) => total + item.pendingFolders, 0),
    errors: [...new Set(present.flatMap((item) => item.errors))],
    latestAttemptAt: attempts.length ? new Date(Math.max(...attempts)).toISOString() : null,
    latestSuccessAt: successes.length ? new Date(Math.max(...successes)).toISOString() : null,
  };
}

function hoursAgo(now: number, value: string | null | undefined) {
  const timestamp = value ? parseTimestamp(value) : Number.NaN;
  return Number.isFinite(timestamp) ? Math.max(0, Math.floor((now - timestamp) / 3_600_000)) : null;
}

function sourceHealth(row: { source: string; syncedAt: string | null; lastAttemptAt: string | null; lastSuccessfulSyncAt: string | null; status: string }, now: number): SourceHealth {
  const status = row.status.toUpperCase();
  if (status === "UNKNOWN" || status === "SIN DATOS") {
    return { state: "unknown", label: "No verificado", reason: "No hay un estado reciente verificable para esta fuente.", subtype: "unknown" };
  }
  if (status === "PARTIAL") {
    const success = parseTimestamp(row.lastSuccessfulSyncAt || row.syncedAt);
    const threshold = DAILY_ACTIVE_SOURCES.has(row.source) ? DAILY_FRESHNESS_MS : DEFAULT_FRESHNESS_MS;
    if (Number.isFinite(success) && now - success > threshold) {
      const hours = Math.floor((now - success) / 3_600_000);
      return { state: "degraded", label: "Sin éxito reciente",
        reason: `La última ejecución no completó todo el recorrido y el último éxito fue hace ${hours} h; supera el umbral diario de 26 horas. Puede haber contenido pendiente.`,
        subtype: "stale" };
    }
    return { state: "degraded", label: "Recorrido parcial", reason: "La última ejecución no completó todo el recorrido; puede haber contenido pendiente.", subtype: "partial" };
  }
  if (status === "OK") {
    const success = parseTimestamp(row.lastSuccessfulSyncAt || row.syncedAt);
    if (!Number.isFinite(success)) {
      return { state: "degraded", label: "Sin éxito registrado", reason: "El estado figura correcto pero no hay una última ejecución exitosa registrada.", subtype: "stale" };
    }
    const threshold = DAILY_ACTIVE_SOURCES.has(row.source) ? DAILY_FRESHNESS_MS : DEFAULT_FRESHNESS_MS;
    const age = now - success;
    if (age > threshold) {
      const hours = Math.floor(age / 3_600_000);
      const expected = DAILY_ACTIVE_SOURCES.has(row.source) ? "umbral diario de 26 horas" : "umbral de 48 horas";
      return { state: "degraded", label: "Sin éxito reciente", reason: `La última ejecución exitosa fue hace ${hours} h y supera el ${expected}. Puede existir una corrida demorada o fallida.`, subtype: "stale" };
    }
    return { state: "operational", label: "Operativo", reason: `Última ejecución exitosa reciente (hace ${Math.max(0, Math.floor(age / 3_600_000))} h).`, subtype: "ok" };
  }
  const external = EXTERNAL_SOURCE_STATUSES.has(status);
  return {
    state: "degraded", label: external ? "Falla de comunicación" : "Falla en la última sincronización",
    reason: `La fuente informa estado ${status}. La última ejecución no finalizó correctamente; revisar el detalle de la fuente y el informe técnico.`,
    subtype: external ? "external" : "failed",
  };
}

function juntasHealth(summary: JuntaSummary | null, now: number, labelPrefix = "") {
  if (!summary) return null;
  const parts: string[] = [];
  if (summary.partialRoots.length) parts.push(`${summary.partialRoots.length} de ${summary.totalRoots} raíces con recorrido incompleto`);
  if (summary.pendingDocs) parts.push(`${summary.pendingDocs} documento${summary.pendingDocs === 1 ? "" : "s"} en curso`);
  if (summary.pendingFolders) parts.push(`${summary.pendingFolders} carpeta${summary.pendingFolders === 1 ? "" : "s"} en cola`);
  if (summary.errors.length) parts.push(`errores registrados: ${summary.errors.join(", ")}`);
  const detail = parts.length ? parts.join("; ") : "cobertura incompleta sin detalle adicional";
  if (summary.status === "OK") {
    const age = summary.latestAttemptAt ? now - parseTimestamp(summary.latestAttemptAt) : Number.NaN;
    if (Number.isFinite(age) && age > DAILY_FRESHNESS_MS) {
      return {
        health: { state: "degraded" as const, label: "Sin actividad reciente", subtype: "stale",
          reason: `${labelPrefix}Juntas completó el recorrido pero la última actividad registrada fue hace ${Math.floor(age / 3_600_000)} h.` },
        pendingNote: "Sin pendientes detectados en los checkpoints de Juntas.",
        lastAttemptAt: summary.latestAttemptAt, lastSuccessAt: summary.latestSuccessAt,
      };
    }
    return {
      health: { state: "operational" as const, label: "Operativo", subtype: "ok",
        reason: `${labelPrefix}Juntas completó el recorrido verificado en ${summary.totalRoots} raíces.` },
      pendingNote: "Sin pendientes detectados en los checkpoints de Juntas.",
      lastAttemptAt: summary.latestAttemptAt, lastSuccessAt: summary.latestSuccessAt,
    };
  }
  const hasErrors = summary.errors.length > 0;
  const attemptAge = summary.latestAttemptAt ? now - parseTimestamp(summary.latestAttemptAt) : Number.NaN;
  const recent = Number.isFinite(attemptAge) && attemptAge <= DAILY_FRESHNESS_MS;
  if (!hasErrors && recent) {
    return {
      health: { state: "degraded" as const, label: "Cobertura parcial en curso", subtype: "partial-expected",
        reason: `${labelPrefix}Juntas continúa el recorrido acotado mediante ejecuciones programadas: ${detail}. No hay errores registrados; cobertura parcial no equivale a sincronización completa.` },
      pendingNote: `Pendientes actuales de Juntas: ${detail}.`,
      lastAttemptAt: summary.latestAttemptAt, lastSuccessAt: summary.latestSuccessAt,
    };
  }
  if (!hasErrors) {
    return {
      health: { state: "degraded" as const, label: "Cobertura parcial sin actividad reciente", subtype: "stale",
        reason: `${labelPrefix}Juntas informa cobertura parcial: ${detail}. No hay errores registrados, pero la última actividad supera el umbral diario de 26 horas.` },
      pendingNote: `Pendientes actuales de Juntas: ${detail}.`,
      lastAttemptAt: summary.latestAttemptAt, lastSuccessAt: summary.latestSuccessAt,
    };
  }
  return {
    health: { state: "degraded" as const, label: "Cobertura parcial con error", subtype: "juntas-error",
      reason: `${labelPrefix}Juntas informa cobertura parcial: ${detail}. Hay errores registrados que requieren revisión.` },
    pendingNote: `Pendientes actuales de Juntas: ${detail}.`,
    lastAttemptAt: summary.latestAttemptAt, lastSuccessAt: summary.latestSuccessAt,
  };
}

const LEDGER_SOURCE_KEYS: Record<string, OperationalLedgerSource> = {
  SIME: "sime", "INFoD / AulaS-TIC": "infd", "CeNET / INET": "cenet",
};

function buildLedgerOperational(source: OperationalLedgerSource, ledger: OperationalLedgerSnapshot | undefined,
  baseErrorCode: string | null, rowStatus: string, health: SourceHealth,
  timestamps: { lastAttemptAt: string | null; lastAttemptSource: string; lastSuccessAt: string | null; lastSuccessSource: string },
  pendingSourceFallback = "No disponible en las fuentes operativas"): OperationalStatus {
  const pendingCount = ledger?.pending ?? null;
  const pendingSource = ledger && ledger.pending !== null ? "Ledger operativo de la automatización (GitHub)" : pendingSourceFallback;
  const failureStatus = ledgerFailureStatus(source, ledger, {
    code: baseErrorCode, status: rowStatus, healthState: health.state, healthSubtype: health.subtype,
    healthReason: health.reason, lastAttemptAt: timestamps.lastAttemptAt, lastSuccessAt: timestamps.lastSuccessAt, pendingCount,
  });
  return { ...timestamps, pendingCount, pendingLabel: "publicaciones pendientes", pendingSource, ...failureStatus };
}

function buildPublicOperational(baseErrorCode: string | null, rowStatus: string, health: SourceHealth,
  timestamps: { lastAttemptAt: string | null; lastAttemptSource: string; lastSuccessAt: string | null; lastSuccessSource: string },
  pendingCount: number | null, pendingLabel: string, pendingSource: string): OperationalStatus {
  return {
    ...timestamps, pendingCount, pendingLabel, pendingSource,
    ...ledgerFailureStatus("sime", undefined, { code: baseErrorCode, status: rowStatus, healthState: health.state,
      healthSubtype: health.subtype, healthReason: health.reason, lastAttemptAt: timestamps.lastAttemptAt,
      lastSuccessAt: timestamps.lastSuccessAt, pendingCount }),
  };
}

function buildJuntasOperational(summary: JuntaSummary | null,
  derived: { health: SourceHealth; lastAttemptAt: string | null; lastSuccessAt: string | null }): OperationalStatus {
  const pendingDocs = summary?.pendingDocs ?? 0;
  const pendingFolders = summary?.pendingFolders ?? 0;
  const pendingCount = summary ? pendingDocs + pendingFolders : null;
  let condition: OperationalCondition = "unknown";
  let conditionDetail = derived.health.reason;
  let lastFailure: OperationalFailure | null = null;
  if (derived.health.state === "operational") {
    condition = "ok"; conditionDetail = "Cobertura verificada reciente.";
  } else if (derived.health.subtype === "partial-expected") {
    condition = "expected_partial"; conditionDetail = "Cobertura parcial acotada sin errores; la cola continúa por ejecuciones programadas.";
  } else if (derived.health.subtype === "juntas-error") {
    const codes = (summary?.errors || []).filter((code) => /^[A-Z0-9_]{2,60}$/.test(code));
    const classified = codes.length ? classifyOperationalCodes(codes)
      : { condition: "internal_error" as OperationalCondition, confirmed: false, code: null, codes: [] as string[],
        message: "Cobertura parcial con errores sin código controlado disponible." };
    condition = classified.condition; conditionDetail = classified.message;
    lastFailure = { code: classified.code, codes: classified.codes, confirmed: classified.confirmed,
      at: derived.lastAttemptAt, message: classified.message, source: "Checkpoints privados de Juntas" };
  } else if (derived.health.subtype === "stale") {
    condition = "unknown"; conditionDetail = derived.health.reason;
  }
  return {
    lastAttemptAt: derived.lastAttemptAt, lastAttemptSource: "Checkpoints privados de Juntas",
    lastSuccessAt: derived.lastSuccessAt, lastSuccessSource: "Checkpoints privados de Juntas",
    pendingCount, pendingLabel: "documentos/carpetas pendientes",
    pendingSource: summary ? "Checkpoints privados de Juntas" : "No disponible en los checkpoints de Juntas",
    condition, conditionDetail, lastFailure,
  };
}

function buildFdciOperational(row: Awaited<ReturnType<typeof safePublicSyncRows>>[number], context?: SourceContext): OperationalStatus {
  const lastAttemptAt = row.lastAttemptAt || context?.fdciCheckpointCompletedAt || null;
  const lastAttemptSource = row.lastAttemptAt ? "Estado público sync_state" : context?.fdciCheckpointCompletedAt ? "Control FDCI (base privada)" : "Sin registro";
  const lastSuccessAt = row.lastSuccessfulSyncAt || (context?.fdciCheckpointStatus === "OK" ? context.fdciCheckpointCompletedAt : null);
  const lastSuccessSource = row.lastSuccessfulSyncAt ? "Estado público sync_state" : context?.fdciCheckpointStatus === "OK" ? "Control FDCI (base privada)" : "Sin registro";
  const code = context?.fdciLastErrorCode || (context?.fdciLastResult && !["OK", "SUCCESS"].includes(context.fdciLastResult.toUpperCase()) ? context.fdciLastResult : null);
  const writingActive = context?.fdciControlStatus !== "HALTED";
  let condition: OperationalCondition = "not_applicable";
  let conditionDetail = "Importador manual detenido (HALTED); no hay automatización activa.";
  let lastFailure: OperationalFailure | null = null;
  if (code) {
    const classified = classifyOperationalCode(code);
    lastFailure = { code: classified.code, codes: classified.codes, confirmed: classified.confirmed,
      at: lastAttemptAt, message: classified.message, source: "Control FDCI (base privada)" };
    if (writingActive) { condition = classified.condition; conditionDetail = classified.message; }
  } else if (writingActive) {
    condition = row.status.toUpperCase() === "OK" ? "ok" : row.status.toUpperCase() === "PARTIAL" ? "expected_partial" : "unknown";
    conditionDetail = row.status.toUpperCase() === "OK" ? "Último ciclo FDCI correcto." : "Control FDCI sin error técnico confirmado en la última ejecución.";
  }
  return { lastAttemptAt, lastAttemptSource, lastSuccessAt, lastSuccessSource,
    pendingCount: context?.fdciQueue ?? null, pendingLabel: "elementos en cola",
    pendingSource: context?.fdciQueue == null ? "No disponible en la cola FDCI" : "Cola FDCI (base privada)",
    condition, conditionDetail, lastFailure };
}

function applyOperationalHealth(health: SourceHealth, operational: OperationalStatus): SourceHealth {
  if (health.state !== "operational") return health;
  if (operational.condition === "ok" || operational.condition === "not_applicable") return health;
  const subtype = operational.condition === "expected_partial" ? "partial"
    : operational.condition === "external_error" ? "external" : "failed";
  const label = operational.condition === "expected_partial" ? "Recorrido parcial"
    : operational.condition === "external_error" ? "Falla de comunicación"
    : operational.condition === "internal_error" ? "Falla en la ejecución" : "Sin verificación reciente";
  return { state: "degraded", label, subtype,
    reason: `${operational.conditionDetail} ${health.reason}`.replace(/\s+/g, " ").trim() };
}

function parseNewsFeedErrors(raw: unknown) {
  if (typeof raw !== "string" || !raw) return { sourceCount: 0, errorCount: 0, codes: [] as string[] };
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { sourceCount: 0, errorCount: 0, codes: [] as string[] };
    let sourceCount = 0, errorCount = 0; const codes: string[] = [];
    for (const entry of parsed.slice(0, 20)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry as Row; sourceCount++;
      if (String(item.status || "").toUpperCase() === "OK") continue;
      errorCount++;
      const code = normalizeNewsErrorCode(item.errorType);
      if (!codes.includes(code)) codes.push(code);
    }
    return { sourceCount, errorCount, codes };
  } catch { return { sourceCount: 0, errorCount: 0, codes: [] as string[] }; }
}

export function buildNewsOperationalStatus(newsSync: Row | null, ledger?: OperationalLedgerSnapshot | null, now = new Date()): OperationalStatus {
  const timestamps = mergeOperationalTimestamps({
    attempt: isoOrNull(newsSync?.lastAttemptAt), success: isoOrNull(newsSync?.lastSuccessfulAt),
    sourceName: "Estado de Noticias (base privada)",
  }, ledger);
  const status = textValue(newsSync?.status, 30).toLowerCase() || "unknown";
  const rawPending = newsSync?.pendingCandidates;
  const dbPending = rawPending !== null && rawPending !== undefined && Number.isFinite(Number(rawPending)) ? numberValue(rawPending) : null;
  const pendingCount = ledger && ledger.pending !== null ? ledger.pending : dbPending;
  const pendingSource = ledger && ledger.pending !== null ? "Ledger operativo de la automatización (GitHub)"
    : dbPending !== null ? "Estado de Noticias (base privada)" : "No disponible en las fuentes operativas";
  const feedErrors = parseNewsFeedErrors(newsSync?.sourcesJson);
  const codes = [...new Set([...feedErrors.codes, ...(ledger?.newsFeedErrorCodes || [])])].slice(0, 20);
  const attemptAfterSuccess = Boolean(timestamps.lastAttemptAt && timestamps.lastSuccessAt && Date.parse(timestamps.lastAttemptAt) > Date.parse(timestamps.lastSuccessAt));
  const failed = status === "failed" || status === "partial" || attemptAfterSuccess;
  let condition: OperationalCondition = "unknown";
  let conditionDetail = "No hay un estado reciente verificable para la automatización de Noticias.";
  let lastFailure: OperationalFailure | null = null;
  if (failed && codes.length) {
    const classified = classifyOperationalCodes(codes);
    const sourceSummary = feedErrors.errorCount ? `${feedErrors.errorCount} de ${feedErrors.sourceCount} fuentes con error. ` : "";
    const message = `${classified.message} ${sourceSummary}Estado de Noticias: ${status || "sin estado"}.`.replace(/\s+/g, " ").trim();
    condition = classified.condition; conditionDetail = message;
    lastFailure = { code: classified.code, codes: classified.codes, confirmed: classified.confirmed,
      at: timestamps.lastAttemptAt, message, source: "Estado de Noticias y fuentes operativas" };
  } else if (status === "failed") {
    condition = "internal_error";
    conditionDetail = "La última ejecución de Noticias informó estado failed sin errores de fuentes; revisar workflow, retención o proyección.";
    lastFailure = { code: null, codes: [], confirmed: false, at: timestamps.lastAttemptAt,
      message: conditionDetail, source: "Estado de Noticias (base privada)" };
  } else if (status === "partial" || attemptAfterSuccess) {
    condition = "unknown";
    conditionDetail = attemptAfterSuccess && !newsSync
      ? "El ledger registró un intento posterior al último éxito sin resultado exitoso ni código técnico disponible."
      : "El recorrido de Noticias quedó parcial sin un código técnico de fuente confirmado.";
    lastFailure = { code: null, codes: [], confirmed: false, at: timestamps.lastAttemptAt,
      message: conditionDetail, source: attemptAfterSuccess ? "Ledger operativo de la automatización (GitHub)" : "Estado de Noticias (base privada)" };
  } else if (status === "success") {
    const successMs = timestamps.lastSuccessAt ? Date.parse(timestamps.lastSuccessAt) : Number.NaN;
    if (Number.isFinite(successMs) && now.getTime() - successMs <= DAILY_FRESHNESS_MS) {
      condition = "ok"; conditionDetail = "Última ejecución exitosa reciente.";
    } else {
      conditionDetail = "Sin éxito reciente dentro del umbral de 26 h; no se registró un fallo técnico confirmado.";
    }
  }
  return { ...timestamps, pendingCount, pendingLabel: "candidatas pendientes", pendingSource, condition, conditionDetail, lastFailure };
}

export async function readNewsSyncStatus(database: CommunityDatabase) {
  const withSources = await firstRow<Row>(database,
    "SELECT last_attempt_at AS lastAttemptAt,last_successful_at AS lastSuccessfulAt,status,pending_candidates AS pendingCandidates,sources_json AS sourcesJson FROM news_sync_status WHERE id=1").catch(() => null);
  if (withSources) return withSources;
  return firstRow<Row>(database,
    "SELECT last_attempt_at AS lastAttemptAt,last_successful_at AS lastSuccessfulAt,status,pending_candidates AS pendingCandidates FROM news_sync_status WHERE id=1");
}

function buildSources(syncRows: Awaited<ReturnType<typeof safePublicSyncRows>>, aggregates: PublicAggregate[], now: number, context?: SourceContext) {
  const bySource = new Map<string, number>();
  for (const row of aggregates) bySource.set(row.source, (bySource.get(row.source) || 0) + row.count);
  const categoryCount = (category: string) => aggregates.filter((row) => row.source === "Padrones y Comunicados" && row.category === category)
    .reduce((total, row) => total + row.count, 0);
  const itemCountFor = (source: string) => {
    if (bySource.has(source)) return bySource.get(source) ?? null;
    if (["Padrones", "Comunicados", "Llamados abiertos", "Resoluciones"].includes(source)) return categoryCount(source);
    if (source === "Información oficial Tucumán") return aggregates.filter((row) => row.source === "Información oficial Tucumán" || row.source === "Informacion oficial Tucuman")
      .reduce((total, row) => total + row.count, 0);
    return null;
  };
  const juntasRows = context?.juntas || [];
  const juntasBySource: Record<string, JuntaSummary | null> = {
    Padrones: summarizeJuntas(juntasRows, ["Padrones"]),
    Comunicados: summarizeJuntas(juntasRows, ["Comunicados"]),
    "Padrones y Comunicados": summarizeJuntas(juntasRows, ["Padrones", "Comunicados"]),
    "Llamados abiertos": summarizeJuntas(juntasRows, ["Llamados abiertos"]),
  };
  const seen = new Set(syncRows.map((row) => row.source));
  const rows = [...syncRows];
  for (const source of CORE_SOURCES) if (!seen.has(source)) rows.push({ source, syncedAt: null, lastAttemptAt: null, lastSuccessfulSyncAt: null, status: "SIN DATOS" });
  return rows.map((row) => {
    const source = row.source;
    const itemCount = itemCountFor(source);
    const ledgerKey = LEDGER_SOURCE_KEYS[source];
    const ledger = ledgerKey ? context?.operationalLedgers?.[ledgerKey] : undefined;
    const timestamps = ledgerKey
      ? mergeOperationalTimestamps({ attempt: row.lastAttemptAt, success: row.lastSuccessfulSyncAt, sourceName: "Estado público sync_state" }, ledger)
      : { lastAttemptAt: row.lastAttemptAt, lastAttemptSource: row.lastAttemptAt ? "Estado público sync_state" : "Sin registro",
          lastSuccessAt: row.lastSuccessfulSyncAt, lastSuccessSource: row.lastSuccessfulSyncAt ? "Estado público sync_state" : "Sin registro" };
    const base = {
      source, label: SOURCE_LABELS[source] || source, status: row.status,
      lastAttemptAt: timestamps.lastAttemptAt, lastSuccessfulSyncAt: timestamps.lastSuccessAt,
      syncStateLastAttemptAt: row.lastAttemptAt, syncStateLastSuccessfulAt: row.lastSuccessfulSyncAt,
      syncedAt: row.syncedAt, itemCount,
      recordsCreated: null as number | null, recordsUpdated: null as number | null, recordsRemoved: null as number | null,
      historyAvailable: false,
      errorCode: /^[A-Z0-9_]{2,60}$/.test(row.status) && !["OK", "PARTIAL", "UNKNOWN", "SIN DATOS"].includes(row.status) ? row.status : null,
    };
    const rawErrorCode = base.errorCode;
    const notApplicableOperational = (detail: string): OperationalStatus => ({
      lastAttemptAt: base.lastAttemptAt, lastAttemptSource: timestamps.lastAttemptSource,
      lastSuccessAt: base.lastSuccessfulSyncAt, lastSuccessSource: timestamps.lastSuccessSource,
      pendingCount: null, pendingLabel: "No aplica", pendingSource: "No aplica",
      condition: "not_applicable", conditionDetail: detail, lastFailure: null,
    });

    if (source === JUNTAS_LEGACY_SOURCE) {
      return {
        ...base, lifecycle: "legacy" as SourceLifecycle,
        health: { state: "disabled" as const, label: "Registro histórico", subtype: "legacy",
          reason: `Registro heredado de la etapa anterior sin proceso automático propio. ${context?.legacyPaused ? "La pausa legacy está activa; " : ""}los llamados vigentes se publican bajo Juntas (Padrones y Comunicados).` },
        pendingNote: "No aplica de forma independiente: su avance actual depende de la cobertura de Juntas (Padrones y Comunicados).",
        operational: notApplicableOperational("Registro histórico heredado sin automatización propia."),
      };
    }
    if (source === "Resoluciones") {
      return {
        ...base, lifecycle: "legacy" as SourceLifecycle,
        health: { state: "disabled" as const, label: "Registro histórico", subtype: "legacy",
          reason: "Registro heredado sin proceso de sincronización propio. Las resoluciones indexadas se conservan bajo Juntas; la antigüedad no indica una falla actual." },
        pendingNote: "No aplica: no tiene cola ni automatización propia activa.",
        operational: notApplicableOperational("Registro histórico sin automatización propia."),
      };
    }
    if (STATIC_SOURCE_ROWS.has(source)) {
      const lastSignal = row.lastAttemptAt || row.lastSuccessfulSyncAt || row.syncedAt;
      const age = hoursAgo(now, lastSignal);
      return {
        ...base, lifecycle: "static" as SourceLifecycle,
        health: { state: "disabled" as const, label: "Contenido estático", subtype: "static",
          reason: `Contenido informativo curado sin sincronización automática programada${age == null ? "" : ` (última señal registrada hace ${age} h)`}. La antigüedad no representa una falla operativa.` },
        pendingNote: "No aplica: se mantiene por revisión editorial/código, no por un importador automático.",
        operational: notApplicableOperational("Contenido estático curado sin automatización programada."),
      };
    }
    if (source === "Capacitación Docente" && context?.fdciControlStatus === "HALTED") {
      const lastAttemptAge = hoursAgo(now, row.lastAttemptAt);
      return {
        ...base, lifecycle: "manual" as SourceLifecycle,
        health: { state: "disabled" as const, label: "Deshabilitado (manual)", subtype: "manual",
          reason: `El importador FDCI está detenido (HALTED) y no tiene programación automática activa${lastAttemptAge == null ? "" : `; última corrida manual registrada hace ${lastAttemptAge} h`}.` },
        pendingNote: context.fdciQueue == null ? "No hay cola pendiente verificada; el proceso está deshabilitado intencionalmente." : `Cola FDCI pendiente: ${context.fdciQueue}. La última corrida manual no tuvo descubrimientos; no hay monitoreo automático activo.`,
        operational: buildFdciOperational(row, context),
      };
    }
    if (source === "Padrones" || source === "Comunicados" || source === "Padrones y Comunicados") {
      const summary = juntasBySource[source] || (source === "Padrones y Comunicados" ? mergeJuntasSummaries([juntasBySource.Padrones, juntasBySource.Comunicados]) : null);
      const derived = juntasHealth(summary, now, source === "Padrones y Comunicados" ? "" : "");
      if (derived) {
        const historicalNote = source === "Padrones y Comunicados"
          ? " El registro sync_state de esta fuente corresponde al corte inicial y no se usa como salud actual." : "";
        const derivedHealth = { ...derived.health, reason: `${derived.health.reason}${historicalNote}` };
        const effectiveAttempt = derived.lastAttemptAt || base.lastAttemptAt;
        const effectiveSuccess = derived.lastSuccessAt || base.lastSuccessfulSyncAt;
        return {
          ...base, lifecycle: "active" as SourceLifecycle,
          health: derivedHealth,
          pendingNote: derived.pendingNote,
          lastAttemptAt: effectiveAttempt,
          lastSuccessfulSyncAt: effectiveSuccess,
          errorCode: summary?.errors?.[0] || rawErrorCode,
          operational: buildJuntasOperational(summary, { health: derivedHealth, lastAttemptAt: effectiveAttempt, lastSuccessAt: effectiveSuccess }),
        };
      }
    }
    const initialHealth = sourceHealth({ ...row, source, lastAttemptAt: base.lastAttemptAt, lastSuccessfulSyncAt: base.lastSuccessfulSyncAt }, now);
    const operational = ledgerKey
      ? buildLedgerOperational(ledgerKey, ledger, base.errorCode, row.status, initialHealth, timestamps)
      : buildPublicOperational(base.errorCode, row.status, initialHealth, timestamps, null, "publicaciones pendientes", "No disponible en las fuentes operativas");
    const health = applyOperationalHealth(initialHealth, operational);
    const pendingNote = health.state === "disabled" ? "No aplica."
      : operational.pendingCount !== null ? `Pendientes en cola: ${operational.pendingCount} ${operational.pendingLabel} (${operational.pendingSource}).`
      : health.state === "unknown" ? "No hay verificación suficiente para determinar publicaciones pendientes."
      : health.state === "operational" ? "El estado público no expone contador de pendientes de la última corrida; el detalle está en Automatizaciones e informe técnico."
      : "Puede haber publicaciones nuevas pendientes hasta la próxima corrida exitosa; el estado público no expone el contador de pendientes.";
    return { ...base, lifecycle: "active" as SourceLifecycle, health, pendingNote, operational };
  }).sort((a, b) => a.source.localeCompare(b.source, "es"));
}

function sourceStateCounts(sources: { health: { state: SourceHealthState } }[]) {
  const count = (state: SourceHealthState) => sources.filter((row) => row.health.state === state).length;
  return { operational: count("operational"), degraded: count("degraded"), disabled: count("disabled"), unknown: count("unknown") };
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
export async function adminConsoleOverview(database: CommunityDatabase, publicDatabase: CommunityDatabase, settings: Settings, now = new Date(), fetcher: typeof fetch = fetch) {
  const [aggregates, syncRows,
    communityPostsCount, communityCommentsCount, openReportsCount, pendingPreModerationCount,
    newsCounts, newsSync, newsAuto, notices,
    savedPublicationsCount, manualEventsCount, notifications, activity, resources, sourceContext, operationalLedgers, growth] = await Promise.all([
    publicationAggregates(publicDatabase),
    safePublicSyncRows(publicDatabase),
    countRows(database, 'SELECT COUNT(*) AS count FROM community_posts'),
    countRows(database, 'SELECT COUNT(*) AS count FROM community_comments'),
    countRows(database, "SELECT COUNT(*) AS count FROM community_reports WHERE status='open'"),
    countRows(database, "SELECT COUNT(*) AS count FROM community_pre_moderation WHERE decision='pending_review'"),
    allRows<Row>(database, 'SELECT status, COUNT(*) AS count FROM news_items GROUP BY status'),
    readNewsSyncStatus(database),
    firstRow<Row>(database, 'SELECT auto_publish_enabled AS enabled, policy_version AS policyVersion, updated_at AS updatedAt FROM news_automation_control WHERE id=1'),
    countRows(database, 'SELECT COUNT(*) AS count FROM admin_notices WHERE active=1'),
    countRows(database, 'SELECT COUNT(*) AS count FROM saved_publications'),
    countRows(database, 'SELECT COUNT(*) AS count FROM manual_events'),
    adminNotificationStatus(database, settings),
    adminRecentActivity(database, 10),
    adminResourceUsage(settings, { now: now.getTime() }),
    loadSourceContext(database, settings),
    fetchOperationalLedgers(settings, now, fetcher),
    adminGrowthStats(database, settings, now),
  ]);
  sourceContext.operationalLedgers = operationalLedgers;
  const newsOperational = buildNewsOperationalStatus(newsSync, operationalLedgers.news, now);
  const news = Object.fromEntries(newsCounts.map((row) => [textValue(row.status, 30) || "unknown", numberValue(row.count)]));
  const opportunities = opportunitySummary(aggregates);
  const trainings = trainingSummary(aggregates);
  const sources = buildSources(syncRows, aggregates, now.getTime(), sourceContext);
  const sourceCounts = sourceStateCounts(sources);
  const attentionSources = sourceCounts.degraded + sourceCounts.unknown;
  const failedDeliveries = numberValue(notifications.deliveries.failed);
  const pushStatus = notifications.mode === "disabled" ? "disabled"
    : notifications.mode === "external" ? "not_verified"
    : failedDeliveries > 0 ? "degraded" : "operational";
  const tasks = [
    { id: "news-candidates", label: "Noticias candidatas pendientes de revisión", count: numberValue(news.candidate), detail: "Revisar, editar o descartar candidatas en Noticias.", section: "news", tone: numberValue(news.candidate) > 0 ? "warning" : "ok" },
    { id: "news-unknown", label: "Publicaciones pendientes de aprobación", count: numberValue(news.approved), detail: "Noticias aprobadas todavía no publicadas.", section: "news", tone: numberValue(news.approved) > 0 ? "warning" : "ok" },
    { id: "community-reports", label: "Reportes de Comunidad abiertos", count: openReportsCount, detail: "Revisar reportes pendientes de moderación.", section: "community", tone: openReportsCount > 0 ? "warning" : "ok" },
    { id: "community-pre", label: "Contenidos en revisión preventiva", count: pendingPreModerationCount, detail: "Aprobar, rechazar o restringir participación.", section: "community", tone: pendingPreModerationCount > 0 ? "warning" : "ok" },
    { id: "sources", label: "Fuentes degradadas o no verificadas", count: attentionSources, detail: `${sourceCounts.operational} operativas · ${sourceCounts.degraded} degradadas · ${sourceCounts.disabled} deshabilitadas · ${sourceCounts.unknown} no verificadas.`, section: "sources", tone: attentionSources > 0 ? "warning" : "ok" },
    { id: "push", label: "Entregas push fallidas registradas", count: failedDeliveries, detail: "Revisar errores y estado del servicio de notificaciones.", section: "notifications", tone: failedDeliveries > 0 ? "danger" : "ok" },
  ];
  const newsAutoEnabled = ternaryValue(newsAuto?.enabled);
  return {
    generatedAt: now.toISOString(),
    counts: {
      users: growth.accounts.total,
      activeSessions: growth.sessions.accountsWithNonExpiredSession,
      profiles: growth.profiles.total,
      personalizedProfiles: growth.profiles.personalized,
      automaticProfiles: growth.profiles.automatic,
      linkedInstallations: growth.installations.linkedInstallations,
      publicProfiles: growth.accounts.withPublicProfile,
      communityPosts: communityPostsCount, communityComments: communityCommentsCount,
      openReports: openReportsCount, pendingPreModeration: pendingPreModerationCount,
      newsPublished: numberValue(news.published), newsCandidates: numberValue(news.candidate), newsApproved: numberValue(news.approved),
      newsRejected: numberValue(news.rejected), newsArchived: numberValue(news.archived),
      activeNotices: notices, pushSubscriptionsActive: growth.push.activeSubscriptions,
      savedPublications: savedPublicationsCount, manualEvents: manualEventsCount,
    },
    opportunities, trainings,
    sources: { rows: sources, operational: sourceCounts.operational, degraded: sourceCounts.degraded, disabled: sourceCounts.disabled,
      unknown: sourceCounts.unknown, attention: attentionSources },
    services: {
      publicCatalog: { status: sourceCounts.degraded > 0 ? "degraded" : sourceCounts.unknown > 0 ? "unknown" : "operational",
        detail: `${sourceCounts.operational} operativas · ${sourceCounts.degraded} degradadas · ${sourceCounts.disabled} deshabilitadas · ${sourceCounts.unknown} sin verificar` },
      news: {
        status: String(newsSync?.status || "unknown"),
        lastAttemptAt: newsOperational.lastAttemptAt, lastSuccessfulAt: newsOperational.lastSuccessAt,
        pendingCandidates: numberValue(newsSync?.pendingCandidates), autoPublishEnabled: newsAutoEnabled,
        policyVersion: textValue(newsAuto?.policyVersion, 60) || "No disponible",
        operational: newsOperational,
      },
      notifications: {
        status: pushStatus, mode: notifications.mode, workerDispatchEnabled: notifications.workerDispatchEnabled,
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
  const sessionRows = await allRows<Row>(database, 'SELECT userId, expiresAt FROM "session"');
  const nonExpiredUsers = new Set<string>();
  for (const session of sessionRows) {
    const expires = parseTimestamp(session.expiresAt);
    const userId = textValue(session.userId, 200);
    if (userId && Number.isFinite(expires) && expires > now.getTime()) nonExpiredUsers.add(userId);
  }
  let rows: Row[] = [];
  try {
    const result = await database.prepare(`SELECT u.id AS id, u.name, u.email, u.createdAt,
      COALESCE(m.role, 'usuario') AS role,
      CASE WHEN p.user_id IS NOT NULL THEN 1 ELSE 0 END AS hasPrivateProfile,
      CASE WHEN p.user_id IS NOT NULL AND (${PROFILE_DEFAULT_SQL}) THEN 1 ELSE 0 END AS isAutomaticProfile,
      CASE WHEN pp.user_id IS NOT NULL THEN 1 ELSE 0 END AS hasPublicProfile,
      CASE WHEN EXISTS (SELECT 1 FROM account a WHERE a.userId=u.id) THEN 1 ELSE 0 END AS hasGoogleAccount,
      (SELECT COUNT(*) FROM account_installations ai WHERE ai.account_id=u.id) AS linkedInstallations
      FROM "user" u
      LEFT JOIN community_moderators m ON m.user_id=u.id
      LEFT JOIN profiles p ON p.user_id=u.id
      LEFT JOIN public_profiles pp ON pp.user_id=u.id
      WHERE (?='' OR u.email LIKE ? OR u.name LIKE ?)`)
      .bind(term, `%${term}%`, `%${term}%`).all<Row>();
    rows = result.results || [];
  } catch {
    try {
      const fallback = await database.prepare(`SELECT u.id AS id, u.name, u.email, u.createdAt,
        COALESCE(m.role, 'usuario') AS role,
        CASE WHEN p.user_id IS NOT NULL THEN 1 ELSE 0 END AS hasPrivateProfile,
        CASE WHEN pp.user_id IS NOT NULL THEN 1 ELSE 0 END AS hasPublicProfile,
        CASE WHEN EXISTS (SELECT 1 FROM account a WHERE a.userId=u.id) THEN 1 ELSE 0 END AS hasGoogleAccount,
        (SELECT COUNT(*) FROM account_installations ai WHERE ai.account_id=u.id) AS linkedInstallations
        FROM "user" u
        LEFT JOIN community_moderators m ON m.user_id=u.id
        LEFT JOIN profiles p ON p.user_id=u.id
        LEFT JOIN public_profiles pp ON pp.user_id=u.id
        WHERE (?='' OR u.email LIKE ? OR u.name LIKE ?)`)
        .bind(term, `%${term}%`, `%${term}%`).all<Row>();
      rows = fallback.results || [];
    } catch {
      rows = (await adminUsers(database, search, now)).map((row) => ({
        name: row.name, email: row.email, createdAt: row.createdAt,
        role: row.role, hasPrivateProfile: 0, hasPublicProfile: 0, hasGoogleAccount: 0, linkedInstallations: 0,
      }));
    }
  }
  const growth = await adminGrowthStats(database, {}, now);
  const mapped = rows.map((row) => {
    const createdMs = parseTimestamp(row.createdAt);
    const hasPrivateProfile = ternaryValue(row.hasPrivateProfile);
    const isAutomaticProfile = hasPrivateProfile && ternaryValue(row.isAutomaticProfile);
    const profileKind = !hasPrivateProfile ? "none" as const : isAutomaticProfile ? "automatic" as const : "personalized" as const;
    const userId = textValue(row.id, 200);
    const hasNonExpiredSession = Boolean(userId && nonExpiredUsers.has(userId));
    return {
      name: textValue(row.name, 120) || "Sin nombre", email: textValue(row.email, 254),
      createdAt: isoOrNull(row.createdAt), createdMs: Number.isFinite(createdMs) ? createdMs : 0,
      status: hasNonExpiredSession ? "Sesión no vencida" : "Sin sesión vigente",
      hasNonExpiredSession,
      role: textValue(row.role, 30) || "usuario", lastAccess: null as string | null,
      hasPrivateProfile, hasPersonalizedProfile: profileKind === "personalized", hasAutomaticProfile: profileKind === "automatic",
      profileKind, hasPublicProfile: ternaryValue(row.hasPublicProfile),
      hasGoogleAccount: ternaryValue(row.hasGoogleAccount), linkedInstallations: numberValue(row.linkedInstallations),
    };
  }).sort((a, b) => b.createdMs - a.createdMs);
  const items = mapped.slice(0, 100).map((item) => ({
    name: item.name, email: item.email, createdAt: item.createdAt, status: item.status,
    hasNonExpiredSession: item.hasNonExpiredSession, role: item.role, lastAccess: item.lastAccess,
    hasPrivateProfile: item.hasPrivateProfile, hasPersonalizedProfile: item.hasPersonalizedProfile,
    hasAutomaticProfile: item.hasAutomaticProfile, profileKind: item.profileKind,
    hasPublicProfile: item.hasPublicProfile, hasGoogleAccount: item.hasGoogleAccount,
    linkedInstallations: item.linkedInstallations,
  }));
  const moderators = mapped.filter((item) => item.role === "moderator").length;
  return {
    items,
    stats: {
      total: growth.accounts.total,
      activeSessions: growth.sessions.accountsWithNonExpiredSession,
      activeSessionRows: growth.sessions.nonExpiredRows,
      last7: growth.accounts.last7Days,
      last30: growth.accounts.last30Days,
      admins: growth.accounts.admins,
      moderators,
      nonAdminAccounts: growth.accounts.nonAdminAccounts,
      linkedInstallations: growth.installations.linkedInstallations,
      linkedAccounts: growth.installations.linkedAccounts,
      privateProfiles: growth.profiles.total,
      personalizedProfiles: growth.profiles.personalized,
      automaticProfiles: growth.profiles.automatic,
      publicProfiles: growth.accounts.withPublicProfile,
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
  const [aggregates, syncRows, sourceContext] = await Promise.all([publicationAggregates(publicDatabase),
    safePublicSyncRows(publicDatabase), loadSourceContext(privateDatabase, {})]);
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
  const trainingSources = buildSources(syncRows, aggregates, now.getTime(), sourceContext)
    .filter((row) => ["Capacitación Docente", "INFoD / AulaS-TIC", "CeNET / INET"].includes(row.source));
  return {
    source, status: status || null, q: query, page, hasMore: rows.length > 40,
    summary, items, sync: trainingSources,
    fdciControl: { status: sourceContext.fdciControlStatus || "HALTED", lastResult: sourceContext.fdciLastResult },
    generatedAt: now.toISOString(),
  };
}

// ---------- Sources & automations ----------
export async function adminSources(database: CommunityDatabase, publicDatabase: CommunityDatabase, settingsOrNow: Settings | Date = {}, maybeNow = new Date(), fetcher: typeof fetch = fetch) {
  const settings = settingsOrNow instanceof Date ? {} : settingsOrNow;
  const now = settingsOrNow instanceof Date ? settingsOrNow : maybeNow;
  const [syncRows, aggregates, newsSync, newsAuto, sourceContext, operationalLedgers] = await Promise.all([
    safePublicSyncRows(publicDatabase), publicationAggregates(publicDatabase),
    readNewsSyncStatus(database),
    firstRow<Row>(database, 'SELECT auto_publish_enabled AS enabled, policy_version AS policyVersion, updated_at AS updatedAt FROM news_automation_control WHERE id=1'),
    loadSourceContext(database, settings),
    fetchOperationalLedgers(settings, now, fetcher),
  ]);
  sourceContext.operationalLedgers = operationalLedgers;
  const newsOperational = buildNewsOperationalStatus(newsSync, operationalLedgers.news, now);
  const sources = buildSources(syncRows, aggregates, now.getTime(), sourceContext);
  return {
    sources,
    juntas: sourceContext.juntas,
    news: {
      lastAttemptAt: newsOperational.lastAttemptAt, lastSuccessfulAt: newsOperational.lastSuccessAt,
      status: textValue(newsSync?.status, 40) || "unknown", pendingCandidates: numberValue(newsSync?.pendingCandidates),
      autoPublishEnabled: ternaryValue(newsAuto?.enabled), policyVersion: textValue(newsAuto?.policyVersion, 60) || "No disponible",
      updatedAt: isoOrNull(newsAuto?.updatedAt), operational: newsOperational,
    },
    fdci: {
      controlStatus: sourceContext.fdciControlStatus || "UNKNOWN",
      lastResult: sourceContext.fdciLastResult,
      lastErrorCode: sourceContext.fdciLastErrorCode,
      failures: sourceContext.fdciFailures,
      checkpointRevision: sourceContext.fdciCheckpointRevision, checkpointCycle: sourceContext.fdciCheckpointCycle,
      lastCycleStatus: sourceContext.fdciCheckpointStatus, lastCompletedAt: sourceContext.fdciCheckpointCompletedAt,
      pendingQueue: sourceContext.fdciQueue,
    },
    notes: [
      "El último intento real, el último éxito y los pendientes se toman del ledger operativo de GitHub cuando está disponible; si no se pudo leer, se usa el estado público sin inventar valores.",
      "La causa técnica del último fallo solo se muestra como confirmada ante códigos controlados; se diferencia entre error externo, interno y recorrido parcial esperado.",
      "La salud de Juntas se calcula con los checkpoints reales de ejecución; los registros sync_state heredados se muestran como históricos cuando no representan un proceso activo.",
      "Los registros históricos, contenidos estáticos y procesos manuales deshabilitados se muestran como deshabilitados, no como fallas operativas actuales.",
      "El despacho de notificaciones push deshabilitado se informa como deshabilitado y no como plenamente operativo.",
      "Las acciones de escritura siguen limitadas a las operaciones autorizadas; no se ejecutan importaciones manuales desde esta vista.",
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
  const [resources, aggregates, syncRows, sourceContext] = await Promise.all([
    adminResourceUsage(settings, { now: now.getTime() }),
    publicationAggregates(publicDatabase),
    safePublicSyncRows(publicDatabase),
    loadSourceContext(database, settings),
  ]);
  const sources = buildSources(syncRows, aggregates, now.getTime(), sourceContext);
  const sourceCounts = sourceStateCounts(sources);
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
    services: { sourcesOperational: sourceCounts.operational, sourcesDegraded: sourceCounts.degraded, sourcesDisabled: sourceCounts.disabled,
      sourcesUnknown: sourceCounts.unknown, sourcesAttention: sourceCounts.degraded + sourceCounts.unknown, sourcesTotal: sources.length },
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
