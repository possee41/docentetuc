import { createHash } from "node:crypto";
import { adminNotificationStatus } from "./admin-data.ts";
import { CommunityError, type CommunityDatabase } from "./community.ts";
import { importNewsCandidates, NEWS_SOURCES } from "./news-discovery.ts";
import { readNewsAutomation } from "./news-auto-publish.ts";

type Row = Record<string, unknown>;
type Settings = Record<string, string | undefined>;
export type AutomationExecutionMode = "github" | "local_synthetic";
export type AutomationOperationStatus = "running" | "success" | "no_change" | "warning" | "failed";
export type AutomationOperationKind = "trigger_automation_sync" | "retry_automation" | "recover_failed_push" | "diagnose_connectivity";

export const AUTOMATION_OPERATION_KINDS: readonly AutomationOperationKind[] = [
  "trigger_automation_sync", "retry_automation", "recover_failed_push", "diagnose_connectivity",
] as const;

const GITHUB_REPO_OWNER = "possee41";
const GITHUB_REPO_NAME = "docentetuc";
const GITHUB_API_BASE = "https://api.github.com";
const TUC_TIMEZONE = "America/Argentina/Tucuman";

export type AutomationCounts = { new: number | null; updated: number | null; rejected: number | null; duplicates: number | null; published?: number | null };
export type AutomationLastRun = {
  at: string | null; outcome: "ok" | "warning" | "failed" | "neutral"; statusLabel: string; summary: string;
  source: string; counts?: AutomationCounts | null; workflowUrl?: string | null; event?: string | null;
};
export type AutomationSchedule = {
  cron: string; source: string; timesTucuman: string[]; label: string;
  nextRuns: { at: string; tucuman: string; time: string }[];
};
export type AutomationOperation = {
  id: string; kind: string; target: string; summary: string; status: AutomationOperationStatus; resolved: boolean;
  result: Record<string, unknown>; createdAt: string; completedAt: string | null; actorName: string;
};
export type AutomationManual = { enabled: boolean; mode: "local_synthetic" | "github" | null; reason?: string; confirmation?: string };
export type AutomationRetry = { enabled: boolean; reason?: string };
export type FdciAutomationTracking = {
  controlStatus: string; lastResult: string | null; haltReason: string | null; lastLeaseUntil: string | null;
  checkpointRevision: number; checkpointCycle: number; lastCycleStatus: string | null; lastCompletedAt: string | null;
  pendingQueue: number | null;
};
export type AutomationCard = {
  id: string; name: string; category: string; description: string; sourceLabel: string; targetSection: string;
  manual: AutomationManual; retry: AutomationRetry; schedules: AutomationSchedule[]; nextRun: { at: string; tucuman: string; time: string } | null;
  lastRun: AutomationLastRun | null; activeOperation: AutomationOperation | null; limitations: string[];
  fdci?: FdciAutomationTracking;
};
export type ConnectivityCheck = {
  id: string; label: string; host: string; url: string; reachable: boolean; statusCode: number | null;
  latencyMs: number; errorType: string | null;
};
export type PushRecoveryData = {
  dispatchMode: string; schedule: AutomationSchedule[]; nextRun: { at: string; tucuman: string; time: string } | null;
  failed: number; recoverable: number; blocked: number; recoverableIds: string[];
  lastOperation: AutomationOperation | null; lastConnectivity: AutomationOperation | null;
};
export type AutomationsData = {
  generatedAt: string; timezone: string; executionMode: AutomationExecutionMode; githubConfigured: boolean;
  systemVersion: string;
  automations: AutomationCard[]; push: PushRecoveryData;
  latestConnectivity: { operation: AutomationOperation; checks: ConnectivityCheck[]; overall: string } | null;
  operations: AutomationOperation[];
};

export const AUTOMATION_SYSTEM_VERSION = "DocenteTuc 1.3 · Admin 1.0 (tercera etapa, candidata)";

type AutomationDefinition = {
  id: string; name: string; category: string; description: string; targetSection: string;
  source: "github" | "worker"; workflowFile?: string; workflowInputs?: Record<string, string>;
  schedules: { cron: string; source: string }[];
  localSynthetic?: boolean;
  githubManualAllowed: boolean; githubManualReason?: string;
  localManualReason?: string;
  limitations?: string[];
};
const AUTOMATION_DEFINITIONS: AutomationDefinition[] = [
  {
    id: "news", name: "Noticias · descubrimiento", category: "Contenido",
    description: "Recolecta las fuentes autorizadas y guarda hasta 5 candidatas por corrida. La publicación automática depende de la configuración editorial.",
    targetSection: "news", source: "github", workflowFile: "news-discovery.yml",
    workflowInputs: { target: "production", dry_run: "false" },
    schedules: [{ cron: "47 11,23 * * *", source: "GitHub Actions · News discovery" }],
    localSynthetic: true, githubManualAllowed: true,
    limitations: ["GitHub Actions puede demorar ejecuciones programadas.", "El token de GitHub se usa solo del lado servidor y nunca llega al navegador."],
  },
  {
    id: "infd", name: "INFoD / AulaS-TIC", category: "Fuentes públicas",
    description: "Sincronización acotada de cursos y capacitaciones de INFoD / AulaS-TIC.",
    targetSection: "sources", source: "github", workflowFile: "daily-production-sources.yml",
    workflowInputs: { source: "infd", confirm_sime_recovery: "false" },
    schedules: [{ cron: "7 10 * * *", source: "GitHub Actions · Production daily sources" }],
    githubManualAllowed: true,
    localManualReason: "La vista previa sintética solo ejecuta la sincronización local de Noticias; INFoD requiere el workflow de GitHub Actions.",
    limitations: ["En producción requiere la credencial de GitHub Actions configurada en el servidor y las puertas existentes del workflow."],
  },
  {
    id: "cenet", name: "CeNET / INET", category: "Fuentes públicas",
    description: "Sincronización acotada de cursos de CeNET / INET.",
    targetSection: "sources", source: "github", workflowFile: "daily-production-sources.yml",
    workflowInputs: { source: "cenet", confirm_sime_recovery: "false" },
    schedules: [{ cron: "37 10 * * *", source: "GitHub Actions · Production daily sources" }],
    githubManualAllowed: true,
    localManualReason: "La vista previa sintética solo ejecuta la sincronización local de Noticias; CeNET requiere el workflow de GitHub Actions.",
    limitations: ["En producción requiere la credencial de GitHub Actions configurada en el servidor y las puertas existentes del workflow."],
  },
  {
    id: "sime", name: "SIME · vacantes", category: "Fuentes públicas",
    description: "Importación programada de publicaciones SIME. La recuperación manual mantiene las restricciones del workflow.",
    targetSection: "sources", source: "github", workflowFile: "daily-production-sources.yml",
    workflowInputs: { source: "sime", confirm_sime_recovery: "false" },
    schedules: [{ cron: "7 9 * * *", source: "GitHub Actions · Production daily sources" }],
    githubManualAllowed: false,
    githubManualReason: "El workflow restringe la recuperación manual de SIME a un actor autorizado y a SIME_PRODUCTION_RECOVERY_ENABLED=true; no se debilita esa protección desde el panel.",
    localManualReason: "La recuperación manual de SIME no se ejecuta en la vista previa sintética ni se simula; en producción el workflow la restringe a un actor autorizado y a SIME_PRODUCTION_RECOVERY_ENABLED=true.",
    limitations: ["La ejecución programada sigue dependiendo de las variables y protecciones existentes de GitHub."],
  },
  {
    id: "juntas", name: "Juntas · mantenimiento productivo", category: "Fuentes públicas",
    description: "Mantenimiento programado de Juntas y documentos de padrones/comunicados.",
    targetSection: "sources", source: "github", workflowFile: "juntas-maintenance-production.yml",
    workflowInputs: { acknowledge_failed_run: "" },
    schedules: [{ cron: "7 11 * * *", source: "GitHub Actions · Juntas production maintenance" }],
    githubManualAllowed: false,
    githubManualReason: "El workflow exige aprobación del propietario, protección de entorno y reconocimiento explícito de una corrida previa fallida; continúa requiriendo intervención en GitHub.",
    localManualReason: "La vista previa sintética no ejecuta el mantenimiento productivo de Juntas; en producción exige aprobación del propietario, protección del entorno juntas-production y reconocimiento explícito de una corrida fallida.",
    limitations: ["No se desactivan las protecciones del entorno juntas-production."],
  },
  {
    id: "fdci", name: "FDCI · Capacitación Docente", category: "Capacitación",
    description: "Sincronización incremental automática de comisiones FDCI con cursor, deduplicación por hash, cupo acotado y suspensión persistente ante fallos.",
    targetSection: "trainings", source: "github", workflowFile: "fdci-automation.yml",
    workflowInputs: {},
    schedules: [{ cron: "17 11,23 * * *", source: "GitHub Actions · FDCI automatic import" }],
    githubManualAllowed: true,
    localManualReason: "El importador FDCI no se simula en la vista previa local; requiere el gateway Turso y GitHub Actions.",
    limitations: [
      "Cada corrida examina como máximo 2 comisiones/publicaciones, 6 solicitudes oficiales y pausas de 400 ms; el gateway aplica concesión de 600 s, cupo de publicaciones y bloqueo HALTED.",
      "Programación prevista: dos oportunidades diarias (08:17 y 20:17, hora de Tucumán). La ventana de autorización es finita (máximo 24 h) y no existe autorización permanente.",
      "La programación efectiva requiere FDCI_AUTOMATION_ENABLED=true, el entorno fdci-automation, el secreto FDCI_AUTOMATION_SECRET, el gateway FDCI armado y el freno de verificación de CPU; el detalle real se muestra en Seguimiento FDCI.",
      "El disparo manual desde Administración usa el mismo workflow acotado, con confirmación, auditoría, idempotencia y bloqueo de concurrencia; no altera variables, secretos ni la programación automática.",
      "El historial y los registros retirados se conservan en la base; el catálogo público solo muestra aperturas FDCI futuras confirmadas.",
    ],
  },
];
const DEFINITION_BY_ID = new Map(AUTOMATION_DEFINITIONS.map((definition) => [definition.id, definition]));
const ALLOWED_MANUAL_WORKFLOWS = new Set(AUTOMATION_DEFINITIONS.filter((definition) => definition.githubManualAllowed && definition.workflowFile)
  .map((definition) => definition.workflowFile as string));

export function automationDefinition(id: string) { return DEFINITION_BY_ID.get(id) || null; }
export function automationName(id: string) { return automationDefinition(id)?.name || id; }
export function isAutomationId(value: unknown): value is string {
  return typeof value === "string" && AUTOMATION_DEFINITIONS.some((definition) => definition.id === value);
}
export function isAutomationOperationKind(value: unknown): value is AutomationOperationKind {
  return typeof value === "string" && AUTOMATION_OPERATION_KINDS.includes(value as AutomationOperationKind);
}
export function executionMode(settings: Settings): AutomationExecutionMode {
  return settings.AUTOMATION_EXECUTION_MODE === "local_synthetic" ? "local_synthetic" : "github";
}
function githubToken(settings: Settings) { return (settings.GITHUB_AUTOMATION_TOKEN || "").trim(); }
function validToken(token: string) { return token.length >= 20 && /^[A-Za-z0-9_.-]+$/.test(token); }
const TIME_FORMATTER = new Intl.DateTimeFormat("es-AR", {
  timeZone: TUC_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function tucumanDateTime(iso: string) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return { date: "", time: "", label: "" };
  const parts = Object.fromEntries(TIME_FORMATTER.formatToParts(date).map((part) => [part.type, part.value]));
  const dateText = `${parts.day}/${parts.month}/${parts.year}`;
  const time = `${parts.hour}:${parts.minute}`;
  return { date: dateText, time, label: `${dateText} ${time} (Tucumán)` };
}

function expandCronField(expression: string, min: number, max: number): number[] {
  const values = new Set<number>();
  for (const part of expression.split(",")) {
    const text = part.trim();
    if (!text) throw new Error("CRON_INVALID");
    const [rangePart, stepPart] = text.split("/");
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) throw new Error("CRON_INVALID");
    let start = min, end = max;
    if (rangePart !== "*") {
      const bounds = rangePart.split("-");
      if (bounds.length > 2) throw new Error("CRON_INVALID");
      start = Number(bounds[0]);
      end = bounds.length === 2 ? Number(bounds[1]) : stepPart === undefined ? start : max;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) throw new Error("CRON_INVALID");
    }
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

function parseCron(cron: string) {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error("CRON_INVALID");
  const [minute, hour, day, month, weekday] = fields;
  return {
    minutes: expandCronField(minute, 0, 59),
    hours: expandCronField(hour, 0, 23),
    days: day === "*" ? null : new Set(expandCronField(day, 1, 31)),
    months: month === "*" ? null : new Set(expandCronField(month, 1, 12)),
    weekdays: weekday === "*" ? null : new Set(expandCronField(weekday, 0, 6)),
  };
}

export function nextRunsForCron(cron: string, now: Date, count = 2, limitDays = 8) {
  const parsed = parseCron(cron);
  const runs: { at: string; tucuman: string; time: string }[] = [];
  const start = new Date(Math.floor(now.getTime() / 60_000) * 60_000 + 60_000);
  const limit = limitDays * 1440;
  for (let index = 0; index < limit && runs.length < count; index += 1) {
    const candidate = new Date(start.getTime() + index * 60_000);
    if (!parsed.minutes.includes(candidate.getUTCMinutes()) || !parsed.hours.includes(candidate.getUTCHours())) continue;
    if (parsed.days && !parsed.days.has(candidate.getUTCDate())) continue;
    if (parsed.months && !parsed.months.has(candidate.getUTCMonth() + 1)) continue;
    if (parsed.weekdays && !parsed.weekdays.has(candidate.getUTCDay())) continue;
    const at = candidate.toISOString();
    const tuc = tucumanDateTime(at);
    runs.push({ at, tucuman: tuc.label, time: tuc.time });
  }
  return runs;
}

export function tucumanTimesForCron(cron: string) {
  const parsed = parseCron(cron);
  const times = new Set<string>();
  for (const hour of parsed.hours) {
    for (const minute of parsed.minutes) {
      const date = new Date(Date.UTC(2026, 0, 1, hour, minute));
      const tuc = tucumanDateTime(date.toISOString());
      times.add(tuc.time);
    }
  }
  return [...times].sort();
}

function scheduleFromDefinition(schedule: { cron: string; source: string }, now: Date): AutomationSchedule {
  const timesTucuman = tucumanTimesForCron(schedule.cron);
  const isEveryFive = schedule.cron === "*/5 * * * *" || schedule.cron === "2-57/5 * * * *";
  const label = isEveryFive ? "Cada 5 minutos (hora de Tucumán)" : `${timesTucuman.join(" y ")} (hora de Tucumán)`;
  return { cron: schedule.cron, source: schedule.source, timesTucuman, label, nextRuns: nextRunsForCron(schedule.cron, now, 2) };
}

function operationFromRow(row: Row): AutomationOperation {
  const kind = String(row.kind || "");
  const status = ["running", "success", "no_change", "warning", "failed"].includes(String(row.status))
    ? String(row.status) as AutomationOperationStatus : "no_change";
  let result: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(row.resultJson || row.result_json || "{}"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) result = parsed as Record<string, unknown>;
  } catch { /* resultado vacío */ }
  return {
    id: String(row.id || ""), kind, target: String(row.target || ""), summary: String(row.summary || ""), status,
    resolved: Number(row.resolved) === 1, result, createdAt: String(row.createdAt || row.created_at || ""),
    completedAt: row.completedAt || row.completed_at ? String(row.completedAt || row.completed_at) : null,
    actorName: String(row.actorName || row.actor_name || "Administrador"),
  };
}

async function safeAll<T extends Row>(database: CommunityDatabase, sql: string, ...args: unknown[]): Promise<T[]> {
  try { return (await database.prepare(sql).bind(...args).all<T>()).results || []; } catch { return []; }
}
async function safeFirst<T extends Row>(database: CommunityDatabase, sql: string, ...args: unknown[]): Promise<T | null> {
  return (await safeAll<T>(database, sql, ...args))[0] || null;
}
function isoOrNull(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return null;
  const time = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}Z`);
  return Number.isFinite(time) ? new Date(time).toISOString() : value;
}
function statusOutcome(status: unknown): AutomationLastRun["outcome"] {
  const value = String(status || "").toLowerCase();
  if (["success", "ok", "completed", "sent", "published"].includes(value)) return "ok";
  if (["partial", "warning", "pending", "queued", "waiting", "in_progress", "requested", "skipped"].includes(value)) return "warning";
  if (["failed", "failure", "error", "cancelled", "timed_out", "startup_failure", "network_error", "dns_error", "timeout", "http_error", "halted", "removed_from_source"].includes(value)) return "failed";
  return "neutral";
}
function statusLabelFor(status: unknown) {
  const value = String(status || "").toLowerCase();
  return ({
    success: "Correcta", ok: "Correcta", failure: "Fallida", failed: "Fallida", error: "Fallida", partial: "Parcial",
    cancelled: "Cancelada", timed_out: "Tiempo agotado", startup_failure: "Fallo de inicio", in_progress: "En ejecución",
    queued: "En cola", waiting: "En cola", requested: "Solicitada", skipped: "Omitida", network_error: "Error de red",
    timeout: "Tiempo agotado", http_error: "Error HTTP", dns_error: "Error de DNS", halted: "Detenida",
  } as Record<string, string>)[value] || (value ? value : "Sin datos");
}
function failedOutcome(outcome: AutomationLastRun["outcome"]) { return outcome === "failed" || outcome === "warning"; }

function manualState(definition: AutomationDefinition, settings: Settings): AutomationManual {
  const mode = executionMode(settings);
  if (mode === "local_synthetic") {
    if (definition.localSynthetic) {
      return { enabled: true, mode: "local_synthetic",
        confirmation: `Se ejecutará una sincronización sintética local de ${definition.name} sobre datos de prueba. No modifica producción. ¿Continuar?` };
    }
    return { enabled: false, mode: null, reason: definition.localManualReason || "La vista previa sintética solo admite la sincronización local de Noticias." };
  }
  if (!definition.githubManualAllowed) return { enabled: false, mode: null, reason: definition.githubManualReason || "La ejecución manual no está habilitada por las protecciones del workflow." };
  if (!validToken(githubToken(settings))) return { enabled: false, mode: null, reason: "Falta configurar la credencial de GitHub Actions en el servidor; no se simula la ejecución." };
  return { enabled: true, mode: "github",
    confirmation: definition.id === "fdci"
      ? "Se despachará una ejecución FDCI acotada (máximo 2 publicaciones, 6 solicitudes oficiales, concesión de 600 s, ventana finita máxima de 24 h) con parámetros fijos y las protecciones del gateway. No modifica variables, secretos ni la programación automática. ¿Continuar?"
      : `Se despachará una ejecución manual autorizada de ${definition.name} mediante GitHub Actions con los parámetros fijos del workflow. Las protecciones y revisiones de GitHub se conservan. ¿Continuar?` };
}

function countsFromResult(result: Record<string, unknown> | null | undefined): AutomationCounts | null {
  const raw = result?.counts;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const numberOrNull = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
  return {
    new: numberOrNull(source.new), updated: numberOrNull(source.updated), rejected: numberOrNull(source.rejected),
    duplicates: numberOrNull(source.duplicates), ...(source.published !== undefined ? { published: numberOrNull(source.published) } : {}),
  };
}

async function operationRows(database: CommunityDatabase, limit = 60) {
  const rows = await safeAll<Row>(database, `SELECT o.id,o.kind,o.target,o.summary,o.status,o.resolved,o.result_json AS resultJson,
    o.created_at AS createdAt,o.completed_at AS completedAt,COALESCE(u.name,'Administrador') AS actorName
    FROM admin_operations o LEFT JOIN "user" u ON u.id=o.actor_user_id
    ORDER BY o.created_at DESC, o.id DESC LIMIT ?`, limit);
  return rows.map(operationFromRow);
}

function parseSources(raw: unknown) {
  try {
    const parsed = JSON.parse(String(raw || "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

async function lastRunForDefinition(definition: AutomationDefinition, database: CommunityDatabase, operations: AutomationOperation[], now: Date, settings: Settings, fetcher: typeof fetch): Promise<AutomationLastRun | null> {
  let dbLastRun: AutomationLastRun | null = null;
  let dbAttemptMs = 0;
  if (definition.id === "news") {
    const row = await safeFirst<Row>(database, "SELECT last_attempt_at AS lastAttemptAt,last_successful_at AS lastSuccessfulAt,status,pending_candidates AS pendingCandidates,sources_json AS sourcesJson FROM news_sync_status WHERE id=1");
    if (row) {
      const at = isoOrNull(row.lastAttemptAt || row.lastSuccessfulAt);
      dbAttemptMs = at ? Date.parse(at) || 0 : 0;
      const sources = parseSources(row.sourcesJson);
      const okSources = sources.filter((item) => item && typeof item === "object" && (item as Row).status === "OK").length;
      const status = String(row.status || "unknown");
      dbLastRun = {
        at, outcome: statusOutcome(status), statusLabel: statusLabelFor(status),
        summary: `Estado ${status}${sources.length ? ` · ${okSources}/${sources.length} fuentes OK` : ""} · Pendientes en cola: ${Number(row.pendingCandidates || 0)}.`,
        source: "Estado de Noticias (base privada)",
      };
    }
  } else if (definition.id === "infd" || definition.id === "cenet" || definition.id === "sime") {
    const sourceName = definition.id === "infd" ? "INFoD / AulaS-TIC" : definition.id === "cenet" ? "CeNET / INET" : "SIME";
    const row = await safeFirst<Row>(database, "SELECT last_attempt_at AS lastAttemptAt,last_successful_sync_at AS lastSuccessfulAt,sync_status AS status FROM sync_state WHERE source=?", sourceName);
    if (row) {
      const at = isoOrNull(row.lastAttemptAt || row.lastSuccessfulAt);
      dbAttemptMs = at ? Date.parse(at) || 0 : 0;
      const status = String(row.status || "UNKNOWN");
      dbLastRun = {
        at, outcome: statusOutcome(status), statusLabel: statusLabelFor(status),
        summary: `Último intento: ${at || "sin registro"} · Último éxito: ${isoOrNull(row.lastSuccessfulAt) || "sin registro"}.`,
        source: "Estado de fuentes (catálogo público)",
      };
    }
  } else if (definition.id === "juntas") {
    const rows = await safeAll<Row>(database, "SELECT source,last_attempt_at AS lastAttemptAt,last_successful_sync_at AS lastSuccessfulAt,sync_status AS status FROM sync_state WHERE source IN ('Padrones y Comunicados','Padrones','Comunicados')");
    if (rows.length) {
      const latest = rows.map((row) => isoOrNull(row.lastAttemptAt || row.lastSuccessfulAt)).filter(Boolean).sort().at(-1) || null;
      dbAttemptMs = latest ? Date.parse(latest) || 0 : 0;
      const bad = rows.filter((row) => statusOutcome(row.status) !== "ok");
      const outcome = bad.length ? "warning" : "ok";
      dbLastRun = {
        at: latest, outcome, statusLabel: statusLabelFor(outcome === "ok" ? "success" : "partial"),
        summary: `${rows.length} registros de estado de Juntas; ${rows.length - bad.length} correctos.`,
        source: "Estado de fuentes de Juntas (catálogo público)",
      };
    }
  } else if (definition.id === "fdci") {
    const row = await safeFirst<Row>(database, "SELECT status,last_result AS lastResult FROM fdci_automation_control WHERE id=1");
    const checkpoint = await safeFirst<Row>(database, "SELECT revision,cycle,last_cycle_status AS lastCycleStatus,last_completed_at AS lastCompletedAt FROM fdci_import_checkpoint WHERE id=1");
    const status = String(row?.status || "HALTED");
    const active = status !== "HALTED";
    dbLastRun = {
      at: isoOrNull(checkpoint?.lastCompletedAt), outcome: statusOutcome(status), statusLabel: statusLabelFor(status),
      summary: `Control ${status}${row?.lastResult ? ` · Último resultado: ${row.lastResult}` : ""}${checkpoint?.lastCompletedAt ? ` · Último ciclo completo: ${checkpoint.lastCompletedAt}` : " · Sin ciclo completo reciente"} · ${active ? "Automatización incremental habilitada." : "Automatización detenida (HALTED); ejecución manual acotada disponible."}`,
      source: "Control FDCI (base privada)",
    };
    dbAttemptMs = dbLastRun.at ? Date.parse(dbLastRun.at) || 0 : 0;
  }
  const op = operations.find((item) => (item.kind === "trigger_automation_sync" || item.kind === "retry_automation") && item.target === `automation:${definition.id}` && item.status !== "running");
  let opLastRun: AutomationLastRun | null = null;
  let opTime = 0;
  if (op) {
    const completedAt = op.completedAt || op.createdAt;
    opTime = Date.parse(completedAt) || 0;
    const conclusion = String(op.result.conclusion || "");
    const statusKey = op.status === "failed" ? "failed" : conclusion === "success" || op.status === "success" ? "success" : op.status === "no_change" ? "skipped" : conclusion || op.status;
    opLastRun = {
      at: completedAt, outcome: statusOutcome(statusKey), statusLabel: statusLabelFor(statusKey), summary: op.summary,
      source: op.result.mode === "local_synthetic" ? "Ejecución local sintética" : "Ejecución manual desde Administración",
      counts: countsFromResult(op.result), workflowUrl: typeof op.result.workflowUrl === "string" && op.result.workflowUrl.startsWith(`https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/`) ? op.result.workflowUrl : null,
      event: typeof op.result.event === "string" ? op.result.event : null,
    };
  }
  let githubRun: AutomationLastRun | null = null;
  if (executionMode(settings) === "github" && validToken(githubToken(settings)) && definition.workflowFile) {
    const run = await getGithubLatestRun(definition.workflowFile, settings, now, fetcher);
    if (run) {
      githubRun = {
        at: isoOrNull(run.updatedAt || run.createdAt), outcome: statusOutcome(run.conclusion || run.status),
        statusLabel: statusLabelFor(run.conclusion || run.status),
        summary: `GitHub Actions · ${run.event === "schedule" ? "ejecución programada" : "ejecución manual"} · ${statusLabelFor(run.conclusion || run.status)}.`,
        source: "GitHub Actions (último run)", workflowUrl: run.htmlUrl, event: run.event,
      };
    }
  }
  const candidates: { run: AutomationLastRun; time: number }[] = [];
  if (dbLastRun) candidates.push({ run: dbLastRun, time: dbAttemptMs });
  if (opLastRun) candidates.push({ run: opLastRun, time: opTime });
  if (githubRun) candidates.push({ run: githubRun, time: Date.parse(githubRun.at || "") || 0 });
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.time - a.time);
  const chosen = candidates[0].run;
  if (!chosen.counts && opLastRun?.counts && opTime >= dbAttemptMs) return { ...chosen, counts: opLastRun.counts, workflowUrl: chosen.workflowUrl || opLastRun.workflowUrl };
  return chosen;
}

function lastRunForAutomation(definition: AutomationDefinition, operations: AutomationOperation[]) {
  return operations.find((item) => (item.kind === "trigger_automation_sync" || item.kind === "retry_automation") && item.target === `automation:${definition.id}`) || null;
}

async function fdciTrackingState(database: CommunityDatabase): Promise<FdciAutomationTracking> {
  const row = await safeFirst<Row>(database, "SELECT status,last_result AS lastResult FROM fdci_automation_control WHERE id=1");
  const detail = await safeFirst<Row>(database, "SELECT halt_reason AS haltReason,lease_until AS leaseUntil FROM fdci_automation_control WHERE id=1");
  const checkpoint = await safeFirst<Row>(database, "SELECT revision,cycle,last_cycle_status AS lastCycleStatus,last_completed_at AS lastCompletedAt FROM fdci_import_checkpoint WHERE id=1");
  const queue = await safeFirst<Row>(database, "SELECT COUNT(*) AS count FROM fdci_delta_queue");
  const safeCode = (value: unknown, max: number) => {
    const text = typeof value === "string" ? value : "";
    return text.length <= max && /^[A-Z0-9_]{2,60}$/.test(text) ? text : null;
  };
  return {
    controlStatus: safeCode(row?.status, 30) || "UNKNOWN",
    lastResult: safeCode(row?.lastResult, 60),
    haltReason: safeCode(detail?.haltReason, 60),
    lastLeaseUntil: isoOrNull(detail?.leaseUntil),
    checkpointRevision: Math.max(0, Number(checkpoint?.revision ?? 0) || 0),
    checkpointCycle: Math.max(0, Number(checkpoint?.cycle ?? 0) || 0),
    lastCycleStatus: safeCode(checkpoint?.lastCycleStatus, 30),
    lastCompletedAt: isoOrNull(checkpoint?.lastCompletedAt),
    pendingQueue: queue == null ? null : (() => { const count = Number(queue.count ?? Object.values(queue)[0]); return Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : null; })(),
  };
}

export async function adminAutomations(database: CommunityDatabase, publicDatabase: CommunityDatabase, settings: Settings, now = new Date(), fetcher: typeof fetch = fetch): Promise<AutomationsData> {
  await refreshRunningAutomationOperations(database, settings, now, fetcher);
  const operations = await operationRows(database, 80);
  const automationOperations = operations.filter((op) => AUTOMATION_OPERATION_KINDS.includes(op.kind as AutomationOperationKind) || String(op.target || "").startsWith("automation:"));
  const mode = executionMode(settings);
  const tokenConfigured = validToken(githubToken(settings));
  const fdciTracking = await fdciTrackingState(database);
  const cards: AutomationCard[] = [];
  for (const definition of AUTOMATION_DEFINITIONS) {
    const schedules = definition.schedules.map((schedule) => scheduleFromDefinition(schedule, now));
    const nextRuns = schedules.flatMap((schedule) => schedule.nextRuns).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const nextRun = nextRuns[0] || null;
    const manual = manualState(definition, settings);
    const lastRun = await lastRunForDefinition(definition, database, operations, now, settings, fetcher);
    const activeOperation = lastRunForAutomation(definition, operations)?.status === "running"
      ? lastRunForAutomation(definition, operations) : null;
    const retry: AutomationRetry = !manual.enabled
      ? { enabled: false, reason: manual.reason || "La ejecución manual no está disponible en este entorno." }
      : lastRun && failedOutcome(lastRun.outcome)
        ? { enabled: true }
        : { enabled: false, reason: lastRun ? "La última ejecución no presenta un fallo que reintentar." : "No hay una ejecución fallida registrada." };
    cards.push({
      id: definition.id, name: definition.name, category: definition.category, description: definition.description,
      sourceLabel: mode === "local_synthetic" && definition.localSynthetic ? "GitHub Actions en producción · ejecución local sintética en esta vista previa"
        : definition.source === "github" ? "GitHub Actions" : "Cloudflare Worker",
      targetSection: definition.targetSection, manual, retry, schedules, nextRun, lastRun,
      activeOperation, limitations: definition.limitations || [],
      ...(definition.id === "fdci" ? { fdci: fdciTracking } : {}),
    });
  }
  const notifications = await adminNotificationStatus(database, settings).catch(() => null);
  const dispatchMode = notifications?.mode || "disabled";
  const pushSchedules: AutomationSchedule[] = dispatchMode === "worker"
    ? [{ cron: "*/5 * * * *", source: "Cloudflare Worker · despacho push" }].map((s) => scheduleFromDefinition(s, now))
    : [];
  const pushNext = pushSchedules.flatMap((schedule) => schedule.nextRuns)[0] || null;
  const pushState = await pushRecoveryState(database);
  const pushOperation = operations.find((op) => op.kind === "recover_failed_push") || null;
  const lastConnectivityOp = operations.find((op) => op.kind === "diagnose_connectivity") || null;
  const lastConnectivityChecks = lastConnectivityOp && Array.isArray(lastConnectivityOp.result.checks)
    ? lastConnectivityOp.result.checks as ConnectivityCheck[] : [];
  return {
    generatedAt: now.toISOString(), timezone: TUC_TIMEZONE, executionMode: mode, githubConfigured: tokenConfigured,
    systemVersion: AUTOMATION_SYSTEM_VERSION, automations: cards,
    push: { dispatchMode, schedule: pushSchedules, nextRun: pushNext, failed: pushState.failed, recoverable: pushState.recoverable,
      blocked: pushState.blocked, lastOperation: pushOperation },
    latestConnectivity: lastConnectivityOp ? { operation: lastConnectivityOp, checks: lastConnectivityChecks, overall: String(lastConnectivityOp.result.overall || "unknown") } : null,
    operations: automationOperations,
  } as AutomationsData;
}

// ---------- Ejecución local sintética de Noticias (solo vista previa) ----------
async function localSyntheticNewsSync(database: CommunityDatabase, now: Date) {
  const feed = NEWS_SOURCES.find((item) => item.key === "ministry");
  if (!feed) throw new CommunityError("AUTOMATION_FAILED", 503);
  const previous = await safeFirst<Row>(database, "SELECT status FROM news_sync_status WHERE id=1");
  const previousStatus = String(previous?.status || "");
  const url = "https://www.educaciontuc.gov.ar/local-preview/2026/12/15/boletin-novedades-docentes/";
  const title = "Dato sintético local · Boletín de novedades docentes";
  const publishedAt = "2026-12-14T12:00:00.000Z";
  const updatedAt = publishedAt;
  const summary = "Contenido sintético de la vista previa local para evaluar la sincronización manual de Noticias.";
  const fingerprint = createHash("sha256").update(`${title}|${publishedAt}|${updatedAt}|${summary}`).digest("hex");
  const rejected = 1; // Artículo sintético descartado por URL inválida antes de importar.
  const automation = await readNewsAutomation(database);
  const result = await importNewsCandidates(database, [{
    feed, title, url, publishedAt, updatedAt, fingerprint, summary,
  }], now, 5, { autoPublish: automation.enabled });
  const sources = [
    { key: "ministry", status: "OK", articles: 20, latestPublishedAt: publishedAt, errorType: null },
    { key: "atep", status: "OK", articles: 0, latestPublishedAt: null, errorType: null },
    { key: "infod", status: "OK", articles: 0, latestPublishedAt: null, errorType: null },
    { key: "ctera", status: "OK", articles: 0, latestPublishedAt: null, errorType: null },
    { key: "comtucuman", status: "OK", articles: 0, latestPublishedAt: publishedAt, errorType: null },
  ];
  const stamp = now.toISOString();
  await database.prepare(`INSERT INTO news_sync_status(id,last_attempt_at,last_successful_at,status,sources_json,pending_candidates,updated_at)
    VALUES(1,?,?,'success',?,0,?) ON CONFLICT(id) DO UPDATE SET last_attempt_at=excluded.last_attempt_at,
    last_successful_at=excluded.last_successful_at,status='success',sources_json=excluded.sources_json,
    pending_candidates=0,updated_at=excluded.updated_at`)
    .bind(stamp, stamp, JSON.stringify(sources), stamp).run();
  const counts: AutomationCounts = {
    new: result.created, updated: result.updated, rejected, duplicates: result.unchanged, published: result.published,
  };
  return {
    counts, examined: 2,
    resolved: previousStatus === "failed" || previousStatus === "partial",
    summary: `Sincronización local sintética completada: ${result.created} nueva${result.created === 1 ? "" : "s"}, ${result.updated} actualizada${result.updated === 1 ? "" : "s"}, ${rejected} rechazada${rejected === 1 ? "" : "s"}, ${result.unchanged} duplicada${result.unchanged === 1 ? "" : "s"}.`,
  };
}

// ---------- Notificaciones push: recuperación segura ----------
async function pushRecoveryState(database: CommunityDatabase) {
  const failed = Number((await safeFirst<Row>(database, "SELECT COUNT(*) AS count FROM push_deliveries WHERE status='failed'"))?.count || 0);
  const rows = await safeAll<{ id: number }>(database, `SELECT d.id FROM push_deliveries d
    WHERE d.status='failed' AND d.attempts>=1 AND d.attempts<3 AND d.accepted_at IS NULL AND d.sent_at IS NULL
      AND d.next_attempt_at IS NULL AND d.failure_reason IN ('PUSH_503','PUSH_429')
      AND NOT EXISTS (SELECT 1 FROM push_deliveries duplicate WHERE duplicate.endpoint=d.endpoint
        AND duplicate.event_key=d.event_key AND duplicate.id<>d.id AND duplicate.status IN ('sent','pending'))
    ORDER BY d.id LIMIT 25`);
  return { failed, recoverable: rows.length, blocked: Math.max(0, failed - rows.length), recoverableIds: rows.map((row) => String(row.id)) };
}
export async function recoverFailedPushNotifications(database: CommunityDatabase, settings: Settings, now = new Date()) {
  const notifications = await adminNotificationStatus(database, settings).catch(() => null);
  const dispatchMode = notifications?.mode || "disabled";
  const state = await pushRecoveryState(database);
  let recovered = 0;
  if (state.recoverableIds.length) {
    const stamp = now.toISOString();
    for (const id of state.recoverableIds) {
      const result = await database.prepare(`UPDATE push_deliveries SET next_attempt_at=?
        WHERE id=? AND status='failed' AND attempts>=1 AND attempts<3 AND accepted_at IS NULL AND sent_at IS NULL
          AND next_attempt_at IS NULL AND failure_reason IN ('PUSH_503','PUSH_429')`).bind(stamp, Number(id)).run();
      recovered += Math.max(0, Number(result?.meta?.changes || 0));
    }
  }
  const remaining = await pushRecoveryState(database);
  const dispatchNote = dispatchMode === "worker"
    ? "El Worker despachará el reintento en su próximo ciclo, sin crear filas de entrega nuevas."
    : "El despacho de notificaciones está deshabilitado en la configuración vigente; las entregas quedan reprogramadas sin enviarse hasta habilitarlo.";
  const summary = recovered > 0
    ? `Se reprogramaron ${recovered} entrega${recovered === 1 ? "" : "s"} fallida${recovered === 1 ? "" : "s"} para reintento seguro sin duplicar filas. Quedan ${remaining.failed} fallidas (${remaining.blocked} bloqueada${remaining.blocked === 1 ? "" : "s"} por no cumplir los criterios de seguridad). ${dispatchNote}`
    : state.recoverable === 0
      ? `No hay entregas fallidas que cumplan los criterios de reintento seguro (${state.failed} fallidas registradas, ${state.blocked} bloqueadas). ${dispatchNote}`
      : "Las entregas cambiaron durante la operación; no se modificaron filas.";
  return {
    status: recovered > 0 ? "success" as const : "no_change" as const, resolved: false, summary,
    result: { phase: "completed", recovered, failedBefore: state.failed, eligibleBefore: state.recoverable, blocked: remaining.blocked,
      remainingFailed: remaining.failed, duplicateRowsCreated: 0, dispatchMode, completedAt: now.toISOString() },
  };
}

// ---------- Diagnóstico de conectividad externa (URLs fijas permitidas) ----------
const CONNECTIVITY_TARGETS = [
  { id: "news-ministry", label: "Ministerio de Educación de Tucumán (feed)", url: "https://www.educaciontuc.gov.ar/feed/", host: "www.educaciontuc.gov.ar" },
  { id: "news-comtucuman", label: "Comunicación Tucumán (educación)", url: "https://www.comunicaciontucuman.gob.ar/secciones/6/educacion", host: "www.comunicaciontucuman.gob.ar" },
  { id: "news-infod", label: "INFoD / AulaS-TIC (feed)", url: "https://red.infd.edu.ar/feed/", host: "red.infd.edu.ar" },
  { id: "cenet", label: "CeNET / INET", url: "https://cenet.inet.edu.ar/", host: "cenet.inet.edu.ar" },
  { id: "sime", label: "SIME", url: "https://sime.educaciontuc.gov.ar/", host: "sime.educaciontuc.gov.ar" },
  { id: "fdci", label: "FDCI · Capacitación Docente", url: "https://capacitaciondocente.educaciontuc.gov.ar/", host: "capacitaciondocente.educaciontuc.gov.ar" },
] as const;

export async function runConnectivityDiagnostic(fetcher: typeof fetch = fetch, now = new Date(), targetIds?: string[]) {
  const targets = targetIds?.length ? CONNECTIVITY_TARGETS.filter((target) => targetIds.includes(target.id)) : CONNECTIVITY_TARGETS;
  const checks: ConnectivityCheck[] = [];
  const probe = async (target: typeof CONNECTIVITY_TARGETS[number]): Promise<ConnectivityCheck> => {
    const started = performance.now();
    let statusCode: number | null = null;
    let reachable = false;
    let errorType: string | null = null;
    try {
      const response = await fetcher(target.url, {
        method: "GET", redirect: "manual", signal: AbortSignal.timeout(6000),
        headers: { Range: "bytes=0-1023", Accept: "*/*", "User-Agent": "DocenteTuc-Admin-Diagnostic/1.0" },
      });
      statusCode = response.status;
      reachable = response.status >= 200 && response.status < 400;
      try { await response.body?.cancel(); } catch { /* cuerpo liviano o ya cerrado */ }
      if (!reachable) errorType = `HTTP_${response.status}`;
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      errorType = name === "TimeoutError" || name === "AbortError" ? "TIMEOUT" : "NETWORK_ERROR";
    }
    return { id: target.id, label: target.label, host: target.host, url: target.url, reachable, statusCode,
      latencyMs: Math.max(0, Math.round(performance.now() - started)), errorType };
  };
  for (let offset = 0; offset < targets.length; offset += 3) {
    checks.push(...await Promise.all(targets.slice(offset, offset + 3).map(probe)));
  }
  const ok = checks.filter((check) => check.reachable).length;
  const overall = ok === checks.length ? "ok" : ok > 0 ? "warning" : "failed";
  return {
    status: overall === "ok" ? "success" as const : "warning" as const, resolved: false,
    summary: `Diagnóstico de conectividad: ${ok} de ${checks.length} fuentes respondieron correctamente.`,
    result: { phase: "completed", progress: 100, overall, checkedAt: now.toISOString(), checks, counts: null },
    checks, overall,
  };
}

// ---------- Adaptador GitHub Actions (servidor a servidor, sin exponer token) ----------
class GithubAdapterError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}
type GithubRun = { id: number; status: string; conclusion: string | null; event: string; createdAt: string; updatedAt: string; htmlUrl: string };
const githubCache = new Map<string, { expiresAt: number; value: unknown }>();
export function resetAutomationGithubCache() { githubCache.clear(); }
function cacheGet<T>(key: string, now: Date): T | null {
  const entry = githubCache.get(key);
  if (!entry || entry.expiresAt <= now.getTime()) return null;
  return entry.value as T;
}
function cacheSet(key: string, value: unknown, now: Date, ttlMs: number) { githubCache.set(key, { expiresAt: now.getTime() + ttlMs, value }); }

async function githubRequest(path: string, token: string, fetcher: typeof fetch, init: RequestInit = {}) {
  let response: Response;
  try {
    response = await fetcher(`${GITHUB_API_BASE}${path}`, {
      ...init, redirect: "manual", signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "DocenteTuc-Admin",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
      },
    });
  } catch { throw new GithubAdapterError("GITHUB_NETWORK_ERROR"); }
  if (!response.ok) throw new GithubAdapterError(`GITHUB_HTTP_${response.status}`);
  if (response.status === 204) { try { await response.body?.cancel(); } catch { /* vacío */ } return null; }
  try { return await response.json() as unknown; } catch { throw new GithubAdapterError("GITHUB_RESPONSE_INVALID"); }
}

async function githubDefaultBranch(token: string, fetcher: typeof fetch, now: Date) {
  const cached = cacheGet<string>("default-branch", now);
  if (cached) return cached;
  const body = await githubRequest(`/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`, token, fetcher) as { default_branch?: unknown };
  const branch = typeof body?.default_branch === "string" ? body.default_branch.trim() : "";
  if (!/^[A-Za-z0-9._/-]{1,100}$/.test(branch) || branch.includes("..")) throw new GithubAdapterError("GITHUB_BRANCH_INVALID");
  cacheSet("default-branch", branch, now, 10 * 60_000);
  return branch;
}

function githubRunFromRaw(raw: unknown): GithubRun | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = Number(row.id);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const status = ["queued", "in_progress", "completed", "waiting", "requested", "pending"].includes(String(row.status)) ? String(row.status) : "queued";
  const conclusion = row.conclusion == null ? null : ["success", "failure", "cancelled", "timed_out", "skipped", "neutral", "startup_failure"].includes(String(row.conclusion)) ? String(row.conclusion) : "failure";
  const event = ["schedule", "workflow_dispatch", "push"].includes(String(row.event)) ? String(row.event) : "workflow_dispatch";
  const createdAt = typeof row.created_at === "string" && Number.isFinite(Date.parse(row.created_at)) ? new Date(row.created_at).toISOString() : new Date(0).toISOString();
  const updatedAt = typeof row.updated_at === "string" && Number.isFinite(Date.parse(row.updated_at)) ? new Date(row.updated_at).toISOString() : createdAt;
  return { id, status, conclusion, event, createdAt, updatedAt, htmlUrl: `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/actions/runs/${id}` };
}

async function githubWorkflowRuns(workflowFile: string, token: string, fetcher: typeof fetch, now: Date, force = false) {
  const key = `runs:${workflowFile}`;
  if (!force) {
    const cached = cacheGet<GithubRun[]>(key, now);
    if (cached) return cached;
  }
  const body = await githubRequest(`/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?per_page=10`, token, fetcher) as { workflow_runs?: unknown };
  const runs = (Array.isArray(body?.workflow_runs) ? body.workflow_runs : []).map(githubRunFromRaw).filter((run): run is GithubRun => Boolean(run));
  if (!force) cacheSet(key, runs, now, 45_000);
  return runs;
}

export async function getGithubLatestRun(workflowFile: string, settings: Settings, now: Date, fetcher: typeof fetch = fetch) {
  if (!DEFINITION_BY_WORKFLOW.has(workflowFile)) return null;
  const token = githubToken(settings);
  if (!validToken(token)) return null;
  try {
    const runs = await githubWorkflowRuns(workflowFile, token, fetcher, now);
    return runs[0] || null;
  } catch { return null; }
}
const DEFINITION_BY_WORKFLOW = new Map(AUTOMATION_DEFINITIONS.filter((definition) => definition.workflowFile).map((definition) => [definition.workflowFile as string, definition]));

export async function dispatchGithubAutomation(definition: AutomationDefinition, settings: Settings, now: Date, fetcher: typeof fetch = fetch) {
  const canonical = DEFINITION_BY_ID.get(definition?.id);
  if (!canonical || canonical !== definition || !canonical.githubManualAllowed || !canonical.workflowFile ||
      !ALLOWED_MANUAL_WORKFLOWS.has(canonical.workflowFile)) {
    return { ok: false as const, status: "no_change" as const, code: "AUTOMATION_NOT_ALLOWED",
      summary: "Esta automatización no está autorizada para despacho manual desde Administración.",
      result: { automationId: typeof definition?.id === "string" ? definition.id : "", mode: "github", phase: "blocked", progress: 0, counts: null, errorCode: "AUTOMATION_NOT_ALLOWED" } };
  }
  const token = githubToken(settings);
  if (!validToken(token)) {
    return { ok: false as const, status: "no_change" as const, code: "GITHUB_CREDENTIAL_MISSING",
      summary: "Falta configurar la credencial de GitHub Actions en el servidor; no se ejecutó la sincronización.",
      result: { automationId: canonical.id, mode: "github", phase: "blocked", progress: 0, counts: null, errorCode: "GITHUB_CREDENTIAL_MISSING" } };
  }
  try {
    const ref = await githubDefaultBranch(token, fetcher, now);
    const runs = await githubWorkflowRuns(canonical.workflowFile, token, fetcher, now, true);
    const active = runs.find((run) => ["queued", "in_progress", "waiting", "requested", "pending"].includes(run.status));
    if (active) {
      return { ok: false as const, status: "no_change" as const, code: "AUTOMATION_BUSY",
        summary: "Ya hay una ejecución de este workflow en curso en GitHub Actions. Esperá a que termine antes de iniciar otra.",
        result: { automationId: canonical.id, mode: "github", phase: "blocked", progress: 0, counts: null, errorCode: "AUTOMATION_BUSY", activeRunId: active.id, workflowUrl: active.htmlUrl } };
    }
    await githubRequest(`/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/actions/workflows/${encodeURIComponent(canonical.workflowFile)}/dispatches`, token, fetcher, {
      method: "POST", body: JSON.stringify({ ref, inputs: canonical.workflowInputs || {} }),
    });
    githubCache.delete(`runs:${canonical.workflowFile}`);
    const dispatchedAt = now.toISOString();
    return { ok: true as const, status: "running" as const,
      summary: "Sincronización manual encolada en GitHub Actions. Esperando ejecución…",
      result: { automationId: canonical.id, mode: "github", phase: "dispatched", progress: 15,
        counts: { new: null, updated: null, rejected: null, duplicates: null }, workflowFile: canonical.workflowFile, ref,
        dispatchedAt, startedAt: dispatchedAt, githubRunId: null, workflowUrl: null, conclusion: null, event: "workflow_dispatch" } };
  } catch (error) {
    const code = error instanceof GithubAdapterError ? error.code : "GITHUB_DISPATCH_FAILED";
    const message = code === "GITHUB_HTTP_401" || code === "GITHUB_HTTP_403"
      ? "GitHub rechazó la credencial o no tiene permiso para despachar workflows; revisá la configuración del servidor."
      : code === "GITHUB_HTTP_404" ? "El workflow no está disponible en el repositorio configurado." : "No se pudo despachar el workflow en GitHub Actions.";
    return { ok: false as const, status: "failed" as const, code,
      summary: message, result: { automationId: canonical.id, mode: "github", phase: "failed", progress: 0, counts: null, errorCode: code } };
  }
}

async function snapshotCountsForAutomation(database: CommunityDatabase, automationId: string, startedAt: string): Promise<AutomationCounts | null> {
  if (automationId !== "news") return { new: null, updated: null, rejected: null, duplicates: null };
  const newCount = Number((await safeFirst<Row>(database, "SELECT COUNT(*) AS count FROM news_items WHERE created_at>=?", startedAt))?.count || 0);
  const updatedCount = Number((await safeFirst<Row>(database, "SELECT COUNT(*) AS count FROM news_items WHERE created_at<? AND updated_at>=?", startedAt, startedAt))?.count || 0);
  const rejectedCount = Number((await safeFirst<Row>(database, "SELECT COUNT(*) AS count FROM news_events WHERE action='reject' AND created_at>=?", startedAt))?.count || 0);
  return { new: newCount, updated: updatedCount, rejected: rejectedCount, duplicates: null };
}

export async function refreshRunningAutomationOperations(database: CommunityDatabase, settings: Settings, now = new Date(), fetcher: typeof fetch = fetch) {
  const running = (await operationRows(database, 40)).filter((op) => op.status === "running" && (op.kind === "trigger_automation_sync" || op.kind === "retry_automation"));
  if (!running.length) return;
  const token = githubToken(settings);
  for (const op of running) {
    const result = { ...op.result };
    if (result.mode === "local_synthetic") {
      const created = Date.parse(op.createdAt);
      if (Number.isFinite(created) && now.getTime() - created > 5 * 60_000) {
        const completedAt = now.toISOString();
        await database.prepare("UPDATE admin_operations SET status='failed',resolved=0,summary=?,result_json=?,completed_at=? WHERE id=? AND status='running'")
          .bind("La sincronización local sintética se interrumpió antes de finalizar.", JSON.stringify({ ...result, phase: "failed", progress: 100, errorCode: "LOCAL_SYNC_INTERRUPTED" }), completedAt, op.id).run();
      }
      continue;
    }
    if (result.mode !== "github" || !validToken(token)) continue;
    const workflowFile = typeof result.workflowFile === "string" && DEFINITION_BY_WORKFLOW.has(result.workflowFile) ? result.workflowFile : null;
    if (!workflowFile) continue;
    try {
      const runs = await githubWorkflowRuns(workflowFile, token, fetcher, now, true);
      const dispatchedAt = typeof result.dispatchedAt === "string" ? Date.parse(result.dispatchedAt) : 0;
      const run = result.githubRunId
        ? runs.find((item) => item.id === Number(result.githubRunId))
        : runs.find((item) => item.event === "workflow_dispatch" && Date.parse(item.createdAt) >= dispatchedAt - 5_000);
      if (!run) continue;
      const automationId = String(result.automationId || "news");
      const startedAt = typeof result.startedAt === "string" ? result.startedAt : op.createdAt;
      let nextResult: Record<string, unknown> = { ...result, githubRunId: run.id, workflowUrl: run.htmlUrl, event: run.event };
      let status: AutomationOperationStatus = "running";
      let summary = op.summary;
      let resolved = false;
      let completedAt: string | null = null;
      if (run.status === "completed") {
        const conclusion = run.conclusion || "failure";
        const succeeded = conclusion === "success";
        const skipped = conclusion === "skipped" || conclusion === "neutral";
        status = succeeded ? "success" : skipped ? "warning" : "failed";
        resolved = op.kind === "retry_automation" && succeeded;
        const counts = succeeded ? await snapshotCountsForAutomation(database, automationId, startedAt) : { new: null, updated: null, rejected: null, duplicates: null };
        summary = succeeded ? `Ejecución manual completada en GitHub Actions (${automationName(automationId)}).`
          : skipped ? `La ejecución de GitHub Actions finalizó omitida (${conclusion}).`
          : `La ejecución manual falló en GitHub Actions (${conclusion}).`;
        completedAt = run.updatedAt || now.toISOString();
        nextResult = { ...nextResult, phase: succeeded ? "completed" : "failed", progress: 100, conclusion, counts, finishedAt: completedAt };
      } else if (run.status === "in_progress") {
        nextResult = { ...nextResult, phase: "in_progress", progress: 65, conclusion: null };
        summary = "Ejecución en curso en GitHub Actions…";
      } else {
        nextResult = { ...nextResult, phase: "queued", progress: 25, conclusion: null };
        summary = "Ejecución en cola en GitHub Actions…";
      }
      const serialized = JSON.stringify(nextResult);
      if (serialized.length > 16000) nextResult = { ...nextResult, checks: undefined, counts: nextResult.counts, truncated: true };
      await database.prepare("UPDATE admin_operations SET summary=?,status=?,resolved=?,result_json=?,completed_at=? WHERE id=? AND status='running'")
        .bind(summary, status, resolved ? 1 : 0, JSON.stringify(nextResult), completedAt, op.id).run();
    } catch { /* Si GitHub no responde, la operación permanece en curso para el próximo sondeo. */ }
  }
}

export async function executeAutomationOperation(kind: AutomationOperationKind, database: CommunityDatabase, _publicDatabase: CommunityDatabase, settings: Settings, input: Record<string, unknown>, now = new Date(), fetcher: typeof fetch = fetch): Promise<{ status: AutomationOperationStatus; resolved: boolean; summary: string; result: Record<string, unknown> }> {
  if (kind === "recover_failed_push") return recoverFailedPushNotifications(database, settings, now);
  if (kind === "diagnose_connectivity") {
    const diagnostic = await runConnectivityDiagnostic(fetcher, now);
    return { status: diagnostic.status, resolved: false, summary: diagnostic.summary, result: diagnostic.result };
  }
  const automationId = typeof input.automationId === "string" ? input.automationId.trim() : "";
  const definition = automationDefinition(automationId);
  if (!definition) throw new CommunityError("INVALID_OPERATION", 400);
  const manual = manualState(definition, settings);
  if (!manual.enabled) {
    return { status: "no_change", resolved: false, summary: manual.reason || "La ejecución manual no está disponible en este entorno.",
      result: { automationId, phase: "blocked", progress: 0, counts: null, errorCode: "AUTOMATION_UNAVAILABLE" } };
  }
  if (kind === "retry_automation") {
    const operations = await operationRows(database, 80);
    const lastRun = await lastRunForDefinition(definition, database, operations, now, settings, fetcher);
    if (!lastRun || !failedOutcome(lastRun.outcome)) {
      throw new CommunityError("AUTOMATION_NOT_FAILED", 409);
    }
  }
  if (manual.mode === "local_synthetic") {
    if (definition.id !== "news") throw new CommunityError("INVALID_OPERATION", 400);
    const result = await localSyntheticNewsSync(database, now);
    return { status: "success", resolved: result.resolved, summary: result.summary,
      result: { automationId: definition.id, mode: "local_synthetic", phase: "completed", progress: 100,
        counts: result.counts, examined: result.examined, startedAt: now.toISOString(), finishedAt: now.toISOString() } };
  }
  const dispatch = await dispatchGithubAutomation(definition, settings, now, fetcher);
  if (!dispatch.ok) return { status: dispatch.status, resolved: false, summary: dispatch.summary, result: dispatch.result };
  return { status: dispatch.status, resolved: false, summary: dispatch.summary, result: dispatch.result };
}
