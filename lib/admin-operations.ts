import { adminNotificationStatus } from "./admin-data.ts";
import { adminResourceUsage, adminSources, buildNewsOperationalStatus, readNewsSyncStatus } from "./admin-console.ts";
import { requireCommunityAdmin } from "./community-admin.ts";
import { CommunityError, type CommunityDatabase } from "./community.ts";
import { publishEligibleCandidates } from "./news-admin.ts";
import { readNewsAutomation, writeNewsAutomation } from "./news-auto-publish.ts";
import { AUTOMATION_SYSTEM_VERSION, automationName, executeAutomationOperation, isAutomationId, isAutomationOperationKind, runConnectivityDiagnostic } from "./automation-control.ts";
import { OPERATIONAL_CONDITION_LABELS, type OperationalStatus } from "./operational-status.ts";

type Row = Record<string, unknown>;
type Settings = Record<string, string | undefined>;

export const ADMIN_SYSTEM_VERSION = AUTOMATION_SYSTEM_VERSION;
export const ADMIN_OPERATION_KINDS = ["run_diagnostics", "recover_expired_lease", "publish_eligible_candidates", "set_news_automation", "trigger_automation_sync", "retry_automation", "recover_failed_push", "diagnose_connectivity"] as const;
export type AdminOperationKind = typeof ADMIN_OPERATION_KINDS[number];
export type AdminOperationStatus = "running" | "success" | "no_change" | "warning" | "failed";

export const INCIDENT_CLASSIFICATION_LABELS = {
  resolvable_admin: "Solucionable desde Administración",
  requires_configuration: "Requiere configuración",
  external: "Externo al sistema",
  requires_programming: "Requiere programación",
  resolved: "Resuelta",
} as const;
export type IncidentClassification = keyof typeof INCIDENT_CLASSIFICATION_LABELS;
export type IncidentSeverity = "high" | "medium" | "low";

export type DiagnosticCheck = {
  id: string;
  label: string;
  status: "ok" | "warning" | "failed" | "not_verified" | "disabled";
  detail: string;
};
export type AdminDiagnostics = {
  checkedAt: string;
  overall: "ok" | "warning" | "failed";
  scope?: "general" | "source";
  source?: { id: string; label: string; lifecycle?: string; health?: { state: string; label: string; reason: string }; pendingNote?: string; operational?: OperationalStatus };
  checks: DiagnosticCheck[];
};
export type AdminOperation = {
  id: string;
  kind: AdminOperationKind;
  target: string;
  summary: string;
  status: AdminOperationStatus;
  resolved: boolean;
  result: Record<string, unknown>;
  createdAt: string;
  completedAt: string | null;
  actorName: string;
};
export type IncidentAction = {
  id: string;
  label: string;
  kind: "operation" | "navigate";
  operationAction?: AdminOperationKind;
  navigateTo?: string;
  enabled: boolean;
  reason?: string;
  requiresConfirm?: boolean;
  confirmText?: string;
};
export type AdminIncident = {
  id: string;
  area: string;
  service: string;
  title: string;
  summary: string;
  occurredAt: string | null;
  severity: IncidentSeverity;
  impact: string;
  cause: { status: "confirmed" | "pending"; text: string };
  classification: IncidentClassification;
  suggestions: string[];
  evidence: string[];
  actions: IncidentAction[];
  technicalReport: string;
  openCodeContext?: string[];
  lastIntervention?: AdminOperation;
  operational?: OperationalStatus;
};

const SEVERITY_ORDER: Record<IncidentSeverity, number> = { high: 0, medium: 1, low: 2 };
const EXTERNAL_SOURCE_CODES = new Set(["DNS_ERROR", "NETWORK_ERROR", "TIMEOUT", "HTTP_ERROR", "REDIRECT_ERROR", "HTML_RESPONSE", "EMPTY_RESPONSE", "PARSE_ERROR", "SCHEMA_ERROR", "FORMAT_CHANGED"]);
const NEWS_SYNC_STALE_MS = 26 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function safeAll<T extends Row>(database: CommunityDatabase, sql: string, ...args: unknown[]): Promise<T[]> {
  try {
    const result = await database.prepare(sql).bind(...args).all<T>();
    return result.results || [];
  } catch { return []; }
}
async function safeFirst<T extends Row>(database: CommunityDatabase, sql: string, ...args: unknown[]): Promise<T | null> {
  const rows = await safeAll<T>(database, sql, ...args);
  return rows[0] || null;
}
async function safeCount(database: CommunityDatabase, sql: string, ...args: unknown[]) {
  const row = await safeFirst<{ count: unknown }>(database, sql, ...args);
  return Number.isFinite(Number(row?.count)) ? Math.max(0, Number(row?.count)) : 0;
}
function text(value: unknown, max = 500) {
  return typeof value === "string" ? value.normalize("NFC").slice(0, max) : "";
}
function iso(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const time = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.replace(" ", "T")}Z`);
  return Number.isFinite(time) ? new Date(time).toISOString() : value;
}
function displayDateTime(value: unknown) {
  const normalized = iso(value);
  if (!normalized) return "sin registro";
  const date = new Date(normalized);
  if (!Number.isFinite(date.getTime())) return normalized;
  try {
    return new Intl.DateTimeFormat("es-AR", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Argentina/Tucuman" }).format(date);
  } catch { return normalized; }
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}
function reportSanitize(value: string) {
  return value
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, "[correo redactado]")
    .replace(/\b(?:authorization|bearer|token|secret|password|clave|contraseña)\s*[:=]\s*[^\s,;]+/gi, "$1=[redactado]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "[valor largo redactado]");
}

function labelForKind(kind: string) {
  return ({
    run_diagnostics: "Diagnóstico del sistema",
    recover_expired_lease: "Liberar bloqueo vencido",
    publish_eligible_candidates: "Publicar candidatas aptas",
    set_news_automation: "Cambiar publicación automática",
    trigger_automation_sync: "Sincronización manual",
    retry_automation: "Reintento de automatización",
    recover_failed_push: "Recuperar notificaciones fallidas",
    diagnose_connectivity: "Diagnóstico de conectividad externa",
  } as Record<string, string>)[kind] || "Operación administrativa";
}

function operationFromRow(row: Row): AdminOperation {
  const kind = ADMIN_OPERATION_KINDS.includes(String(row.kind) as AdminOperationKind) ? String(row.kind) as AdminOperationKind : "run_diagnostics";
  const status = ["running", "success", "no_change", "warning", "failed"].includes(String(row.status))
    ? String(row.status) as AdminOperationStatus : "no_change";
  return {
    id: text(row.id, 80), kind, target: text(row.target, 160), summary: text(row.summary, 400), status,
    resolved: Number(row.resolved) === 1, result: parseJsonObject(row.resultJson || row.result_json),
    createdAt: iso(row.createdAt || row.created_at) || new Date().toISOString(),
    completedAt: iso(row.completedAt || row.completed_at),
    actorName: text(row.actorName || row.actor_name, 120) || "Administrador",
  };
}

export async function listAdminOperations(database: CommunityDatabase, limit = 40): Promise<AdminOperation[]> {
  const bounded = Math.min(100, Math.max(1, Math.trunc(limit)));
  const rows = await safeAll<Row>(database, `SELECT o.id,o.kind,o.target,o.summary,o.status,o.resolved,o.result_json AS resultJson,
    o.created_at AS createdAt,o.completed_at AS completedAt,COALESCE(u.name,'Administrador') AS actorName
    FROM admin_operations o LEFT JOIN "user" u ON u.id=o.actor_user_id
    ORDER BY o.created_at DESC, o.id DESC LIMIT ?`, bounded);
  return rows.map(operationFromRow);
}

function sourceReferenceFiles(source: string) {
  if (source === "SIME") return ["scripts/daily-sources.mjs", "workers/sime-receiver.mjs", "lib/admin-console.ts"];
  if (["INFoD / AulaS-TIC", "CeNET / INET"].includes(source)) return ["scripts/daily-sources.mjs", "workers/source-import-gateway.mjs", "workers/turso-public-owner.mjs"];
  if (["Padrones", "Comunicados", "Padrones y Comunicados", "Llamados abiertos"].includes(source)) return ["scripts/juntas-maintenance.mjs", "scripts/juntas-production.mjs", "workers/juntas-checkpoint-gateway.mjs", "lib/admin-console.ts"];
  if (source === "Capacitación Docente") return ["workers/fdci-receiver.mjs", "scripts/import-gate.mjs", "lib/admin-console.ts"];
  return ["lib/admin-console.ts", "lib/admin-operations.ts"];
}

function sourceImpact(source: string) {
  if (source === "SIME") return "Las inscripciones o vacantes nuevas de SIME pueden incorporarse con demora hasta la próxima corrida exitosa; los datos ya publicados no se modifican.";
  if (["INFoD / AulaS-TIC", "CeNET / INET"].includes(source)) return "Cursos nuevos de esta plataforma pueden demorar en aparecer; el catálogo ya publicado permanece disponible.";
  if (["Padrones", "Comunicados", "Padrones y Comunicados"].includes(source)) return "Pueden quedar documentos oficiales en carpetas o grupos parciales sin incorporar; los documentos ya indexados siguen disponibles.";
  return "Las publicaciones nuevas de esta fuente pueden no estar actualizadas para los usuarios.";
}

const JUNTAS_AGGREGATE_SOURCE = "Padrones y Comunicados";
const JUNTAS_CATEGORY_SOURCES = new Set(["Padrones", "Comunicados"]);
const JUNTAS_FRESHNESS_MS = 26 * 60 * 60 * 1000;
function operationalEvidence(operational?: OperationalStatus): string[] {
  if (!operational) return [];
  const lines = [
    `Último intento real: ${operational.lastAttemptAt || "sin registro"} (${operational.lastAttemptSource})`,
    `Última ejecución exitosa: ${operational.lastSuccessAt || "sin registro"} (${operational.lastSuccessSource})`,
    `Pendientes operativos: ${operational.pendingCount == null ? "no disponible" : `${operational.pendingCount} ${operational.pendingLabel}`} (${operational.pendingSource})`,
    `Clasificación operativa: ${OPERATIONAL_CONDITION_LABELS[operational.condition] || operational.condition} — ${operational.conditionDetail}`,
  ];
  if (operational.lastFailure) {
    lines.push(`Último fallo técnico: ${operational.lastFailure.confirmed ? "confirmado" : "no confirmado"}${operational.lastFailure.code ? ` (${operational.lastFailure.code})` : ""} — ${operational.lastFailure.message} (${operational.lastFailure.source})`);
  }
  return lines;
}

function sourceAttentionIncidents(sources: Awaited<ReturnType<typeof adminSources>>["sources"], now = new Date()): AdminIncident[] {
  const incidents: AdminIncident[] = [];
  for (const row of sources) {
    if (!["degraded", "unknown"].includes(row.health.state)) continue;
    // "Padrones y Comunicados" is the aggregate view of the same checkpoints
    // already represented by Padrones and Comunicados; never duplicate it.
    if (row.source === JUNTAS_AGGREGATE_SOURCE) continue;
    if (JUNTAS_CATEGORY_SOURCES.has(row.source)) {
      // A bounded partial sweep without errors and with recent activity is
      // normal pending work, not an incident. Errors and stale activity stay
      // visible as incidents below.
      if (row.health.subtype === "partial-expected") continue;
      const lastAttempt = row.lastAttemptAt ? Date.parse(row.lastAttemptAt) : Number.NaN;
      const recent = Number.isFinite(lastAttempt) && now.getTime() - lastAttempt <= JUNTAS_FRESHNESS_MS;
      if (row.health.state === "degraded" && !row.errorCode && recent) continue;
    }
    const operational = row.operational;
    const lastFailure = operational?.lastFailure || null;
    const operationalExternal = operational?.condition === "external_error" && !JUNTAS_CATEGORY_SOURCES.has(row.source);
    const externalCode = operationalExternal || EXTERNAL_SOURCE_CODES.has(row.status) || row.health.subtype === "external";
    const partial = row.health.subtype === "partial" || row.health.subtype === "partial-expected" || row.health.subtype === "juntas-error";
    const classification: IncidentClassification = externalCode ? "external" : "requires_programming";
    const confirmed = Boolean(lastFailure?.confirmed) || partial;
    const severity: IncidentSeverity = row.health.state === "unknown" ? "low" : "medium";
    const operationalCauseText = lastFailure
      ? `${lastFailure.confirmed ? "Causa técnica confirmada" : "Causa técnica no confirmada"}${lastFailure.code ? ` (${lastFailure.code})` : ""}: ${lastFailure.message} Fuente: ${lastFailure.source}.`
      : null;
    const causeText = operationalCauseText || (partial ? row.health.reason
      : externalCode ? `La fuente informa un código de comunicación ${row.status}; el detalle controlado está en la evidencia.`
      : row.health.subtype === "stale" ? `${row.health.reason} El estado disponible no registra la causa de la corrida faltante.`
      : `La fuente informa estado ${row.status || "desconocido"}; la causa raíz no está confirmada y requiere diagnóstico.`);
    const suggestions = partial
      ? ["Continuar con las ejecuciones programadas acotadas de Juntas; no se ejecuta una importación manual desde Administración.",
         "Si se necesita adelantar la cola, generar el informe técnico para una continuación autorizada."]
      : ["Ejecutar el diagnóstico específico de esta fuente para revisar estado, catálogo, checkpoints y conectividad.",
         "Generar el informe técnico para revisar el workflow, receptor o fuente sin exponer credenciales.",
         "No se ejecuta una sincronización manual no autorizada."];
    const operationalLines = operationalEvidence(operational);
    const openCodeContext = [
      `Fuente técnica: ${row.source} (${row.label || row.source})`,
      `Ciclo de vida: ${row.lifecycle || "no informado"}`,
      `Salud clasificada: ${row.health.state} · ${row.health.label} · subtipo ${row.health.subtype}`,
      `sync_state: status=${row.status}; último intento=${row.syncStateLastAttemptAt || "sin registro"}; último éxito=${row.syncStateLastSuccessfulAt || "sin registro"}; error=${row.errorCode || "ninguno"}`,
      `Catálogo público: ${row.itemCount == null ? "conteo no disponible" : `${row.itemCount} registros`}`,
      `Pendientes conocidos: ${row.pendingNote || "no informado"}`,
      ...operationalLines.map((line) => `Operación real: ${line}`),
      `Umbral aplicado: ${["SIME", "INFoD / AulaS-TIC", "CeNET / INET"].includes(row.source) ? "26 h para fuente diaria activa" : "checkpoints/cobertura de Juntas o 48 h"}`,
      `Referencias sugeridas: ${sourceReferenceFiles(row.source).join(", ")}`,
      "Restricción: no modificar estados ni datos manualmente; no ejecutar importaciones productivas sin autorización explícita.",
    ];
    incidents.push({
      id: `source:${row.source}`,
      area: "Fuentes y automatizaciones",
      service: row.label || row.source,
      title: `${row.label || row.source}: ${row.health.label.toLowerCase()}`,
      summary: `${row.health.reason} Último intento real: ${displayDateTime(operational?.lastAttemptAt || row.lastAttemptAt)}. Último éxito: ${displayDateTime(operational?.lastSuccessAt || row.lastSuccessfulSyncAt)}. ${row.pendingNote || ""}`,
      occurredAt: iso(operational?.lastAttemptAt || row.lastAttemptAt) || iso(operational?.lastSuccessAt || row.lastSuccessfulSyncAt),
      severity,
      impact: sourceImpact(row.source),
      cause: { status: confirmed ? "confirmed" : "pending", text: causeText },
      classification,
      suggestions,
      evidence: [
        `Fuente: ${row.label || row.source} (${row.source})`,
        `Tipo de proceso: ${row.lifecycle || "no informado"}`,
        `Estado informado: ${row.status || "sin datos"}`,
        `Último intento (estado público): ${iso(row.syncStateLastAttemptAt) || "sin registro"}`,
        `Último éxito (estado público): ${iso(row.syncStateLastSuccessfulAt) || "sin registro"}`,
        `Registros en catálogo: ${row.itemCount == null ? "no informado" : row.itemCount}`,
        `Pendientes: ${row.pendingNote || "no informado"}`,
        ...operationalLines,
        row.errorCode ? `Código de error controlado: ${row.errorCode}` : "Sin código de error controlado",
      ],
      actions: [
        { id: "diagnose", label: "Diagnosticar esta fuente", kind: "operation", operationAction: "run_diagnostics", enabled: true },
        { id: "sources", label: "Ver fuentes", kind: "navigate", navigateTo: "sources", enabled: true },
        { id: "automations", label: "Abrir Automatizaciones", kind: "navigate", navigateTo: "automations", enabled: true },
      ],
      openCodeContext,
      operational,
      technicalReport: "",
    });
  }
  return incidents;
}

function buildReport(incident: Omit<AdminIncident, "technicalReport">, operations: AdminOperation[]) {
  const relevant = operations.filter((op) => op.target === incident.id || op.result.incidentId === incident.id).slice(0, 8);
  const objective = incident.classification === "requires_configuration"
    ? "Revisar y corregir la configuración autorizada que mantiene este problema, sin exponer credenciales."
    : incident.classification === "external"
      ? "Determinar si la causa es externa al sistema y definir una mitigación segura verificable."
      : incident.classification === "requires_programming"
        ? "Diagnosticar y corregir la causa técnica del problema manteniendo Turso como autoridad y sin alterar automatizaciones productivas sin autorización."
        : "Aplicar una solución segura desde Administración y verificar que la incidencia quede resuelta.";
  const attempted = relevant.length
    ? relevant.map((op) => `- ${op.createdAt} · ${labelForKind(op.kind)} · ${op.status}${op.resolved ? " · resuelta" : ""} · ${op.summary}`).join("\n")
    : "- Sin intervenciones registradas desde Administración para esta incidencia.";
  return reportSanitize(`# Informe técnico · DocenteTuc Admin 3.0

## Versión del sistema
${ADMIN_SYSTEM_VERSION}

## Objetivo de la corrección
${objective}

## Contexto
- Incidencia: ${incident.id}
- Título: ${incident.title}
- Área: ${incident.area}
- Servicio afectado: ${incident.service}
- Ocurrió: ${incident.occurredAt || "sin fecha confirmada"}
- Gravedad: ${incident.severity}
- Clasificación: ${INCIDENT_CLASSIFICATION_LABELS[incident.classification]}

## Error o situación observada
${incident.summary}

Causa (${incident.cause.status === "confirmed" ? "confirmada" : "pendiente de diagnóstico"}): ${incident.cause.text}

## Impacto sobre los usuarios
${incident.impact}

## Evidencias disponibles
${incident.evidence.map((item) => `- ${item}`).join("\n")}

## Acciones intentadas
${attempted}

## Posibles soluciones
${incident.suggestions.map((item) => `- ${item}`).join("\n")}
${incident.openCodeContext?.length ? `
## Contexto específico para OpenCode o Codex
${incident.openCodeContext.map((item) => `- ${item}`).join("\n")}
` : ""}
## Restricciones para la corrección
- No ejecutar sincronizaciones manuales ni cambiar configuraciones de producción sin autorización explícita.
- No incluir secretos, credenciales, tokens ni datos personales en cambios o registros.
- Mantener Turso como autoridad productiva y preservar la experiencia pública de DocenteTuc 1.3.
- No generar gastos ni servicios pagos (presupuesto USD 0).
- Verificar el resultado con pruebas y evidencia antes de cerrar la incidencia.
`);
}

const SOURCE_CONNECTIVITY_TARGETS: Record<string, string> = {
  "SIME": "sime", "CeNET / INET": "cenet", "INFoD / AulaS-TIC": "news-infod", "Capacitación Docente": "fdci",
};
const SOURCE_LEASE_KEYS: Record<string, string> = {
  "SIME": "sime", "INFoD / AulaS-TIC": "infd", "CeNET / INET": "cenet", "Capacitación Docente": "fdci",
  "Padrones": "juntas", "Comunicados": "juntas", "Padrones y Comunicados": "juntas", "Llamados abiertos": "juntas",
};
function sourceFocusId(focus?: { incidentId?: string; target?: string }) {
  const raw = (focus?.incidentId || focus?.target || "").trim();
  return raw.startsWith("source:") ? raw.slice("source:".length).trim() : "";
}
function lifecycleDescription(lifecycle?: string) {
  if (lifecycle === "legacy") return "Registro histórico heredado sin proceso automático propio.";
  if (lifecycle === "static") return "Contenido informativo estático curado sin sincronización automática.";
  if (lifecycle === "manual") return "Proceso manual deshabilitado intencionalmente; no tiene cron activo.";
  return "Proceso activo con sincronización programada o ejecución acotada.";
}
function diagnosticOverall(checks: DiagnosticCheck[]): AdminDiagnostics["overall"] {
  return checks.some((check) => check.status === "failed") ? "failed" : checks.some((check) => check.status === "warning") ? "warning" : "ok";
}

async function sourceDiagnosticChecks(database: CommunityDatabase, publicDatabase: CommunityDatabase,
  sourcesResult: Awaited<ReturnType<typeof adminSources>>, row: Awaited<ReturnType<typeof adminSources>>["sources"][number],
  now: Date, fetcher: typeof fetch): Promise<DiagnosticCheck[]> {
  const checks: DiagnosticCheck[] = [];
  const push = (id: string, label: string, status: DiagnosticCheck["status"], detail: string) => checks.push({ id, label, status, detail });
  const healthStatus: DiagnosticCheck["status"] = row.health.state === "operational" ? "ok"
    : row.health.state === "degraded" ? "warning" : row.health.state === "disabled" ? "disabled" : "not_verified";
  push("source-state", `Estado de ${row.label || row.source}`, healthStatus,
    `${row.health.label}: ${row.health.reason} Último intento: ${displayDateTime(row.lastAttemptAt)}. Último éxito: ${displayDateTime(row.lastSuccessfulSyncAt)}.`);
  push("source-lifecycle", "Tipo de proceso", row.lifecycle === "active" ? "ok" : "disabled",
    `${lifecycleDescription(row.lifecycle)} Estado registrado en sync_state: ${row.status || "sin datos"}.`);
  if (row.operational) {
    const op = row.operational;
    const opStatus: DiagnosticCheck["status"] = op.condition === "not_applicable" ? "disabled"
      : op.condition === "ok" ? "ok" : op.condition === "unknown" ? "not_verified" : "warning";
    push("source-operational", "Detalle operativo de la automatización", opStatus, operationalEvidence(op).join(" · "));
  }
  push("source-pending", "Publicaciones pendientes", row.health.state === "degraded" ? "warning" : row.health.state === "disabled" ? "disabled" : row.health.state === "unknown" ? "not_verified" : "ok",
    row.pendingNote || "Sin información adicional de pendientes.");
  const catalogLast = await safeFirst<Row>(publicDatabase,
    `SELECT MAX(COALESCE(last_seen_at, updated_at)) AS lastActivity, MAX(updated_at) AS lastUpdated
     FROM publications WHERE removed_at IS NULL AND (source=? OR (source='Padrones y Comunicados' AND category=?))`, row.source, row.source);
  const lastActivity = iso(catalogLast?.lastActivity);
  push("source-catalog", "Catálogo público de esta fuente", row.itemCount == null ? "not_verified" : row.itemCount > 0 ? "ok" : "not_verified",
    row.itemCount == null ? "La proyección pública no informó el conteo de esta fuente."
      : `${row.itemCount} registros vigentes en el catálogo público${lastActivity ? `; última actividad registrada ${displayDateTime(lastActivity)}` : "; sin fecha de actividad disponible"}.`);

  const leaseKey = SOURCE_LEASE_KEYS[row.source];
  if (leaseKey) {
    const lease = await safeFirst<Row>(database, "SELECT source,expires_at AS expiresAt,opened_at AS openedAt FROM import_gate_lease WHERE id=1");
    if (!lease || String(lease.source || "").toLowerCase() !== leaseKey) {
      push("source-import-lease", "Bloqueo de importación", "ok", "Sin bloqueo de importación activo para esta fuente.");
    } else {
      const expired = Date.parse(String(lease.expiresAt)) <= now.getTime();
      push("source-import-lease", "Bloqueo de importación", expired ? "warning" : "ok",
        expired ? `Bloqueo vencido desde ${displayDateTime(lease.expiresAt)}; puede liberarse con la operación segura desde el Centro de incidencias.`
          : `Importación en curso con bloqueo vigente hasta ${displayDateTime(lease.expiresAt)}.`);
    }
  }

  if (["Padrones", "Comunicados", "Padrones y Comunicados", "Llamados abiertos"].includes(row.source)) {
    if (row.source === "Llamados abiertos") {
      push("juntas-coverage", "Cobertura de Juntas", "disabled",
        "No aplica un recorrido independiente: es un registro histórico. Los llamados vigentes se publican bajo Padrones y Comunicados y dependen de la cobertura actual de Juntas.");
    } else {
      const categories = row.source === "Padrones" ? ["Padrones"] : row.source === "Comunicados" ? ["Comunicados"] : ["Padrones", "Comunicados"];
      const full = (sourcesResult.juntas || []).filter((item) => categories.includes(item.category) && !item.rootId.startsWith("probe:"));
      if (!full.length) {
        push("juntas-coverage", "Cobertura de Juntas", "not_verified", "No hay checkpoints de Juntas disponibles para verificar la cobertura actual.");
      } else {
        const partial = full.filter((item) => item.status !== "OK");
        const docs = partial.filter((item) => item.docIndex > 0).length;
        const folders = partial.reduce((total, item) => total + item.queueLength, 0);
        const errors = [...new Set(full.map((item) => item.errorCode).filter((value): value is string => Boolean(value)))];
        push("juntas-coverage", `Cobertura de Juntas · ${categories.join(" y ")}`, partial.length ? "warning" : "ok",
          partial.length
            ? `${partial.length} de ${full.length} raíces tienen recorrido incompleto (${partial.map((item) => item.rootId).join(", ")}).${docs ? ` ${docs} documento${docs === 1 ? "" : "s"} en curso.` : ""}${folders ? ` ${folders} carpeta${folders === 1 ? "" : "s"} en cola.` : ""}${errors.length ? ` Errores registrados: ${errors.join(", ")}.` : " Sin errores registrados; continúa por ejecuciones acotadas."}`
            : `Las ${full.length} raíces completaron su recorrido verificado.`);
        push("juntas-errors", "Errores de checkpoints de Juntas", errors.length ? "warning" : "ok",
          errors.length ? `Códigos controlados registrados: ${errors.join(", ")}.` : "Sin códigos de error registrados en los checkpoints.");
        const activeLeases = await safeCount(database, "SELECT COUNT(*) AS count FROM juntas_import_checkpoint WHERE lease_owner IS NOT NULL");
        push("juntas-leases", "Bloqueos de checkpoints de Juntas", activeLeases > 0 ? "warning" : "ok",
          activeLeases > 0 ? `${activeLeases} checkpoint${activeLeases === 1 ? "" : "s"} con lease activo; verificar que correspondan a una ejecución en curso.` : "Sin leases activos en checkpoints de Juntas.");
      }
    }
  }

  if (row.source === "Capacitación Docente") {
    const fdci = sourcesResult.fdci;
    push("fdci-control", "Control del importador FDCI", fdci.controlStatus === "HALTED" ? "disabled" : fdci.controlStatus === "OK" || fdci.controlStatus === "ACTIVE" ? "ok" : "warning",
      fdci.controlStatus === "HALTED" ? "Control HALTED: importador manual deshabilitado intencionalmente; no hay cron activo." : `Control FDCI en estado ${fdci.controlStatus}${fdci.lastResult ? ` · último resultado ${fdci.lastResult}` : ""}.`);
    push("fdci-checkpoint", "Último ciclo FDCI", fdci.lastCycleStatus === "OK" ? "ok" : fdci.lastCycleStatus ? "warning" : "not_verified",
      `Revisión ${fdci.checkpointRevision}, ciclo ${fdci.checkpointCycle}, estado ${fdci.lastCycleStatus || "sin registro"}, último ciclo completado ${displayDateTime(fdci.lastCompletedAt)}.`);
    push("fdci-queue", "Cola pendiente FDCI", fdci.pendingQueue === 0 ? "ok" : fdci.pendingQueue == null ? "not_verified" : "warning",
      fdci.pendingQueue == null ? "No se pudo consultar la cola pendiente de FDCI." : `${fdci.pendingQueue} elemento${fdci.pendingQueue === 1 ? "" : "s"} en la cola FDCI.`);
  }

  const targetId = SOURCE_CONNECTIVITY_TARGETS[row.source];
  if (targetId) {
    try {
      const diagnostic = await runConnectivityDiagnostic(fetcher, now, [targetId]);
      const check = diagnostic.checks[0];
      if (!check) push("source-connectivity", "Conectividad desde el servidor", "not_verified", "No se obtuvo resultado de la sonda de red.");
      else if (check.reachable) push("source-connectivity", "Conectividad desde el servidor", "ok",
        `La sonda autorizada a ${check.host} respondió HTTP ${check.statusCode} en ${check.latencyMs} ms.`);
      else push("source-connectivity", "Conectividad desde el servidor", "not_verified",
        `La sonda desde el Worker no obtuvo respuesta (${check.errorType || "sin detalle"}). Esto no confirma una caída de la fuente: GitHub Actions puede usar otra red.`);
    } catch {
      push("source-connectivity", "Conectividad desde el servidor", "not_verified", "No se pudo ejecutar la sonda de red específica.");
    }
  } else {
    push("source-connectivity", "Conectividad desde el servidor", "not_verified",
      "No hay una sonda de red específica autorizada para esta fuente; el diagnóstico se basa en checkpoints, catálogo y estado de sincronización.");
  }
  return checks;
}

export async function runAdminDiagnostics(database: CommunityDatabase, publicDatabase: CommunityDatabase, settings: Settings, now = new Date(),
  focus?: { incidentId?: string; target?: string }, fetcher: typeof fetch = fetch): Promise<AdminDiagnostics> {
  const checkedAt = now.toISOString();
  const sourcesResult = await adminSources(database, publicDatabase, settings, now, fetcher).catch(() => null);
  const focusSource = sourceFocusId(focus);
  if (focusSource && sourcesResult) {
    const row = sourcesResult.sources.find((item) => item.source === focusSource);
    if (row) {
      const checks = await sourceDiagnosticChecks(database, publicDatabase, sourcesResult, row, now, fetcher);
      const overall = diagnosticOverall(checks);
      return {
        checkedAt, overall, scope: "source",
        source: { id: row.source, label: row.label || row.source, lifecycle: row.lifecycle,
          health: { state: row.health.state, label: row.health.label, reason: row.health.reason }, pendingNote: row.pendingNote, operational: row.operational },
        checks,
      };
    }
  }
  const checks: DiagnosticCheck[] = [];
  const push = (id: string, label: string, status: DiagnosticCheck["status"], detail: string) => checks.push({ id, label, status, detail });
  // Private database and required schema (read-only probe).
  const privateProbe = await safeFirst<{ ok: number }>(database, "SELECT 1 AS ok");
  const tables = await safeAll<{ name: string }>(database, "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('news_items','news_sources','news_events','news_sync_status','news_automation_control','admin_notices','community_reports','admin_operations')");
  const tableNames = new Set(tables.map((row) => String(row.name)));
  const requiredTables = ["news_items", "news_sources", "news_events", "news_sync_status", "news_automation_control", "admin_notices", "community_reports", "admin_operations"];
  const missingTables = requiredTables.filter((name) => !tableNames.has(name));
  push("private-db", "Base de datos privada", privateProbe && missingTables.length === 0 ? "ok" : "failed",
    privateProbe ? missingTables.length ? `Faltan tablas requeridas: ${missingTables.join(", ")}.` : "Conexión y tablas administrativas disponibles." : "No se pudo consultar la base privada.");

  const publicProbe = await safeFirst<{ count: unknown }>(publicDatabase, "SELECT COUNT(*) AS count FROM publications WHERE removed_at IS NULL");
  const publicCatalogCount = Number(publicProbe?.count ?? NaN);
  push("public-catalog", "Catálogo público", Number.isFinite(publicCatalogCount) ? "ok" : "failed",
    Number.isFinite(publicCatalogCount) ? `Base pública accesible con ${publicCatalogCount} publicaciones vigentes.` : "No se pudo consultar la base pública.");

  const newsSync = await safeFirst<Row>(database, "SELECT last_attempt_at AS lastAttemptAt,last_successful_at AS lastSuccessfulAt,status,pending_candidates AS pendingCandidates FROM news_sync_status WHERE id=1");
  const newsStatus = text(newsSync?.status, 30) || "unknown";
  const lastSuccess = iso(newsSync?.lastSuccessfulAt);
  const stale = !lastSuccess || now.getTime() - Date.parse(lastSuccess) > NEWS_SYNC_STALE_MS;
  push("news-sync", "Recolección de Noticias", newsStatus === "success" && !stale ? "ok" : newsStatus === "failed" ? "failed" : "warning",
    `Estado ${newsStatus}${lastSuccess ? ` · último éxito ${lastSuccess}` : " · sin éxito registrado"}.`);
  const automation = await readNewsAutomation(database);
  push("news-automation", "Publicación automática de Noticias", automation.available ? "ok" : "warning",
    automation.available ? `${automation.enabled ? "Activada" : "Desactivada"} · política ${automation.policyVersion}.` : "No se pudo leer el control de publicación automática.");

  const sourceRows = sourcesResult?.sources || [];
  const sourceCount = (state: string) => sourceRows.filter((row) => row.health.state === state).length;
  const operational = sourceCount("operational"), degraded = sourceCount("degraded"), disabled = sourceCount("disabled"), unknown = sourceCount("unknown");
  push("sources", "Fuentes oficiales", degraded > 0 ? "warning" : unknown > 0 ? "not_verified" : "ok",
    sourceRows.length ? `${operational} operativas, ${degraded} degradadas, ${disabled} deshabilitadas, ${unknown} no verificadas.` : "Sin datos de fuentes disponibles.");

  const privatePublished = await safeCount(database, "SELECT COUNT(*) AS count FROM news_items WHERE status='published'");
  const publicPublished = await safeCount(publicDatabase, "SELECT COUNT(*) AS count FROM news_items WHERE status='published'");
  push("news-parity", "Noticias privadas y catálogo público", privatePublished === publicPublished ? "ok" : "failed",
    privatePublished === publicPublished ? `${privatePublished} noticias publicadas coinciden en ambas bases.` : `Diferencia detectada: privada=${privatePublished}, pública=${publicPublished}.`);

  const notifications = await adminNotificationStatus(database, settings).catch(() => null);
  const failedDeliveries = Number(notifications?.deliveries?.failed || 0);
  const notificationStatus: DiagnosticCheck["status"] = !notifications ? "not_verified"
    : notifications.mode === "disabled" ? "disabled"
    : notifications.mode === "external" ? "not_verified"
    : failedDeliveries > 0 ? "warning" : "ok";
  push("notifications", "Notificaciones push", notificationStatus,
    notifications
      ? `${notifications.mode === "disabled" ? "Despacho deshabilitado intencionalmente" : notifications.mode === "external" ? "Ejecutor externo sin verificación" : notifications.mode === "worker" ? "Despacho por Worker" : `Modo ${notifications.mode}`} · ${failedDeliveries} entregas fallidas · ${Number(notifications.deliveries?.sent || 0)} aceptadas${failedDeliveries > 0 && notifications.mode === "disabled" ? " · las fallidas no se envían mientras el despacho esté deshabilitado" : ""}.`
      : "No se pudo consultar el estado de notificaciones.");

  const openReports = await safeCount(database, "SELECT COUNT(*) AS count FROM community_reports WHERE status='open'");
  const pendingCommunity = await safeCount(database, "SELECT COUNT(*) AS count FROM community_pre_moderation WHERE decision='pending_review'");
  push("community", "Moderación de Comunidad", openReports + pendingCommunity === 0 ? "ok" : "warning",
    `${openReports} reportes abiertos · ${pendingCommunity} contenidos en revisión preventiva.`);

  const lease = await safeFirst<Row>(database, "SELECT source,expires_at AS expiresAt,opened_at AS openedAt FROM import_gate_lease WHERE id=1");
  const leaseExpired = Boolean(lease && Date.parse(String(lease.expiresAt)) <= now.getTime());
  push("import-lease", "Bloqueo de importación de Noticias", lease && leaseExpired ? "warning" : "ok",
    !lease ? "Sin bloqueos registrados." : leaseExpired ? `Bloqueo vencido (${iso(lease.expiresAt)}) requiere liberación segura.` : `Importación activa hasta ${iso(lease.expiresAt)}.`);

  const aiConfigured = Boolean(settings.AI_PROVIDER && settings.AI_MODEL && settings.AI_API_KEY);
  push("ai", "Asistente de IA", aiConfigured ? "ok" : "not_verified", aiConfigured ? "Configuración de proveedor y modelo presente." : "Sin configurar en este entorno; no es una falla operativa confirmada.");
  const resources = await adminResourceUsage(settings, { now: now.getTime() }).catch(() => null);
  push("resources", "Consumo de Turso", resources?.available ? "ok" : "not_verified",
    resources?.available ? "Consumo verificado con la API de Turso." : resources?.message || "Consumo no verificado en este entorno.");

  return { checkedAt, overall: diagnosticOverall(checks), scope: "general", checks };
}

export async function adminIncidents(database: CommunityDatabase, publicDatabase: CommunityDatabase, settings: Settings, now = new Date(), fetcher: typeof fetch = fetch) {
  const operations = await listAdminOperations(database, 40);
  const sourcesResult = await adminSources(database, publicDatabase, settings, now, fetcher).catch(() => null);
  const sources = sourcesResult?.sources || [];
  const incidents: AdminIncident[] = sourceAttentionIncidents(sources, now).map((incident) => ({ ...incident, technicalReport: buildReport(incident, operations) }));
  const newsSync = await readNewsSyncStatus(database);
  const newsOperational = sourcesResult?.news?.operational || buildNewsOperationalStatus(newsSync, undefined, now);
  const newsStatus = text(newsSync?.status, 30).toLowerCase() || "unknown";
  const newsLastAttempt = newsOperational.lastAttemptAt;
  const newsLastSuccess = newsOperational.lastSuccessAt;
  const staleNews = !newsLastSuccess || now.getTime() - Date.parse(newsLastSuccess) > NEWS_SYNC_STALE_MS;
  const newsFailed = newsStatus === "failed" || newsOperational.condition === "internal_error";
  const newsPartial = newsStatus === "partial";
  const newsIssue = newsFailed || newsPartial || staleNews || Boolean(newsOperational.lastFailure);
  if (newsIssue) {
    const failed = newsFailed;
    const severity: IncidentSeverity = failed ? "high" : "medium";
    const failure = newsOperational.lastFailure;
    const external = newsOperational.condition === "external_error";
    const confirmed = failure ? failure.confirmed : staleNews && !failed && !newsPartial;
    const causeText = failure
      ? `${failure.confirmed ? "Causa técnica confirmada" : "Causa técnica no confirmada"}${failure.code ? ` (${failure.code})` : ""}: ${failure.message} Fuente: ${failure.source}.`
      : staleNews && !failed && !newsPartial ? "La última ejecución exitosa supera el umbral de 26 horas para un esquema de dos corridas diarias."
      : "La automatización informó un resultado no exitoso; la causa raíz no está confirmada.";
    const operationalLines = operationalEvidence(newsOperational);
    const base = {
      id: "news-sync",
      area: "Noticias",
      service: "Recolección automática de Noticias (GitHub Actions / puerta de importación)",
      title: failed ? "La última recolección automática de Noticias falló" : newsPartial ? "Recolección de Noticias completada parcialmente"
        : staleNews ? "Recolección de Noticias sin éxito reciente" : "Recolección de Noticias con intento posterior sin resultado exitoso",
      summary: `Estado informado: ${newsStatus}. Último intento real: ${displayDateTime(newsLastAttempt)}. Último éxito: ${displayDateTime(newsLastSuccess)}.`,
      occurredAt: newsLastAttempt || newsLastSuccess,
      severity,
      impact: "Las noticias nuevas de las fuentes pueden no incorporarse a tiempo a la bandeja editorial; Inicio no se actualiza hasta que haya noticias publicadas.",
      cause: { status: confirmed ? "confirmed" as const : "pending" as const, text: causeText },
      classification: (external ? "external" : "requires_programming") as IncidentClassification,
      suggestions: ["Ejecutar diagnóstico y revisar el estado de las fuentes.", "Generar un informe técnico para revisar el workflow o el ledger de ejecución.", "No se dispara una sincronización manual desde Administración."],
      evidence: [`Estado: ${newsStatus}`, `Último intento (estado de Noticias): ${iso(newsSync?.lastAttemptAt) || "sin registro"}`, `Último éxito (estado de Noticias): ${iso(newsSync?.lastSuccessfulAt) || "sin registro"}`, `Pendientes en la última corrida: ${Number(newsSync?.pendingCandidates || 0)}`, ...operationalLines],
      actions: [
        { id: "diagnose", label: "Ejecutar diagnóstico", kind: "operation" as const, operationAction: "run_diagnostics" as const, enabled: true },
        { id: "news", label: "Abrir Noticias", kind: "navigate" as const, navigateTo: "news", enabled: true },
      ],
      openCodeContext: [
        `Proceso: recolección de Noticias · workflow .github/workflows/news-discovery.yml`,
        `Estado news_sync_status: ${newsStatus}; último intento ${newsLastAttempt || "sin registro"}; último éxito ${newsLastSuccess || "sin registro"}; pendientes ${Number(newsSync?.pendingCandidates || 0)}.`,
        ...operationalLines.map((line) => `Operación real: ${line}`),
        `Referencias sugeridas: .github/workflows/news-discovery.yml, lib/news-discovery.ts, workers/news-only-gateway.mjs, lib/admin-operations.ts`,
        "Restricción: no ejecutar sincronizaciones manuales ni modificar datos de producción sin autorización explícita.",
      ],
      operational: newsOperational,
      technicalReport: "",
    };
    incidents.push({ ...base, technicalReport: buildReport(base, operations) });
  }

  // Pending news publication.
  const newsCountsRows = await safeAll<Row>(database, "SELECT status,COUNT(*) AS count,MAX(updated_at) AS maxUpdated FROM news_items GROUP BY status");
  const newsCounts: Record<string, number> = Object.fromEntries(newsCountsRows.map((row) => [text(row.status, 30) || "unknown", Number(row.count) || 0]));
  const candidateCount = newsCounts.candidate || 0;
  const approvedCount = newsCounts.approved || 0;
  const pendingNews = candidateCount + approvedCount;
  const automation = await readNewsAutomation(database);
  if (pendingNews > 0) {
    const occurredRow = await safeFirst<Row>(database, "SELECT MAX(updated_at) AS maxUpdated FROM news_items WHERE status IN ('candidate','approved')");
    const base = {
      id: "news-pending-publication",
      area: "Noticias",
      service: "Publicación editorial de Noticias",
      title: `${pendingNews} noticia${pendingNews === 1 ? "" : "s"} pendiente${pendingNews === 1 ? "" : "s"} de publicación`,
      summary: `Hay ${candidateCount} candidata${candidateCount === 1 ? "" : "s"} y ${approvedCount} aprobada${approvedCount === 1 ? "" : "s"} sin publicar.`,
      occurredAt: iso(occurredRow?.maxUpdated),
      severity: "medium" as IncidentSeverity,
      impact: "Estas noticias no aparecen en Inicio ni en la sección pública de Noticias hasta ser publicadas.",
      cause: { status: "confirmed" as const, text: !automation.enabled
        ? "La publicación automática está desactivada en la configuración vigente; las noticias nuevas se guardan como candidatas."
        : candidateCount > 0 ? "Hay noticias candidatas pendientes de revisión editorial." : "Hay noticias aprobadas a la espera de publicación." },
      classification: "resolvable_admin" as IncidentClassification,
      suggestions: candidateCount > 0
        ? ["Usar «Publicar candidatas aptas» para publicar hasta 5 candidatas que cumplan la política vigente.", "Revisar manualmente las candidatas restantes desde Noticias."]
        : ["Publicar las noticias aprobadas desde la ficha editorial en Noticias."],
      evidence: [`Candidatas: ${candidateCount}`, `Aprobadas sin publicar: ${approvedCount}`, `Publicación automática: ${automation.enabled ? "activada" : "desactivada"}`, `Política: ${automation.policyVersion}`],
      actions: [
        ...(candidateCount > 0 ? [{ id: "publish-eligible", label: "Publicar candidatas aptas (máx. 5)", kind: "operation" as const, operationAction: "publish_eligible_candidates" as const, enabled: true, requiresConfirm: true, confirmText: "Se publicarán hasta 5 candidatas que cumplan la política vigente y quedarán visibles en Inicio. ¿Continuar?" }] : []),
        { id: "diagnose", label: "Ejecutar diagnóstico", kind: "operation" as const, operationAction: "run_diagnostics" as const, enabled: true },
        { id: "news", label: "Revisar en Noticias", kind: "navigate" as const, navigateTo: "news", enabled: true },
      ],
      technicalReport: "",
    };
    incidents.push({ ...base, technicalReport: buildReport(base, operations) });
  }

  // Expired import-gate lease (safe recovery from interrupted import).
  const lease = await safeFirst<Row>(database, "SELECT source,expires_at AS expiresAt,opened_at AS openedAt FROM import_gate_lease WHERE id=1");
  if (lease && Date.parse(String(lease.expiresAt)) <= now.getTime()) {
    const base = {
      id: "import-lease-expired",
      area: "Fuentes y automatizaciones",
      service: "Puerta de importación de Noticias",
      title: "Bloqueo de importación de Noticias vencido",
      summary: `Existe un bloqueo de importación vencido el ${displayDateTime(lease.expiresAt)} perteneciente a una importación interrumpida.`,
      occurredAt: iso(lease.openedAt) || iso(lease.expiresAt),
      severity: "medium" as IncidentSeverity,
      impact: "El bloqueo ya venció y no autoriza escrituras, pero puede confundir diagnósticos o demorar la próxima importación. No afecta a Inicio ni a los datos ya publicados.",
      cause: { status: "confirmed" as const, text: "El registro de bloqueo tiene expires_at anterior al momento actual; la importación que lo abrió no lo cerró." },
      classification: "resolvable_admin" as IncidentClassification,
      suggestions: ["Liberar el bloqueo vencido; la operación solo elimina el registro si sigue vencido.", "Verificar después el estado de la recolección de Noticias."],
      evidence: [`Origen del bloqueo: ${text(lease.source, 40) || "no informado"}`, `Abierto: ${iso(lease.openedAt) || "sin registro"}`, `Venció: ${iso(lease.expiresAt) || "sin registro"}`],
      actions: [
        { id: "recover-lease", label: "Liberar bloqueo vencido", kind: "operation" as const, operationAction: "recover_expired_lease" as const, enabled: true, requiresConfirm: true, confirmText: "Se eliminará únicamente el bloqueo de importación vencido. No se ejecuta ninguna importación. ¿Continuar?" },
        { id: "diagnose", label: "Ejecutar diagnóstico", kind: "operation" as const, operationAction: "run_diagnostics" as const, enabled: true },
      ],
      technicalReport: "",
    };
    incidents.push({ ...base, technicalReport: buildReport(base, operations) });
  }

  // Failed push deliveries (no automatic retry: avoid duplicate notifications).
  const notifications = await adminNotificationStatus(database, settings).catch(() => null);
  const failedDeliveries = Number(notifications?.deliveries?.failed || 0);
  if (failedDeliveries > 0) {
    const failedRow = await safeFirst<Row>(database, "SELECT MAX(attempted_at) AS lastAt FROM push_deliveries WHERE status='failed'");
    const recoverablePush = await safeCount(database, `SELECT COUNT(*) AS count FROM push_deliveries d
      WHERE d.status='failed' AND d.attempts>=1 AND d.attempts<3 AND d.accepted_at IS NULL AND d.sent_at IS NULL
        AND d.next_attempt_at IS NULL AND d.failure_reason IN ('PUSH_503','PUSH_429')
        AND NOT EXISTS (SELECT 1 FROM push_deliveries duplicate WHERE duplicate.endpoint=d.endpoint
          AND duplicate.event_key=d.event_key AND duplicate.id<>d.id AND duplicate.status IN ('sent','pending'))`);
    const pushDisabled = notifications?.mode === "disabled";
    const base = {
      id: "push-deliveries-failed",
      area: "Notificaciones",
      service: "Notificaciones push",
      title: `${failedDeliveries} entrega${failedDeliveries === 1 ? "" : "s"} de notificación push con error`,
      summary: `Hay ${failedDeliveries} entregas registradas con estado fallido.`,
      occurredAt: iso(failedRow?.lastAt),
      severity: "low" as IncidentSeverity,
      impact: "Algunas personas suscriptas podrían no haber recibido avisos push. Inicio, Noticias y el catálogo no se ven afectados.",
      cause: pushDisabled ? { status: "confirmed" as const, text: "El despacho de notificaciones push está deshabilitado en la configuración vigente." }
        : { status: "pending" as const, text: "Existen entregas fallidas; la causa raíz requiere revisar el diagnóstico y los códigos de error." },
      classification: pushDisabled ? "requires_configuration" as IncidentClassification : "external" as IncidentClassification,
      suggestions: ["Revisar el modo de despacho y los códigos de error en Diagnóstico avanzado.", "No reintentar en masa desde Administración para evitar notificaciones duplicadas."],
      evidence: [`Entregas fallidas: ${failedDeliveries}`, `Entregas que cumplen criterios de reintento seguro: ${recoverablePush}`, `Modo de despacho: ${notifications?.mode || "desconocido"}`, `Último intento fallido: ${iso(failedRow?.lastAt) || "sin registro"}`, notifications?.recentErrorCodes?.length ? `Códigos recientes: ${notifications.recentErrorCodes.join(", ")}` : "Sin códigos recientes"],
      actions: [
        ...(recoverablePush > 0 ? [{ id: "recover-push", label: `Reintentar entregas seguras (${recoverablePush})`, kind: "operation" as const, operationAction: "recover_failed_push" as const, enabled: true, requiresConfirm: true, confirmText: "Se reprogramarán solo entregas fallidas que pueden reintentarse sin duplicar notificaciones. ¿Continuar?" }] : []),
        { id: "diagnose", label: "Ejecutar diagnóstico", kind: "operation" as const, operationAction: "run_diagnostics" as const, enabled: true },
        { id: "notifications", label: "Ver Notificaciones", kind: "navigate" as const, navigateTo: "notifications", enabled: true },
      ],
      technicalReport: "",
    };
    incidents.push({ ...base, technicalReport: buildReport(base, operations) });
  }

  // Private/public published news parity.
  const privatePublished = await safeCount(database, "SELECT COUNT(*) AS count FROM news_items WHERE status='published'");
  const publicPublished = await safeCount(publicDatabase, "SELECT COUNT(*) AS count FROM news_items WHERE status='published'");
  if (privatePublished !== publicPublished) {
    const base = {
      id: "news-public-projection-mismatch",
      area: "Noticias",
      service: "Proyección pública de Noticias / Inicio",
      title: "Noticias publicadas no coinciden entre la base privada y el catálogo público",
      summary: `La base privada informa ${privatePublished} noticias publicadas y el catálogo público ${publicPublished}.`,
      occurredAt: now.toISOString(),
      severity: "high" as IncidentSeverity,
      impact: "Noticias publicadas podrían no aparecer en Inicio ni en la sección pública de Noticias.",
      cause: { status: "pending" as const, text: "La diferencia se confirmó por conteo, pero la causa de la falta de sincronización no está confirmada." },
      classification: "requires_programming" as IncidentClassification,
      suggestions: ["Ejecutar diagnóstico y revisar la proyección pública de Noticias.", "Generar informe técnico para revisar la sincronización entre bases.", "No modificar manualmente la base pública."],
      evidence: [`Noticias publicadas en base privada: ${privatePublished}`, `Noticias publicadas en catálogo público: ${publicPublished}`],
      actions: [
        { id: "diagnose", label: "Ejecutar diagnóstico", kind: "operation" as const, operationAction: "run_diagnostics" as const, enabled: true },
        { id: "news", label: "Abrir Noticias", kind: "navigate" as const, navigateTo: "news", enabled: true },
      ],
      openCodeContext: [
        `Diferencia confirmada por conteo: privada=${privatePublished}; pública=${publicPublished}.`,
        "Verificar la proyección pública de Noticias (news_items/news_sources) y la sincronización Turso público/privado; la autoridad es Turso.",
        "Referencias sugeridas: scripts/d1-export-migration.mjs, workers/turso-public-catalog-outbox.mjs, workers/news-only-gateway.mjs, lib/news-admin.ts",
        "Restricción: no editar manualmente la base pública ni trasladar filas privadas sin procedimiento autorizado.",
      ],
      technicalReport: "",
    };
    incidents.push({ ...base, technicalReport: buildReport(base, operations) });
  }

  // Community moderation backlog.
  const openReports = await safeCount(database, "SELECT COUNT(*) AS count FROM community_reports WHERE status='open'");
  const pendingCommunity = await safeCount(database, "SELECT COUNT(*) AS count FROM community_pre_moderation WHERE decision='pending_review'");
  if (openReports + pendingCommunity > 0) {
    const occurredRow = await safeFirst<Row>(database, "SELECT MAX(created_at) AS maxCreated FROM community_reports WHERE status='open'");
    const base = {
      id: "community-moderation-backlog",
      area: "Comunidad",
      service: "Moderación de Comunidad",
      title: "Hay moderación de Comunidad pendiente",
      summary: `${openReports} reporte${openReports === 1 ? "" : "s"} abierto${openReports === 1 ? "" : "s"} y ${pendingCommunity} contenido${pendingCommunity === 1 ? "" : "s"} en revisión preventiva.`,
      occurredAt: iso(occurredRow?.maxCreated),
      severity: "low" as IncidentSeverity,
      impact: "Contenido reportado o pendiente de revisión preventiva puede permanecer oculto o sin resolver para la comunidad.",
      cause: { status: "confirmed" as const, text: "Existen elementos en las colas de moderación de Comunidad." },
      classification: "resolvable_admin" as IncidentClassification,
      suggestions: ["Revisar los reportes y la cola de moderación en la sección Comunidad."],
      evidence: [`Reportes abiertos: ${openReports}`, `Revisión preventiva pendiente: ${pendingCommunity}`],
      actions: [
        { id: "community", label: "Abrir Comunidad", kind: "navigate" as const, navigateTo: "community", enabled: true },
        { id: "diagnose", label: "Ejecutar diagnóstico", kind: "operation" as const, operationAction: "run_diagnostics" as const, enabled: true },
      ],
      technicalReport: "",
    };
    incidents.push({ ...base, technicalReport: buildReport(base, operations) });
  }

  // Conectividad externa confirmada por el último diagnóstico desde Administración.
  const latestConnectivityOp = operations.find((op) => op.kind === "diagnose_connectivity");
  if (latestConnectivityOp && Array.isArray(latestConnectivityOp.result.checks)) {
    for (const rawCheck of latestConnectivityOp.result.checks) {
      if (!rawCheck || typeof rawCheck !== "object") continue;
      const check = rawCheck as Record<string, unknown>;
      if (check.reachable !== false) continue;
      const code = /^[A-Z0-9_]{2,40}$/.test(String(check.errorType || "")) ? String(check.errorType) : "NETWORK_ERROR";
      const base = {
        id: `connectivity:${String(check.id || "fuente")}`,
        area: "Automatizaciones",
        service: `Conectividad externa · ${String(check.label || check.host || "fuente")}`,
        title: `Sin respuesta correcta de ${String(check.label || check.host || "fuente")}`,
        summary: `La comprobación de conectividad desde el servidor no obtuvo una respuesta exitosa (${code}${check.statusCode ? ` · HTTP ${check.statusCode}` : ""}).`,
        occurredAt: latestConnectivityOp.completedAt || latestConnectivityOp.createdAt,
        severity: "medium" as IncidentSeverity,
        impact: "La sincronización de esta fuente puede fallar o quedar desactualizada para los usuarios.",
        cause: { status: "pending" as const, text: `Se confirmó una respuesta no exitosa al comprobar ${String(check.host || "la fuente")}; la causa raíz es externa o de red y no está confirmada.` },
        classification: "external" as IncidentClassification,
        suggestions: ["Revisar la conectividad externa y reintentar el diagnóstico más tarde.", "Generar un informe técnico si el problema persiste."],
        evidence: [`Fuente: ${String(check.label || "sin nombre")}`, `Host: ${String(check.host || "no informado")}`, `Código de error controlado: ${code}`, `Latencia de la comprobación: ${Number(check.latencyMs || 0)} ms`],
        actions: [
          { id: "automations", label: "Abrir Automatizaciones", kind: "navigate" as const, navigateTo: "automations", enabled: true },
          { id: "diagnose", label: "Ejecutar diagnóstico", kind: "operation" as const, operationAction: "run_diagnostics" as const, enabled: true },
        ],
        technicalReport: "",
      };
      incidents.push({ ...base, technicalReport: buildReport(base, operations) });
    }
  }

  // Fallos de ejecuciones manuales de automatizaciones registrados desde Administración.
  const seenAutomationFailures = new Set<string>();
  for (const operation of operations) {
    if (!["trigger_automation_sync", "retry_automation"].includes(operation.kind) || !operation.target.startsWith("automation:")) continue;
    const automationId = operation.target.slice("automation:".length);
    if (seenAutomationFailures.has(automationId)) continue;
    seenAutomationFailures.add(automationId);
    if (operation.status === "running") continue;
    const phase = String(operation.result.phase || "");
    const conclusion = String(operation.result.conclusion || "");
    const failed = operation.status === "failed" || phase === "failed" || ["failure", "cancelled", "timed_out", "startup_failure"].includes(conclusion);
    if (!failed) continue;
    const errorCode = /^[A-Z0-9_]{2,60}$/.test(String(operation.result.errorCode || "")) ? String(operation.result.errorCode) : null;
    const needsConfiguration = Boolean(errorCode && /CREDENTIAL|CONFIG|HTTP_401|HTTP_403|HTTP_404/.test(errorCode));
    const name = automationName(automationId);
    const base = {
      id: `automation-run:${automationId}`,
      area: "Automatizaciones",
      service: name,
      title: `La última ejecución manual de ${name} falló`,
      summary: operation.summary,
      occurredAt: operation.completedAt || operation.createdAt,
      severity: "medium" as IncidentSeverity,
      impact: "La automatización puede no haber actualizado sus datos en esa corrida; las ejecuciones programadas existentes no se modificaron.",
      cause: { status: errorCode ? "confirmed" as const : "pending" as const, text: errorCode ? `La operación registró el código controlado ${errorCode}.` : `La ejecución terminó con estado fallido (${conclusion || operation.status}); la causa raíz no está confirmada.` },
      classification: needsConfiguration ? "requires_configuration" as IncidentClassification : "requires_programming" as IncidentClassification,
      suggestions: ["Revisar el resultado en Automatizaciones y reintentar de forma segura si corresponde.", "Generar un informe técnico para revisar la credencial o el workflow."],
      evidence: [`Operación: ${operation.kind}`, `Estado: ${operation.status}`, `Fase: ${phase || "no informada"}`, errorCode ? `Código: ${errorCode}` : "Sin código de error controlado"],
      actions: [
        { id: "automations", label: "Abrir Automatizaciones", kind: "navigate" as const, navigateTo: "automations", enabled: true },
        { id: "diagnose", label: "Ejecutar diagnóstico", kind: "operation" as const, operationAction: "run_diagnostics" as const, enabled: true },
      ],
      openCodeContext: [
        `Operación auditada: ${operation.kind} sobre ${operation.target}; estado ${operation.status}; fase ${phase || "no informada"}; código ${errorCode || "no informado"}.`,
        `Automatización: ${name}; referencias sugeridas: lib/automation-control.ts, .github/workflows/, lib/admin-operations.ts`,
        "Restricción: conservar protecciones de workflows y entornos; no ejecutar sincronizaciones manuales ni modificar secretos sin autorización.",
      ],
      technicalReport: "",
    };
    incidents.push({ ...base, technicalReport: buildReport(base, operations) });
  }

  incidents.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (Date.parse(b.occurredAt || "") || 0) - (Date.parse(a.occurredAt || "") || 0) || a.id.localeCompare(b.id));
  const resolvedIncidents = operations.filter((op) => op.resolved).slice(0, 12);
  const lastDiagnosticOp = operations.find((op) => op.kind === "run_diagnostics") || null;
  const counts = {
    active: incidents.length,
    high: incidents.filter((item) => item.severity === "high").length,
    resolvableAdmin: incidents.filter((item) => item.classification === "resolvable_admin").length,
    requiresTechnical: incidents.filter((item) => ["requires_programming", "requires_configuration", "external"].includes(item.classification)).length,
    resolvedRecent: resolvedIncidents.length,
  };
  return {
    generatedAt: now.toISOString(),
    systemVersion: ADMIN_SYSTEM_VERSION,
    counts,
    incidents,
    operations,
    resolvedIncidents,
    lastDiagnostic: lastDiagnosticOp ? { operation: lastDiagnosticOp, diagnostics: lastDiagnosticOp.result as Record<string, unknown> } : null,
    configuration: {
      newsAutoPublish: { enabled: automation.enabled, policyVersion: automation.policyVersion, updatedAt: automation.updatedAt, available: automation.available },
      pushMode: notifications?.mode || "disabled",
    },
    incidentHistory: operations.filter((op) => op.result.incidentId).slice(0, 20),
  };
}

function validateInput(input: Record<string, unknown>) {
  const action = input.action;
  if (typeof action !== "string" || !ADMIN_OPERATION_KINDS.includes(action as AdminOperationKind))
    throw new CommunityError("INVALID_OPERATION", 400);
  const idempotencyKey = typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
  if (!/^[A-Za-z0-9:_-]{8,80}$/.test(idempotencyKey)) throw new CommunityError("INVALID_OPERATION", 400);
  const incidentId = typeof input.incidentId === "string" ? input.incidentId.trim().slice(0, 160) : "";
  if (incidentId && (incidentId.length > 160 || !/^[\p{L}\p{N}\s:_.\/-]{1,160}$/u.test(incidentId))) throw new CommunityError("INVALID_OPERATION", 400);
  const automationId = typeof input.automationId === "string" ? input.automationId.trim() : "";
  if ((action === "trigger_automation_sync" || action === "retry_automation") && !isAutomationId(automationId))
    throw new CommunityError("INVALID_OPERATION", 400);
  let target = (typeof input.target === "string" ? input.target.trim().slice(0, 120) : "") || incidentId || "sistema";
  if (action === "trigger_automation_sync" || action === "retry_automation") target = `automation:${automationId}`;
  else if (action === "recover_failed_push" && target === "sistema") target = "notifications:push-recovery";
  else if (action === "diagnose_connectivity") target = "connectivity";
  if (action === "set_news_automation" && typeof input.enabled !== "boolean") throw new CommunityError("INVALID_OPERATION", 400);
  return { kind: action as AdminOperationKind, idempotencyKey, incidentId, target, enabled: input.enabled === true, automationId };
}

export async function runAdminOperation(database: CommunityDatabase, publicDatabase: CommunityDatabase, settings: Settings, actorId: string, input: Record<string, unknown>, now = new Date()) {
  await requireCommunityAdmin(database, actorId);
  const value = validateInput(input);
  const existing = await safeFirst<Row>(database, `SELECT o.id,o.kind,o.target,o.summary,o.status,o.resolved,o.result_json AS resultJson,
    o.created_at AS createdAt,o.completed_at AS completedAt,COALESCE(u.name,'Administrador') AS actorName
    FROM admin_operations o LEFT JOIN "user" u ON u.id=o.actor_user_id WHERE o.idempotency_key=?`, value.idempotencyKey);
  if (existing) {
    const operation = operationFromRow(existing);
    if (operation.status === "running") {
      const started = Date.parse(operation.createdAt);
      if (Number.isFinite(started) && now.getTime() - started < 120_000) throw new CommunityError("OPERATION_IN_PROGRESS", 409);
      await database.prepare("UPDATE admin_operations SET status='failed',summary=?,completed_at=? WHERE id=? AND status='running'")
        .bind("Operación interrumpida antes de finalizar; se requiere revisar el estado.", now.toISOString(), operation.id).run();
      const interrupted = await safeFirst<Row>(database, `SELECT o.id,o.kind,o.target,o.summary,o.status,o.resolved,o.result_json AS resultJson,
        o.created_at AS createdAt,o.completed_at AS completedAt,COALESCE(u.name,'Administrador') AS actorName
        FROM admin_operations o LEFT JOIN "user" u ON u.id=o.actor_user_id WHERE o.idempotency_key=?`, value.idempotencyKey);
      return { operation: operationFromRow(interrupted || existing), duplicate: true };
    }
    return { operation, duplicate: true };
  }
  const automationKinds = ["trigger_automation_sync", "retry_automation"];
  if (automationKinds.includes(value.kind)) {
    const active = await safeFirst<Row>(database, "SELECT id FROM admin_operations WHERE target=? AND status='running' AND kind IN ('trigger_automation_sync','retry_automation') LIMIT 1", value.target);
    if (active) throw new CommunityError("OPERATION_IN_PROGRESS", 409);
  }
  const id = crypto.randomUUID();
  const createdAt = now.toISOString();
  const insert = await database.prepare(`INSERT OR IGNORE INTO admin_operations
    (id,kind,target,summary,status,resolved,idempotency_key,result_json,actor_user_id,created_at)
    VALUES (?,?,?,?, 'running', 0, ?, '{}', ?, ?)`)
    .bind(id, value.kind, value.target, "Operación en curso", value.idempotencyKey, actorId, createdAt).run();
  if (!Number(insert?.meta?.changes || 0)) {
    const raced = await safeFirst<Row>(database, `SELECT o.id,o.kind,o.target,o.summary,o.status,o.resolved,o.result_json AS resultJson,
      o.created_at AS createdAt,o.completed_at AS completedAt,COALESCE(u.name,'Administrador') AS actorName
      FROM admin_operations o LEFT JOIN "user" u ON u.id=o.actor_user_id WHERE o.idempotency_key=?`, value.idempotencyKey);
    if (raced) {
      const operation = operationFromRow(raced);
      if (operation.status === "running") throw new CommunityError("OPERATION_IN_PROGRESS", 409);
      return { operation, duplicate: true };
    }
    if (automationKinds.includes(value.kind)) {
      const busy = await safeFirst<Row>(database, "SELECT id FROM admin_operations WHERE target=? AND status='running' AND kind IN ('trigger_automation_sync','retry_automation') LIMIT 1", value.target);
      if (busy) throw new CommunityError("OPERATION_IN_PROGRESS", 409);
    }
    throw new CommunityError("OPERATION_CONFLICT", 409);
  }

  let status: AdminOperationStatus = "success";
  let resolved = false;
  let summary = "Operación completada.";
  let result: Record<string, unknown> = {};
  try {
    if (isAutomationOperationKind(value.kind)) {
      const outcome = await executeAutomationOperation(value.kind, database, publicDatabase, settings, { ...value, automationId: value.automationId }, now);
      status = outcome.status; resolved = outcome.resolved; summary = outcome.summary; result = outcome.result;
    } else if (value.kind === "run_diagnostics") {
      const diagnostics = await runAdminDiagnostics(database, publicDatabase, settings, now, { incidentId: value.incidentId, target: value.target });
      const warnings = diagnostics.checks.filter((check) => check.status === "warning" || check.status === "failed").length;
      status = diagnostics.overall === "failed" ? "warning" : diagnostics.overall === "warning" ? "warning" : "success";
      summary = diagnostics.scope === "source" && diagnostics.source
        ? `Diagnóstico específico de ${diagnostics.source.label}: ${diagnostics.source.health?.label || "revisado"} · ${warnings} ${warnings === 1 ? "observación" : "observaciones"} con atención.`
        : `Diagnóstico general completado: ${diagnostics.checks.length} verificaciones, ${warnings} con atención.`;
      result = { incidentId: value.incidentId || undefined, ...diagnostics };
    } else if (value.kind === "recover_expired_lease") {
      const lease = await safeFirst<Row>(database, "SELECT source,expires_at AS expiresAt,opened_at AS openedAt FROM import_gate_lease WHERE id=1");
      if (!lease) {
        status = "no_change"; resolved = true;
        summary = "No hay bloqueos de importación pendientes.";
        result = { incidentId: value.incidentId || "import-lease-expired", recovered: false, resolved: true, hadLease: false };
      } else if (Date.parse(String(lease.expiresAt)) > now.getTime()) {
        status = "no_change"; resolved = false;
        summary = `El bloqueo de importación sigue vigente hasta ${iso(lease.expiresAt)}. No se libera para evitar importaciones duplicadas.`;
        result = { incidentId: value.incidentId || "import-lease-expired", recovered: false, resolved: false, activeLease: true, expiresAt: iso(lease.expiresAt), source: text(lease.source, 40) };
      } else {
        const deleted = await database.prepare(`DELETE FROM import_gate_lease WHERE id=1 AND expires_at=? AND julianday(expires_at)<=julianday(?)`)
          .bind(String(lease.expiresAt), now.toISOString()).run();
        const changed = Number(deleted?.meta?.changes || 0);
        status = changed === 1 ? "success" : "no_change";
        resolved = changed === 1;
        summary = changed === 1 ? "Bloqueo de importación vencido liberado correctamente." : "El bloqueo cambió durante la operación; no se modificó.";
        result = { incidentId: value.incidentId || "import-lease-expired", recovered: changed === 1, resolved, source: text(lease.source, 40), openedAt: iso(lease.openedAt), expiresAt: iso(lease.expiresAt) };
      }
    } else if (value.kind === "publish_eligible_candidates") {
      const beforeRows = await safeAll<{ id: string }>(database, "SELECT id FROM news_items WHERE status='candidate' ORDER BY created_at LIMIT 50");
      const before = beforeRows.length;
      const publication = await publishEligibleCandidates(database, actorId);
      const afterCandidates = await safeCount(database, "SELECT COUNT(*) AS count FROM news_items WHERE status='candidate'");
      const publishedIds = publication.publishedIds?.length
        ? publication.publishedIds
        : beforeRows.map((row) => row.id);
      const publishedByIds = publishedIds.length && before > 0 ? await safeCount(database, `SELECT COUNT(*) AS count FROM news_items WHERE status='published' AND id IN (${publishedIds.map(() => "?").join(",")})`, ...publishedIds) : 0;
      const published = Math.max(Number(publication.published || 0), Math.max(0, before - afterCandidates), publishedByIds);
      resolved = published > 0 && afterCandidates === 0;
      status = published > 0 ? "success" : "no_change";
      summary = published > 0
        ? `Se publicaron ${published} noticia${published === 1 ? "" : "s"}; quedan ${afterCandidates} candidata${afterCandidates === 1 ? "" : "s"}.`
        : "No se publicaron noticias: no hay candidatas que cumplan la política vigente.";
      result = { incidentId: value.incidentId || "news-pending-publication", ...publication, published, beforeCandidates: before, remainingCandidates: afterCandidates, resolved };
    } else if (value.kind === "set_news_automation") {
      const current = await readNewsAutomation(database);
      if (!current.available) throw new CommunityError("NEWS_AUTOMATION_UNAVAILABLE", 503);
      if (current.enabled === value.enabled) {
        status = "no_change";
        summary = `La publicación automática ya estaba ${value.enabled ? "activada" : "desactivada"}.`;
        result = { enabled: current.enabled, changed: false, policyVersion: current.policyVersion };
      } else {
        const updated = await writeNewsAutomation(database, value.enabled, actorId, now);
        summary = `Publicación automática ${value.enabled ? "activada" : "desactivada"}.`;
        result = { enabled: updated.enabled, previous: current.enabled, changed: true, policyVersion: updated.policyVersion, updatedAt: updated.updatedAt };
      }
    }
    const completedAt = now.toISOString();
    const serialized = JSON.stringify(result);
    if (serialized.length > 16000) { result = { truncated: true, summary }; }
    if (status === "running") {
      await database.prepare("UPDATE admin_operations SET summary=?,status='running',resolved=0,result_json=?,completed_at=NULL WHERE id=?")
        .bind(summary, JSON.stringify(result), id).run();
    } else {
      await database.prepare(`UPDATE admin_operations SET summary=?,status=?,resolved=?,result_json=?,completed_at=? WHERE id=?`)
        .bind(summary, status, resolved ? 1 : 0, JSON.stringify(result), completedAt, id).run();
    }
    const saved = await safeFirst<Row>(database, `SELECT o.id,o.kind,o.target,o.summary,o.status,o.resolved,o.result_json AS resultJson,
      o.created_at AS createdAt,o.completed_at AS completedAt,COALESCE(u.name,'Administrador') AS actorName
      FROM admin_operations o LEFT JOIN "user" u ON u.id=o.actor_user_id WHERE o.id=?`, id);
    return { operation: operationFromRow(saved || { id, kind: value.kind, target: value.target, summary, status, resolved, resultJson: JSON.stringify(result), createdAt, completedAt: status === "running" ? null : completedAt, actorName: "Administrador" }), duplicate: false };
  } catch (error) {
    const failedSummary = error instanceof CommunityError ? `La operación no pudo completarse (${error.code}).` : "La operación no pudo completarse por un error interno.";
    try {
      await database.prepare("UPDATE admin_operations SET summary=?,status='failed',resolved=0,result_json=?,completed_at=? WHERE id=?")
        .bind(failedSummary, JSON.stringify({ incidentId: value.incidentId || undefined, error: true }), now.toISOString(), id).run();
    } catch { /* conserva el error original */ }
    if (error instanceof CommunityError) throw error;
    throw new Error("OPERATION_FAILED");
  }
}

export function isAdminOperationKind(value: unknown): value is AdminOperationKind {
  return typeof value === "string" && ADMIN_OPERATION_KINDS.includes(value as AdminOperationKind);
}

export function isValidOperationId(value: unknown) { return typeof value === "string" && UUID.test(value); }
