"use client";

import { useMemo, useState } from "react";
import { ArrowLeft, Check, ClipboardCopy, RefreshCw } from "lucide-react";
import { OPERATIONAL_CONDITION_LABELS, type OperationalStatus } from "@/lib/operational-status";
import {
  AdminCard, AdvancedDetails, Callout, createOperationKey, EmptyState, ErrorMessage, formatDate, formatNumber, LoadingMessage, Metric,
  SectionHeader, StatusBadge, useAdminSection, usePersistentState, type Tone,
} from "@/components/admin/admin-ui";
import type { Navigate } from "@/components/admin/admin-sections";
import { OperationResultSummary } from "@/components/admin/admin-operation-result";

type OperationStatus = "running" | "success" | "no_change" | "warning" | "failed";
type Operation = {
  id: string; kind: string; target: string; summary: string; status: OperationStatus; resolved: boolean;
  result: Record<string, unknown>; createdAt: string; completedAt: string | null; actorName: string;
};
type IncidentAction = {
  id: string; label: string; kind: "operation" | "navigate"; operationAction?: string; navigateTo?: string;
  enabled: boolean; reason?: string; requiresConfirm?: boolean; confirmText?: string;
};
type Incident = {
  id: string; area: string; service: string; title: string; summary: string; occurredAt: string | null;
  severity: "high" | "medium" | "low"; impact: string;
  cause: { status: "confirmed" | "pending"; text: string };
  classification: "resolvable_admin" | "requires_configuration" | "external" | "requires_programming" | "resolved";
  suggestions: string[]; evidence: string[]; actions: IncidentAction[]; technicalReport: string; lastIntervention?: Operation;
  operational?: OperationalStatus;
};
type DiagnosticCheck = { id: string; label: string; status: "ok" | "warning" | "failed" | "not_verified" | "disabled"; detail: string };
type IncidentsData = {
  generatedAt: string; systemVersion: string;
  counts: { active: number; high: number; resolvableAdmin: number; requiresTechnical: number; resolvedRecent: number };
  incidents: Incident[]; operations: Operation[]; resolvedIncidents: Operation[];
  lastDiagnostic: { operation: Operation; diagnostics: { checkedAt?: string; overall?: string; scope?: string; source?: { label?: string }; checks?: DiagnosticCheck[] } } | null;
  configuration: { newsAutoPublish: { enabled: boolean; policyVersion: string; updatedAt: string | null; available: boolean }; pushMode: string };
  incidentHistory: Operation[];
};

const CLASS_LABELS: Record<string, string> = {
  resolvable_admin: "Solucionable desde Administración",
  requires_configuration: "Requiere configuración",
  external: "Externo al sistema",
  requires_programming: "Requiere programación",
  resolved: "Resuelta",
};
const CLASS_TONES: Record<string, Tone> = {
  resolvable_admin: "ok", requires_configuration: "warning", external: "warning", requires_programming: "info", resolved: "ok",
};
const OPERATIONAL_CONDITION_TONES: Record<string, Tone> = {
  ok: "ok", expected_partial: "info", external_error: "warning", internal_error: "danger", unknown: "neutral", not_applicable: "neutral",
};
const SEVERITY_LABELS: Record<string, string> = { high: "Alta", medium: "Media", low: "Baja" };
const SEVERITY_TONES: Record<string, Tone> = { high: "danger", medium: "warning", low: "neutral" };
const STATUS_LABELS: Record<string, string> = {
  running: "En curso", success: "Completada", no_change: "Sin cambios", warning: "Con advertencias", failed: "Fallida",
};
const STATUS_TONES: Record<string, Tone> = { running: "info", success: "ok", no_change: "neutral", warning: "warning", failed: "danger" };
const KIND_LABELS: Record<string, string> = {
  run_diagnostics: "Diagnóstico del sistema", recover_expired_lease: "Liberar bloqueo vencido",
  publish_eligible_candidates: "Publicar candidatas aptas", set_news_automation: "Cambiar publicación automática",
  trigger_automation_sync: "Sincronización manual", retry_automation: "Reintento de automatización",
  recover_failed_push: "Recuperar notificaciones fallidas", diagnose_connectivity: "Diagnóstico de conectividad externa",
};
const CHECK_TONES: Record<string, Tone> = { ok: "ok", warning: "warning", failed: "danger", not_verified: "neutral", disabled: "neutral" };
const CHECK_LABELS: Record<string, string> = { ok: "Correcto", warning: "Requiere atención", failed: "Falla detectada", not_verified: "No verificado", disabled: "Deshabilitado" };

function operationLabel(operation: Operation) {
  if (operation.kind === "run_diagnostics" && operation.result?.scope === "source") return "Diagnóstico específico de fuente";
  return KIND_LABELS[operation.kind] || "Operación";
}

function outcomeTone(status: OperationStatus): Tone {
  return status === "success" ? "ok" : status === "failed" ? "danger" : status === "no_change" ? "info" : "warning";
}

function outcomeTitle(operation: Operation) {
  if (operation.resolved) return "Incidencia resuelta";
  if (operation.status === "success") return "Operación completada";
  if (operation.status === "no_change") return "Sin cambios";
  if (operation.status === "failed") return "Operación fallida";
  return "Operación con advertencias";
}

export function IncidentsSection({ onNavigate, detailId, onOpenIncident, onCloseIncident }: {
  onNavigate: Navigate; detailId: string | null; onOpenIncident: (id: string) => void; onCloseIncident: () => void;
}) {
  const { data, loading, error, reload } = useAdminSection<IncidentsData>("incidents");
  const [filters, setFilters, filtersRestored] = usePersistentState("incidents-filters", { classification: "", severity: "", query: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Operation | null>(null);
  const [actionError, setActionError] = useState("");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "manual">("idle"); const copied = copyState === "copied";

  async function runOperation(action: string, body: Record<string, unknown>, confirmText?: string) {
    if (busy) return;
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(action); setActionError(""); setOutcome(null); setCopyState("idle");
    try {
      const response = await fetch("/api/admin/operations", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, idempotencyKey: createOperationKey(), ...body }),
      });
      const payload = await response.json().catch(() => ({})) as { operation?: Operation; duplicate?: boolean; error?: string };
      if (!response.ok || !payload.operation) throw new Error(typeof payload.error === "string" ? payload.error : "No se pudo completar la operación.");
      setOutcome(payload.duplicate
        ? { ...payload.operation, summary: `${payload.operation.summary} (resultado ya registrado; no se ejecutó dos veces).` }
        : payload.operation);
      await reload();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "No se pudo completar la operación.");
    } finally { setBusy(null); }
  }

  function copyReport(incident: Incident) {
    const area = document.getElementById(`incident-report-${incident.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`) as HTMLTextAreaElement | null;
    const fallback = () => {
      if (!area) return false;
      area.focus(); area.select(); area.setSelectionRange(0, area.value.length);
      try { return Boolean(document.execCommand?.("copy")); } catch { return false; }
    };
    const done = (ok: boolean) => {
      setCopyState(ok ? "copied" : "manual");
      window.setTimeout(() => setCopyState("idle"), 6000);
    };
    // En HTTP privado por Tailscale (sin contexto seguro) Clipboard API no está disponible:
    // se usa la copia directa dentro del gesto del usuario como alternativa.
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText && window.isSecureContext) {
      void navigator.clipboard.writeText(incident.technicalReport).then(() => done(true)).catch(() => done(fallback()));
      return;
    }
    done(fallback());
  }

  const selected = detailId ? data?.incidents.find((incident) => incident.id === detailId) || null : null;
  const filtered = useMemo(() => {
    const query = filters.query.trim().toLowerCase();
    return (data?.incidents || []).filter((incident) => {
      if (filters.classification && incident.classification !== filters.classification) return false;
      if (filters.severity && incident.severity !== filters.severity) return false;
      if (query && !`${incident.title} ${incident.service} ${incident.summary} ${incident.area}`.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [data?.incidents, filters]);

  if (detailId) {
    const interactions = (data?.operations || []).filter((operation) => operation.target === detailId || operation.result?.incidentId === detailId);
    return <>
      <SectionHeader title={selected ? selected.title : "Detalle de incidencia"} description={selected ? `${selected.area} · ${selected.service}` : "Resultado de la intervención"} generatedAt={data?.generatedAt} loading={loading} onRefresh={() => void reload()}>
        <button type="button" className="dt-admin-btn" onClick={onCloseIncident}><ArrowLeft aria-hidden="true" />Volver a incidencias</button>
      </SectionHeader>
      <ErrorMessage message={actionError} />
      {outcome && <Callout tone={outcomeTone(outcome.status)} title={outcomeTitle(outcome)}>
        <p>{outcome.summary}</p>
        <p className="dt-admin-meta">{formatDate(outcome.completedAt || outcome.createdAt)} · {outcome.actorName} · {KIND_LABELS[outcome.kind] || outcome.kind}</p>
        <OperationResultSummary result={outcome.result} />
        <AdvancedDetails title="Ver detalle técnico JSON"><pre className="dt-admin-pre">{JSON.stringify(outcome.result, null, 2)}</pre></AdvancedDetails>
      </Callout>}
      {loading && !data && <LoadingMessage />}
      {data && !selected && <AdminCard title="La incidencia ya no está activa">
        <Callout tone="ok" title="Sin incidencia activa">No hay una incidencia abierta con este identificador. Puede haberse resuelto con la última intervención o haber cambiado el estado del servicio.</Callout>
        <div className="dt-admin-inline-actions"><button type="button" className="dt-admin-btn dt-admin-btn-primary" onClick={onCloseIncident}><ArrowLeft aria-hidden="true" />Volver a incidencias</button></div>
      </AdminCard>}
      {selected && <>
        <div className="dt-admin-tags">
          <StatusBadge tone={SEVERITY_TONES[selected.severity]}>Gravedad {SEVERITY_LABELS[selected.severity]}</StatusBadge>
          <StatusBadge tone={CLASS_TONES[selected.classification]}>{CLASS_LABELS[selected.classification]}</StatusBadge>
          <StatusBadge tone={selected.cause.status === "confirmed" ? "neutral" : "warning"}>{selected.cause.status === "confirmed" ? "Causa confirmada" : "Causa pendiente de diagnóstico"}</StatusBadge>
          {selected.operational && selected.operational.condition !== "not_applicable" && <StatusBadge tone={OPERATIONAL_CONDITION_TONES[selected.operational.condition] || "neutral"}>{OPERATIONAL_CONDITION_LABELS[selected.operational.condition] || selected.operational.condition}</StatusBadge>}
        </div>
        {["requires_programming", "requires_configuration", "external"].includes(selected.classification) && <Callout tone="warning" title="Requiere intervención técnica o reprogramación">
          {selected.classification === "requires_configuration"
            ? "El problema depende de una configuración que no se modifica automáticamente desde esta vista. Revisá la configuración autorizada o generá el informe técnico."
            : "Esta incidencia no puede resolverse de forma segura con las herramientas disponibles en Administración. Generá y copiá el informe técnico para OpenCode o Codex."}
        </Callout>}
        <div className="dt-admin-detail-grid">
          <AdminCard title="Qué ocurrió" description={selected.service}>
            <p>{selected.summary}</p>
            <p className="dt-admin-meta">Ocurrió: {formatDate(selected.occurredAt, "sin fecha confirmada")} · Área: {selected.area}</p>
          </AdminCard>
          <AdminCard title="Impacto sobre los usuarios"><p>{selected.impact}</p></AdminCard>
          <AdminCard title="Causa">
            <Callout tone={selected.cause.status === "confirmed" ? "info" : "warning"} title={selected.cause.status === "confirmed" ? "Causa confirmada" : "Causa pendiente de diagnóstico"}>
              {selected.cause.text}
            </Callout>
          </AdminCard>
          <AdminCard title="Acciones disponibles">
            {selected.actions.length === 0 ? <EmptyState>No hay acciones seguras disponibles desde Administración para esta incidencia.</EmptyState> : <div className="dt-admin-inline-actions">
              {selected.actions.map((action) => action.kind === "operation" ? <button key={action.id} type="button" className="dt-admin-btn dt-admin-btn-primary" disabled={!action.enabled || Boolean(busy)}
                title={action.reason || undefined} onClick={() => void runOperation(action.operationAction || "", { incidentId: selected.id, target: selected.id }, action.requiresConfirm ? action.confirmText : undefined)}>
                {busy === action.operationAction ? <RefreshCw className="dt-admin-spin" aria-hidden="true" /> : null}{action.label}
              </button> : <button key={action.id} type="button" className="dt-admin-btn" disabled={!action.enabled} onClick={() => action.navigateTo && onNavigate(action.navigateTo)}>{action.label}</button>)}
            </div>}
            {selected.actions.some((action) => !action.enabled) && <p className="dt-admin-meta">Las acciones deshabilitadas no son seguras o no están disponibles en el estado actual del sistema.</p>}
          </AdminCard>
        </div>
        {selected.operational && selected.operational.condition !== "not_applicable" && <AdminCard title="Detalle de la última ejecución real" description="Tomado del ledger operativo de la automatización o del estado verificado disponible, sin exponer contenidos privados ni credenciales.">
          <div className="dt-admin-status-list">
            <div className="dt-admin-status-row">
              <div>
                <p className="dt-admin-status-title">Último intento real</p>
                <p className="dt-admin-meta">{formatDate(selected.operational.lastAttemptAt, "sin registro")} · Fuente: {selected.operational.lastAttemptSource}</p>
              </div>
            </div>
            <div className="dt-admin-status-row">
              <div>
                <p className="dt-admin-status-title">Última ejecución exitosa</p>
                <p className="dt-admin-meta">{formatDate(selected.operational.lastSuccessAt, "sin registro")} · Fuente: {selected.operational.lastSuccessSource}</p>
              </div>
            </div>
            <div className="dt-admin-status-row">
              <div>
                <p className="dt-admin-status-title">Pendientes operativos</p>
                <p className="dt-admin-meta">{selected.operational.pendingCount == null ? "No disponible" : `${formatNumber(selected.operational.pendingCount)} ${selected.operational.pendingLabel}`} · Fuente: {selected.operational.pendingSource}</p>
              </div>
              <strong>{selected.operational.pendingCount == null ? "—" : formatNumber(selected.operational.pendingCount)}</strong>
            </div>
            <div className="dt-admin-status-row">
              <div>
                <p className="dt-admin-status-title">Estado operativo</p>
                <p className="dt-admin-meta">{selected.operational.conditionDetail}</p>
              </div>
              <StatusBadge tone={OPERATIONAL_CONDITION_TONES[selected.operational.condition] || "neutral"}>{OPERATIONAL_CONDITION_LABELS[selected.operational.condition] || selected.operational.condition}</StatusBadge>
            </div>
            {selected.operational.lastFailure && <div className="dt-admin-status-row">
              <div>
                <p className="dt-admin-status-title">Último fallo técnico{selected.operational.lastFailure.code ? ` · ${selected.operational.lastFailure.code}` : ""}</p>
                <p className="dt-admin-meta">{selected.operational.lastFailure.message} · {formatDate(selected.operational.lastFailure.at, "sin fecha")} · Fuente: {selected.operational.lastFailure.source}</p>
              </div>
              <StatusBadge tone={selected.operational.lastFailure.confirmed ? "warning" : "neutral"}>{selected.operational.lastFailure.confirmed ? "Causa técnica confirmada" : "Causa técnica no confirmada"}</StatusBadge>
            </div>}
          </div>
        </AdminCard>}
        <div className="dt-admin-layout-2">
          <AdminCard title="Evidencias disponibles" description="Datos controlados; no se muestran secretos ni contenidos privados.">
            <ul className="dt-admin-plain-list">{selected.evidence.map((item) => <li key={item}>{item}</li>)}</ul>
          </AdminCard>
          <AdminCard title="Posibles soluciones" description="Sugerencias basadas en el estado observado. La causa no confirmada requiere diagnóstico.">
            <ul className="dt-admin-plain-list">{selected.suggestions.map((item) => <li key={item}>{item}</li>)}</ul>
          </AdminCard>
        </div>
        <AdminCard title="Resultado de intervenciones" description="Historial auditado de acciones vinculadas a esta incidencia.">
          {interactions.length === 0 ? <EmptyState>Todavía no se registraron intervenciones desde Administración para esta incidencia.</EmptyState> : <div className="dt-admin-list">
            {interactions.map((operation) => <article key={operation.id} className="dt-admin-row-card dt-admin-row-compact">
              <div className="dt-admin-row-title-line">
                <h3>{operationLabel(operation)}</h3>
                <StatusBadge tone={STATUS_TONES[operation.status]}>{STATUS_LABELS[operation.status]}</StatusBadge>
                {operation.resolved && <StatusBadge tone="ok">Incidencia resuelta</StatusBadge>}
              </div>
              <p>{operation.summary}</p>
              <p className="dt-admin-meta">{formatDate(operation.completedAt || operation.createdAt)} · {operation.actorName}</p>
              <OperationResultSummary result={operation.result} />
              <AdvancedDetails title="Ver detalle técnico JSON"><pre className="dt-admin-pre">{JSON.stringify(operation.result, null, 2)}</pre></AdvancedDetails>
            </article>)}
          </div>}
        </AdminCard>
        <AdminCard title="Informe técnico para OpenCode o Codex" description="Generado con el contexto de esta incidencia. No incluye secretos, credenciales ni datos personales.">
          <textarea id={`incident-report-${selected.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`} className="dt-admin-input dt-admin-report" readOnly rows={18} value={selected.technicalReport} aria-label="Informe técnico para OpenCode o Codex" />
          <div className="dt-admin-inline-actions">
            <button type="button" className="dt-admin-btn dt-admin-btn-primary" onClick={() => void copyReport(selected)}>
              {copied ? <Check aria-hidden="true" /> : <ClipboardCopy aria-hidden="true" />}{copied ? "Informe copiado" : "Copiar informe"}
            </button>
            <button type="button" className="dt-admin-btn" onClick={() => {
              const area = document.getElementById(`incident-report-${selected.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`) as HTMLTextAreaElement | null;
              area?.focus(); area?.select();
            }}>Seleccionar texto</button>
          </div>
          {copied && <p className="dt-admin-meta" role="status">El informe se copió al portapapeles.</p>}
          {copyState === "manual" && <p className="dt-admin-meta" role="status">No se pudo copiar automáticamente en este navegador. El texto quedó seleccionado: presioná Ctrl+C para copiarlo.</p>}
        </AdminCard>
      </>}
    </>;
  }

  return <>
    <SectionHeader title="Centro de incidencias" description="Problemas detectados, diagnóstico, acciones seguras y escalamiento técnico con evidencia auditada." generatedAt={data?.generatedAt} loading={loading} onRefresh={() => void reload()}>
      <button type="button" className="dt-admin-btn dt-admin-btn-primary" disabled={Boolean(busy)} onClick={() => void runOperation("run_diagnostics", { target: "sistema" })}>
        <RefreshCw className={busy === "run_diagnostics" ? "dt-admin-spin" : ""} aria-hidden="true" />{busy === "run_diagnostics" ? "Diagnosticando…" : "Ejecutar diagnóstico general"}
      </button>
    </SectionHeader>
    {data?.systemVersion && <p className="dt-admin-meta">Versión del sistema: {data.systemVersion}</p>}
    <ErrorMessage message={actionError} />
    {outcome && <Callout tone={outcomeTone(outcome.status)} title={outcomeTitle(outcome)}>
      <p>{outcome.summary}</p>
      <p className="dt-admin-meta">{formatDate(outcome.completedAt || outcome.createdAt)} · {outcome.actorName} · {operationLabel(outcome)}</p>
      <OperationResultSummary result={outcome.result} />
      <AdvancedDetails title="Ver detalle técnico JSON"><pre className="dt-admin-pre">{JSON.stringify(outcome.result, null, 2)}</pre></AdvancedDetails>
    </Callout>}
    {error && !data && <ErrorMessage message={error} />}
    {loading && !data && <LoadingMessage />}
    {data && <>
      <div className="dt-admin-metrics dt-admin-metrics-5">
        <Metric label="Incidencias activas" value={formatNumber(data.counts.active)} tone={data.counts.active > 0 ? "warning" : "ok"} />
        <Metric label="Gravedad alta" value={formatNumber(data.counts.high)} tone={data.counts.high > 0 ? "danger" : "ok"} />
        <Metric label="Solucionables desde Administración" value={formatNumber(data.counts.resolvableAdmin)} hint="Incluye acciones seguras o enlaces a moderación" tone={data.counts.resolvableAdmin > 0 ? "info" : "ok"} />
        <Metric label="Requieren técnica o configuración" value={formatNumber(data.counts.requiresTechnical)} tone={data.counts.requiresTechnical > 0 ? "warning" : "ok"} />
        <Metric label="Resueltas recientemente" value={formatNumber(data.counts.resolvedRecent)} tone="ok" />
      </div>

      <AdminCard title="Publicación automática de Noticias" description="Configuración administrativa autorizada. Los cambios quedan auditados.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row">
            <div>
              <p className="dt-admin-status-title">{data.configuration.newsAutoPublish.enabled ? "Activada" : "Desactivada"}</p>
              <p className="dt-admin-meta">Política {data.configuration.newsAutoPublish.policyVersion} · Último cambio: {formatDate(data.configuration.newsAutoPublish.updatedAt, "sin registro")}</p>
              <p className="dt-admin-meta">{data.configuration.newsAutoPublish.enabled
                ? "Las noticias nuevas que cumplan la política se publican automáticamente y pueden aparecer en Inicio."
                : "Las noticias nuevas se guardan como candidatas y requieren aprobación y publicación manual."}</p>
            </div>
            <button type="button" className="dt-admin-btn" disabled={Boolean(busy) || !data.configuration.newsAutoPublish.available}
              onClick={() => void runOperation("set_news_automation", { enabled: !data.configuration.newsAutoPublish.enabled, target: "news-automation" },
                data.configuration.newsAutoPublish.enabled
                  ? "¿Desactivar la publicación automática? Las próximas noticias quedarán como candidatas para revisión."
                  : "¿Activar la publicación automática? Las nuevas noticias elegibles podrían publicarse sin revisión manual.")}>
              {busy === "set_news_automation" ? "Guardando…" : data.configuration.newsAutoPublish.enabled ? "Desactivar publicación automática" : "Activar publicación automática"}
            </button>
          </div>
        </div>
      </AdminCard>

      <AdminCard title="Incidencias detectadas" description="Clasificación basada en evidencia disponible. Las causas no confirmadas se indican como pendientes de diagnóstico.">
        <div className="dt-admin-filters">
          <label>Clasificación<select className="dt-admin-input" value={filters.classification} onChange={(event) => setFilters({ ...filters, classification: event.target.value })}>
            <option value="">Todas</option>{Object.entries(CLASS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>Gravedad<select className="dt-admin-input" value={filters.severity} onChange={(event) => setFilters({ ...filters, severity: event.target.value })}>
            <option value="">Todas</option><option value="high">Alta</option><option value="medium">Media</option><option value="low">Baja</option>
          </select></label>
          <label>Buscar<input className="dt-admin-input" value={filters.query} maxLength={100} onChange={(event) => setFilters({ ...filters, query: event.target.value })} placeholder="Título, servicio o impacto" /></label>
        </div>
        {filtersRestored && filtered.length === 0 && <EmptyState>{data.incidents.length === 0 ? "No se detectaron incidencias activas en este momento." : "No hay incidencias que coincidan con estos filtros."}</EmptyState>}
        {filtered.length > 0 && <div className="dt-admin-list">
          {filtered.map((incident) => <article key={incident.id} className="dt-admin-row-card">
            <div className="dt-admin-row-main">
              <div className="dt-admin-row-title-line">
                <h3>{incident.title}</h3>
                <StatusBadge tone={SEVERITY_TONES[incident.severity]}>Gravedad {SEVERITY_LABELS[incident.severity]}</StatusBadge>
                <StatusBadge tone={CLASS_TONES[incident.classification]}>{CLASS_LABELS[incident.classification]}</StatusBadge>
                {incident.operational && incident.operational.condition !== "not_applicable" && <StatusBadge tone={OPERATIONAL_CONDITION_TONES[incident.operational.condition] || "neutral"}>{OPERATIONAL_CONDITION_LABELS[incident.operational.condition] || incident.operational.condition}</StatusBadge>}
              </div>
              <p className="dt-admin-meta">{incident.area} · {incident.service} · Ocurrió: {formatDate(incident.occurredAt, "sin fecha confirmada")}</p>
              <p className="dt-admin-meta">{incident.summary}</p>
              <p className="dt-admin-meta">Impacto: {incident.impact}</p>
              <div className="dt-admin-tags">
                <span className={`dt-admin-tag ${incident.cause.status === "confirmed" ? "is-on" : "is-warning"}`}>{incident.cause.status === "confirmed" ? "Causa confirmada" : "Causa pendiente de diagnóstico"}</span>
                {incident.lastIntervention && <span className="dt-admin-tag">Última intervención: {incident.lastIntervention.summary}</span>}
              </div>
              <div className="dt-admin-row-actions">
                <button type="button" className="dt-admin-btn dt-admin-btn-primary" onClick={() => onOpenIncident(incident.id)}>Ver detalle y acciones</button>
              </div>
            </div>
          </article>)}
        </div>}
      </AdminCard>

      <div className="dt-admin-layout-2">
        <AdminCard title="Último diagnóstico" description={data.lastDiagnostic ? `${data.lastDiagnostic.diagnostics.scope === "source" && data.lastDiagnostic.diagnostics.source?.label ? `Específico de ${data.lastDiagnostic.diagnostics.source.label} · ` : "General · "}Ejecutado: ${formatDate(data.lastDiagnostic.operation.completedAt || data.lastDiagnostic.operation.createdAt)}` : "Todavía no se ejecutó un diagnóstico desde Administración."}>
          {!data.lastDiagnostic ? <EmptyState>Usá «Ejecutar diagnóstico general» para comprobar servicios, fuentes, noticias y configuración sin modificar datos.</EmptyState> : <>
            <div className="dt-admin-row-title-line">
              <StatusBadge tone={data.lastDiagnostic.operation.status === "failed" ? "danger" : data.lastDiagnostic.operation.status === "warning" ? "warning" : "ok"}>{data.lastDiagnostic.operation.summary}</StatusBadge>
            </div>
            <div className="dt-admin-status-list">
              {(data.lastDiagnostic.diagnostics.checks || []).map((check) => <div key={check.id} className="dt-admin-status-row">
                <div><p className="dt-admin-status-title">{check.label}</p><p className="dt-admin-meta">{check.detail}</p></div>
                <StatusBadge tone={CHECK_TONES[check.status]}>{CHECK_LABELS[check.status]}</StatusBadge>
              </div>)}
            </div>
          </>}
        </AdminCard>
        <AdminCard title="Incidencias resueltas" description="Resultados auditados de intervenciones que resolvieron una incidencia.">
          {data.resolvedIncidents.length === 0 ? <EmptyState>Todavía no hay incidencias resueltas desde Administración.</EmptyState> : <div className="dt-admin-list">
            {data.resolvedIncidents.map((operation) => <article key={operation.id} className="dt-admin-row-card dt-admin-row-compact">
              <div className="dt-admin-row-title-line"><h3>{KIND_LABELS[operation.kind] || "Operación"}</h3><StatusBadge tone="ok">Resuelta</StatusBadge></div>
              <p>{operation.summary}</p>
              <p className="dt-admin-meta">{formatDate(operation.completedAt || operation.createdAt)} · {operation.actorName}</p>
            </article>)}
          </div>}
        </AdminCard>
      </div>

      <AdminCard title="Historial de operaciones e intervenciones" description="Resultados de las acciones ejecutadas desde Administración. Los diagnósticos no modifican datos.">
        {data.operations.length === 0 ? <EmptyState>Todavía no hay operaciones registradas.</EmptyState> : <div className="dt-admin-list">
          {data.operations.slice(0, 15).map((operation) => <article key={operation.id} className="dt-admin-row-card dt-admin-row-compact">
            <div className="dt-admin-row-title-line">
              <h3>{operationLabel(operation)}</h3>
              <StatusBadge tone={STATUS_TONES[operation.status]}>{STATUS_LABELS[operation.status]}</StatusBadge>
              {operation.resolved && <StatusBadge tone="ok">Resolvió incidencia</StatusBadge>}
            </div>
            <p>{operation.summary}</p>
            <p className="dt-admin-meta">{formatDate(operation.completedAt || operation.createdAt)} · {operation.actorName}{operation.target && operation.target !== "sistema" ? ` · Objetivo: ${operation.target}` : ""}</p>
            <OperationResultSummary result={operation.result} />
            <AdvancedDetails title="Ver detalle técnico JSON"><pre className="dt-admin-pre">{JSON.stringify(operation.result, null, 2)}</pre></AdvancedDetails>
          </article>)}
        </div>}
      </AdminCard>
      <Callout tone="info" title="Límites de seguridad">Las operaciones solo permiten acciones explícitas y acotadas: diagnóstico general o específico por fuente, liberación de un bloqueo vencido, publicación de hasta 5 candidatas aptas, cambio autorizado de la publicación automática, recuperación segura de notificaciones y automatizaciones autorizadas. No se ejecuta código, comandos ni consultas arbitrarias; las intervenciones de infraestructura, código o credenciales se escalan con el informe técnico.</Callout>
    </>}
  </>;
}
