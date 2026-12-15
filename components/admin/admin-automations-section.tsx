"use client";

import { useEffect, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import {
  AdminCard, AdvancedDetails, Callout, createOperationKey, EmptyState, ErrorMessage, formatDate, formatNumber, LoadingMessage, Metric,
  ProgressBar, SectionHeader, StatusBadge, useAdminSection, type Tone,
} from "@/components/admin/admin-ui";
import type { Navigate } from "@/components/admin/admin-sections";

type OperationStatus = "running" | "success" | "no_change" | "warning" | "failed";
type Operation = {
  id: string; kind: string; target: string; summary: string; status: OperationStatus; resolved: boolean;
  result: Record<string, unknown>; createdAt: string; completedAt: string | null; actorName: string;
};
type Counts = { new: number | null; updated: number | null; rejected: number | null; duplicates: number | null; published?: number | null };
type LastRun = {
  at: string | null; outcome: "ok" | "warning" | "failed" | "neutral"; statusLabel: string; summary: string;
  source: string; counts?: Counts | null; workflowUrl?: string | null; event?: string | null;
};
type Schedule = { cron: string; source: string; timesTucuman: string[]; label: string; nextRuns: { at: string; tucuman: string; time: string }[] };
type FdciTracking = {
  controlStatus: string; lastResult: string | null; haltReason: string | null; lastLeaseUntil: string | null;
  checkpointRevision: number; checkpointCycle: number; lastCycleStatus: string | null; lastCompletedAt: string | null;
  pendingQueue: number | null;
};
type AutomationCard = {
  id: string; name: string; category: string; description: string; sourceLabel: string; targetSection: string;
  manual: { enabled: boolean; mode: "local_synthetic" | "github" | null; reason?: string; confirmation?: string };
  retry: { enabled: boolean; reason?: string };
  schedules: Schedule[]; nextRun: { at: string; tucuman: string; time: string } | null;
  lastRun: LastRun | null; activeOperation: Operation | null; limitations: string[]; fdci?: FdciTracking;
};
type ConnectivityCheck = {
  id: string; label: string; host: string; url: string; reachable: boolean; statusCode: number | null; latencyMs: number; errorType: string | null;
};
type AutomationsData = {
  generatedAt: string; timezone: string; executionMode: "github" | "local_synthetic"; githubConfigured: boolean; systemVersion: string;
  automations: AutomationCard[];
  push: {
    dispatchMode: string; schedule: Schedule[]; nextRun: { at: string; tucuman: string; time: string } | null;
    failed: number; recoverable: number; blocked: number; lastOperation: Operation | null;
  };
  latestConnectivity: { operation: Operation; checks: ConnectivityCheck[]; overall: string } | null;
  operations: Operation[];
};

const KIND_LABELS: Record<string, string> = {
  trigger_automation_sync: "Sincronización manual", retry_automation: "Reintento de automatización",
  recover_failed_push: "Recuperación de notificaciones fallidas", diagnose_connectivity: "Diagnóstico de conectividad externa",
};
const STATUS_LABELS: Record<string, string> = {
  running: "En curso", success: "Completada", no_change: "Sin cambios", warning: "Con advertencias", failed: "Fallida",
};
const STATUS_TONES: Record<string, Tone> = { running: "info", success: "ok", no_change: "neutral", warning: "warning", failed: "danger" };
const OUTCOME_TONES: Record<string, Tone> = { ok: "ok", warning: "warning", failed: "danger", neutral: "neutral" };
const MODE_LABELS: Record<string, string> = { worker: "Worker de DocenteTuc", external: "Ejecutor externo", disabled: "Deshabilitado" };
const PHASE_LABELS: Record<string, string> = {
  dispatched: "Despachada · esperando ejecución", queued: "En cola", in_progress: "En ejecución", completed: "Completada", failed: "Fallida", blocked: "No ejecutada",
};

function countsOrNull(result: Record<string, unknown>): Counts | null {
  const raw = result.counts;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const numberOrNull = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
  return { new: numberOrNull(source.new), updated: numberOrNull(source.updated), rejected: numberOrNull(source.rejected),
    duplicates: numberOrNull(source.duplicates), ...(source.published !== undefined ? { published: numberOrNull(source.published) } : {}) };
}
function CountChips({ counts }: { counts: Counts }) {
  const show = (label: string, value: number | null | undefined) => <span className="dt-admin-tag">{label}: {value == null ? "No informado" : formatNumber(value)}</span>;
  return <div className="dt-admin-tags">
    {show("Nuevos", counts.new)}{show("Actualizados", counts.updated)}{show("Rechazados", counts.rejected)}{show("Duplicados", counts.duplicates)}
    {counts.published !== undefined && show("Publicadas", counts.published)}
  </div>;
}
function outcomeTitle(operation: Operation) {
  if (operation.resolved) return "Incidencia resuelta";
  if (operation.status === "success") return "Operación completada";
  if (operation.status === "no_change") return "Sin cambios";
  if (operation.status === "failed") return "Operación fallida";
  if (operation.status === "running") return "Operación en curso";
  return "Operación con advertencias";
}
function outcomeTone(status: OperationStatus): Tone {
  return status === "success" ? "ok" : status === "failed" ? "danger" : status === "no_change" ? "info" : status === "running" ? "info" : "warning";
}
function safeWorkflowUrl(value: unknown) {
  return typeof value === "string" && value.startsWith("https://github.com/possee41/docentetuc/actions/runs/") ? value : null;
}

export function AutomationsSection({ onNavigate }: { onNavigate: Navigate }) {
  const { data, loading, error, reload } = useAdminSection<AutomationsData>("automations");
  const [busy, setBusy] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Operation | null>(null);
  const [actionError, setActionError] = useState("");
  const hasRunning = Boolean(data?.automations.some((item) => item.activeOperation?.status === "running") || data?.operations.some((op) => op.status === "running"));

  useEffect(() => {
    if (!hasRunning) return;
    const timer = window.setInterval(() => { void reload(); }, 5000);
    return () => window.clearInterval(timer);
  }, [hasRunning, reload]);

  async function runOperation(action: string, body: Record<string, unknown>, confirmText?: string) {
    if (busy) return;
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(action); setActionError(""); setOutcome(null);
    try {
      const response = await fetch("/api/admin/operations", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, idempotencyKey: createOperationKey(), ...body }),
      });
      const payload = await response.json().catch(() => ({})) as { operation?: Operation; duplicate?: boolean; error?: string };
      if (!response.ok || !payload.operation) throw new Error(typeof payload.error === "string" ? payload.error : "No se pudo completar la operación.");
      setOutcome(payload.duplicate ? { ...payload.operation, summary: `${payload.operation.summary} (resultado ya registrado; no se ejecutó dos veces).` } : payload.operation);
      await reload();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : "No se pudo completar la operación.");
    } finally { setBusy(null); }
  }

  const latestConnectivity = data?.latestConnectivity || null;
  const activeCount = data ? (data.automations.filter((item) => item.activeOperation?.status === "running").length + (data.push.lastOperation?.status === "running" ? 1 : 0)) : 0;
  const attentionCount = data ? data.automations.filter((item) => item.lastRun && ["failed", "warning"].includes(item.lastRun.outcome)).length : 0;

  return <>
    <SectionHeader title="Automatizaciones" description="Horarios en hora de Tucumán, última ejecución, sincronizaciones manuales autorizadas, reintentos seguros y diagnóstico de conectividad." generatedAt={data?.generatedAt} loading={loading} onRefresh={() => void reload()}>
      <button type="button" className="dt-admin-btn dt-admin-btn-primary" disabled={Boolean(busy)} onClick={() => void runOperation("diagnose_connectivity", { target: "connectivity" })}>
        <RefreshCw className={busy === "diagnose_connectivity" ? "dt-admin-spin" : ""} aria-hidden="true" />{busy === "diagnose_connectivity" ? "Diagnosticando…" : "Diagnosticar conectividad"}
      </button>
      <button type="button" className="dt-admin-btn" onClick={() => onNavigate("incidents")}>Centro de incidencias</button>
    </SectionHeader>
    <ErrorMessage message={actionError} />
    {outcome && <Callout tone={outcomeTone(outcome.status)} title={outcomeTitle(outcome)}>
      <p>{outcome.summary}</p>
      <p className="dt-admin-meta">{formatDate(outcome.completedAt || outcome.createdAt)} · {outcome.actorName} · {KIND_LABELS[outcome.kind] || outcome.kind}</p>
      {countsOrNull(outcome.result) && <CountChips counts={countsOrNull(outcome.result)!} />}
      {safeWorkflowUrl(outcome.result.workflowUrl) && <p><a className="dt-admin-source-link" href={safeWorkflowUrl(outcome.result.workflowUrl)!} target="_blank" rel="noreferrer">Abrir ejecución en GitHub Actions<ExternalLink aria-hidden="true" /></a></p>}
      <AdvancedDetails title="Ver resultado técnico de la operación"><pre className="dt-admin-pre">{JSON.stringify(outcome.result, null, 2)}</pre></AdvancedDetails>
    </Callout>}
    {error && !data && <ErrorMessage message={error} />}
    {loading && !data && <LoadingMessage />}
    {data && <>
      <Callout tone={data.executionMode === "local_synthetic" ? "info" : data.githubConfigured ? "ok" : "warning"} title={
        data.executionMode === "local_synthetic" ? "Vista previa sintética local"
          : data.githubConfigured ? "Control GitHub Actions configurado del lado servidor" : "GitHub Actions sin credencial de despacho en este entorno"}>
        {data.executionMode === "local_synthetic"
          ? "La sincronización manual de Noticias se ejecuta realmente sobre la base sintética local con resultados verificables. Los demás workflows muestran su horario y estado real; no se simulan ejecuciones."
          : data.githubConfigured
            ? "Las sincronizaciones manuales despachan únicamente workflows autorizados con parámetros fijos mediante una credencial del servidor que nunca llega al navegador. Las protecciones, revisiones y concurrencia de GitHub se conservan."
            : "Las sincronizaciones que dependen de GitHub Actions se muestran deshabilitadas con su motivo; no se simula una ejecución exitosa. El diagnóstico de conectividad y otras herramientas locales siguen disponibles."}
      </Callout>
      <div className="dt-admin-metrics dt-admin-metrics-4">
        <Metric label="Automatizaciones registradas" value={formatNumber(data.automations.length)} hint="GitHub Actions y automatizaciones asociadas" />
        <Metric label="Operaciones en curso" value={formatNumber(activeCount)} tone={activeCount > 0 ? "info" : "ok"} hint={activeCount > 0 ? "Actualización automática cada 5 segundos" : "Sin ejecuciones activas"} />
        <Metric label="Requieren atención" value={formatNumber(attentionCount)} tone={attentionCount > 0 ? "warning" : "ok"} hint="Última ejecución fallida o parcial" />
        <Metric label="Modo de ejecución" value={data.executionMode === "local_synthetic" ? "Sintético local" : "GitHub Actions"} hint={data.executionMode === "local_synthetic" ? "Solo Noticias se ejecuta localmente" : data.githubConfigured ? "Credencial configurada en servidor" : "Sin credencial de despacho"} />
      </div>

      {data.automations.map((automation) => {
        const manualBusy = busy === "trigger_automation_sync" || busy === "retry_automation";
        const active = automation.activeOperation;
        const progress = active && typeof active.result.progress === "number" ? active.result.progress : active?.status === "running" ? 15 : 0;
        const lastCounts = automation.lastRun?.counts || null;
        return <AdminCard key={automation.id} title={automation.name} description={`${automation.category} · ${automation.description}`}
          action={<div className="dt-admin-tags"><StatusBadge tone="neutral">{automation.sourceLabel}</StatusBadge>{automation.lastRun && <StatusBadge tone={OUTCOME_TONES[automation.lastRun.outcome]}>{automation.lastRun.statusLabel}</StatusBadge>}</div>}>
          <div className="dt-admin-status-list">
            <div className="dt-admin-status-row">
              <div>
                <p className="dt-admin-status-title">Horario programado</p>
                {automation.schedules.length === 0 ? <p className="dt-admin-meta">Sin programación automática activa.</p> : automation.schedules.map((schedule) => <p key={schedule.cron} className="dt-admin-meta">{schedule.label} · {schedule.source}</p>)}
                <p className="dt-admin-meta">Próxima ejecución nominal: {automation.nextRun ? automation.nextRun.tucuman : "sin próxima ejecución programada"}{automation.schedules.length > 0 ? " · Las ejecuciones programadas de GitHub Actions pueden demorarse." : ""}</p>
              </div>
              <StatusBadge tone={automation.schedules.length === 0 ? "neutral" : "info"}>{automation.schedules.length === 0 ? "Sin horario activo" : "Programada"}</StatusBadge>
            </div>
            <div className="dt-admin-status-row">
              <div>
                <p className="dt-admin-status-title">Última ejecución</p>
                {automation.lastRun ? <>
                  <p className="dt-admin-meta">{formatDate(automation.lastRun.at, "sin fecha registrada")} · {automation.lastRun.source}{automation.lastRun.event ? ` · ${automation.lastRun.event === "schedule" ? "programada" : automation.lastRun.event === "workflow_dispatch" ? "manual" : automation.lastRun.event}` : ""}</p>
                  <p className="dt-admin-meta">{automation.lastRun.summary}</p>
                  {lastCounts && <CountChips counts={lastCounts} />}
                  {safeWorkflowUrl(automation.lastRun.workflowUrl) && <a className="dt-admin-source-link" href={safeWorkflowUrl(automation.lastRun.workflowUrl)!} target="_blank" rel="noreferrer">Abrir ejecución en GitHub Actions<ExternalLink aria-hidden="true" /></a>}
                </> : <p className="dt-admin-meta">Todavía no hay una ejecución registrada para esta automatización en este entorno.</p>}
              </div>
              {automation.lastRun && <StatusBadge tone={OUTCOME_TONES[automation.lastRun.outcome]}>{automation.lastRun.statusLabel}</StatusBadge>}
            </div>
            {active && <div className="dt-admin-status-row">
              <div>
                <p className="dt-admin-status-title">Operación en curso</p>
                <p className="dt-admin-meta">{KIND_LABELS[active.kind] || active.kind} · Fase: {PHASE_LABELS[String(active.result.phase || "")] || String(active.result.phase || "en curso")}</p>
                <ProgressBar percent={progress} />
                <p className="dt-admin-meta">{active.summary} · {formatNumber(progress)} % · Actualizando automáticamente…</p>
              </div>
              <StatusBadge tone="info">En curso</StatusBadge>
            </div>}
            {automation.fdci && <div className="dt-admin-status-row">
              <div>
                <p className="dt-admin-status-title">Seguimiento FDCI</p>
                <p className="dt-admin-meta">Control: {automation.fdci.controlStatus === "HALTED" ? "Detenido (HALTED)" : automation.fdci.controlStatus === "IDLE" ? "Habilitado (IDLE)" : automation.fdci.controlStatus === "RUNNING" ? "En ejecución (RUNNING)" : automation.fdci.controlStatus}{automation.fdci.lastResult ? ` · Último resultado: ${automation.fdci.lastResult}` : ""}{automation.fdci.haltReason ? ` · Motivo: ${automation.fdci.haltReason}` : ""}</p>
                <p className="dt-admin-meta">Checkpoint: revisión {formatNumber(automation.fdci.checkpointRevision)} · ciclo {formatNumber(automation.fdci.checkpointCycle)} · estado {automation.fdci.lastCycleStatus || "sin registro"} · último ciclo completo {formatDate(automation.fdci.lastCompletedAt, "sin registro")}</p>
                <p className="dt-admin-meta">Cola pendiente: {automation.fdci.pendingQueue == null ? "No informada" : formatNumber(automation.fdci.pendingQueue)} · Último lease: {formatDate(automation.fdci.lastLeaseUntil, "sin registro")}. La ejecución automática usa cursor incremental, deduplicación por hash y cupo máximo de 2 publicaciones y 6 solicitudes por corrida.</p>
              </div>
              <StatusBadge tone={automation.fdci.controlStatus === "IDLE" ? "ok" : automation.fdci.controlStatus === "RUNNING" ? "info" : "neutral"}>{automation.fdci.controlStatus === "HALTED" ? "Detenido" : automation.fdci.controlStatus === "IDLE" ? "Habilitado" : automation.fdci.controlStatus === "RUNNING" ? "En ejecución" : "Sin verificar"}</StatusBadge>
            </div>}
          </div>
          <div className="dt-admin-inline-actions">
            <button type="button" className="dt-admin-btn dt-admin-btn-primary" disabled={!automation.manual.enabled || Boolean(busy) || Boolean(active)}
              title={automation.manual.reason || undefined} onClick={() => void runOperation("trigger_automation_sync", { automationId: automation.id, target: `automation:${automation.id}` }, automation.manual.confirmation)}>
              {busy === "trigger_automation_sync" ? <RefreshCw className="dt-admin-spin" aria-hidden="true" /> : null}{busy === "trigger_automation_sync" ? "Ejecutando…" : "Ejecutar sincronización manual"}
            </button>
            <button type="button" className="dt-admin-btn" disabled={!automation.retry.enabled || Boolean(busy) || Boolean(active)}
              title={automation.retry.reason || undefined} onClick={() => void runOperation("retry_automation", { automationId: automation.id, target: `automation:${automation.id}` }, `Se reintentará la última ejecución fallida de ${automation.name} con las mismas protecciones. ¿Continuar?`)}>
              {busy === "retry_automation" ? <RefreshCw className="dt-admin-spin" aria-hidden="true" /> : null}Reintentar fallo
            </button>
            <button type="button" className="dt-admin-btn" onClick={() => onNavigate(automation.targetSection)}>Abrir sección relacionada</button>
          </div>
          {!automation.manual.enabled && <p className="dt-admin-meta">Sincronización manual no disponible: {automation.manual.reason}</p>}
          {manualBusy ? null : automation.retry.reason && automation.lastRun && automation.lastRun.outcome !== "ok" && automation.manual.enabled && <p className="dt-admin-meta">Reintento no disponible: {automation.retry.reason}</p>}
          {automation.limitations.length > 0 && <AdvancedDetails title="Alcance y limitaciones de esta automatización">
            <ul className="dt-admin-plain-list">{automation.limitations.map((item) => <li key={item}>{item}</li>)}</ul>
            {automation.schedules.length > 0 && <div className="dt-admin-tags">{automation.schedules.map((schedule) => <span key={schedule.cron} className="dt-admin-tag">UTC: {schedule.cron}</span>)}</div>}
          </AdvancedDetails>}
        </AdminCard>;
      })}

      <AdminCard title="Notificaciones push · despacho y recuperación" description="Recupera únicamente entregas fallidas que pueden reprogramarse sin duplicar notificaciones."
        action={<StatusBadge tone={data.push.dispatchMode === "worker" ? "ok" : "warning"}>{MODE_LABELS[data.push.dispatchMode] || data.push.dispatchMode}</StatusBadge>}>
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row">
            <div>
              <p className="dt-admin-status-title">Programación del despacho</p>
              {data.push.schedule.length === 0 ? <p className="dt-admin-meta">Sin ejecución automática programada: el despacho está {data.push.dispatchMode === "disabled" ? "deshabilitado en la configuración vigente" : "delegado a un ejecutor externo sin programación verificada"}.</p>
              : data.push.schedule.map((schedule) => <p key={schedule.cron} className="dt-admin-meta">{schedule.label} · Próxima nominal: {data.push.nextRun?.tucuman || "no calculada"}</p>)}
            </div>
            <StatusBadge tone={data.push.dispatchMode === "worker" ? "ok" : "warning"}>{data.push.dispatchMode === "worker" ? "Worker activo" : "Requiere configuración"}</StatusBadge>
          </div>
          <div className="dt-admin-status-row">
            <div>
              <p className="dt-admin-status-title">Entregas fallidas</p>
              <p className="dt-admin-meta">{formatNumber(data.push.failed)} fallidas en total · {formatNumber(data.push.recoverable)} cumplen criterios de reintento seguro · {formatNumber(data.push.blocked)} bloqueadas por intentos agotados, respuesta ambigua o ya programadas.</p>
              <p className="dt-admin-meta">Criterio seguro: estado fallido con 1 o 2 intentos, sin aceptación ni envío registrado, sin próxima fecha asignada, rechazo HTTP definitivo 503/429 y sin otra fila de entrega para el mismo evento y destino. Se actualiza la misma fila con su clave única; nunca se inserta una notificación nueva.</p>
            </div>
          </div>
          {data.push.lastOperation && <div className="dt-admin-status-row">
            <div><p className="dt-admin-status-title">Última recuperación</p><p className="dt-admin-meta">{formatDate(data.push.lastOperation.completedAt || data.push.lastOperation.createdAt)} · {data.push.lastOperation.summary}</p></div>
            <StatusBadge tone={STATUS_TONES[data.push.lastOperation.status]}>{STATUS_LABELS[data.push.lastOperation.status]}</StatusBadge>
          </div>}
        </div>
        <div className="dt-admin-inline-actions">
          <button type="button" className="dt-admin-btn dt-admin-btn-primary" disabled={data.push.recoverable === 0 || Boolean(busy)}
            title={data.push.recoverable === 0 ? "No hay entregas fallidas que cumplan los criterios de reintento seguro." : undefined}
            onClick={() => void runOperation("recover_failed_push", { target: "notifications:push-recovery" }, "Se reprogramarán solo entregas fallidas que puede garantizarse que no duplicarán notificaciones (misma fila única, sin aceptación previa y rechazo definitivo). ¿Continuar?")}>
            {busy === "recover_failed_push" ? <RefreshCw className="dt-admin-spin" aria-hidden="true" /> : null}{busy === "recover_failed_push" ? "Recuperando…" : `Reintentar entregas seguras${data.push.recoverable > 0 ? ` (${data.push.recoverable})` : ""}`}
          </button>
          <button type="button" className="dt-admin-btn" onClick={() => onNavigate("notifications")}>Ver Notificaciones</button>
        </div>
        {data.push.recoverable === 0 && <p className="dt-admin-meta">No hay entregas que cumplan los criterios de reintento seguro en este momento.</p>}
      </AdminCard>

      <AdminCard title="Conectividad con fuentes externas" description="Comprobación desde el servidor sobre URLs públicas fijas y autorizadas. No descarga contenidos, no acepta URLs del navegador y no modifica datos."
        action={<button type="button" className="dt-admin-btn" disabled={Boolean(busy)} onClick={() => void runOperation("diagnose_connectivity", { target: "connectivity" })}><RefreshCw className={busy === "diagnose_connectivity" ? "dt-admin-spin" : ""} aria-hidden="true" />{busy === "diagnose_connectivity" ? "Diagnosticando…" : "Ejecutar comprobación"}</button>}>
        {!latestConnectivity ? <EmptyState>Todavía no se ejecutó una comprobación de conectividad desde Administración.</EmptyState> : <>
          <p className="dt-admin-meta">Última comprobación: {formatDate(latestConnectivity.operation.completedAt || latestConnectivity.operation.createdAt)} · {latestConnectivity.checks.filter((check) => check.reachable).length} de {latestConnectivity.checks.length} fuentes respondieron correctamente.</p>
          <div className="dt-admin-list">
            {latestConnectivity.checks.map((check) => <article key={check.id} className="dt-admin-row-card dt-admin-row-compact">
              <div className="dt-admin-row-title-line">
                <h3>{check.label}</h3>
                <StatusBadge tone={check.reachable ? "ok" : "danger"}>{check.reachable ? "Responde" : "Sin respuesta"}</StatusBadge>
              </div>
              <p className="dt-admin-meta">{check.host} · {check.statusCode ? `HTTP ${check.statusCode}` : check.errorType || "sin código"} · {formatNumber(check.latencyMs)} ms</p>
            </article>)}
          </div>
          <p className="dt-admin-meta">Los resultados de esta comprobación se integran al Centro de incidencias cuando una fuente no responde correctamente y al historial administrativo.</p>
        </>}
      </AdminCard>

      <AdminCard title="Historial de automatizaciones" description="Ejecuciones manuales, reintentos, recuperaciones y diagnósticos con resultado verificable.">
        {data.operations.length === 0 ? <EmptyState>Todavía no hay operaciones de automatización registradas.</EmptyState> : <div className="dt-admin-list">
          {data.operations.slice(0, 15).map((operation) => {
            const counts = countsOrNull(operation.result);
            const progress = typeof operation.result.progress === "number" ? operation.result.progress : null;
            const workflowUrl = safeWorkflowUrl(operation.result.workflowUrl);
            return <article key={operation.id} className="dt-admin-row-card dt-admin-row-compact">
              <div className="dt-admin-row-title-line">
                <h3>{KIND_LABELS[operation.kind] || operation.kind}</h3>
                <StatusBadge tone={STATUS_TONES[operation.status]}>{STATUS_LABELS[operation.status]}</StatusBadge>
                {operation.resolved && <StatusBadge tone="ok">Resolvió incidencia</StatusBadge>}
                {operation.result.mode === "local_synthetic" && <StatusBadge tone="info">Sintética local</StatusBadge>}
              </div>
              <p>{operation.summary}</p>
              <p className="dt-admin-meta">{formatDate(operation.completedAt || operation.createdAt)} · {operation.actorName}{operation.result.phase ? ` · Fase: ${PHASE_LABELS[String(operation.result.phase)] || String(operation.result.phase)}` : ""}</p>
              {counts && <CountChips counts={counts} />}
              {progress != null && operation.status === "running" && <ProgressBar percent={progress} />}
              {workflowUrl && <a className="dt-admin-source-link" href={workflowUrl} target="_blank" rel="noreferrer">Abrir ejecución en GitHub Actions<ExternalLink aria-hidden="true" /></a>}
              <AdvancedDetails title="Ver resultado técnico"><pre className="dt-admin-pre">{JSON.stringify(operation.result, null, 2)}</pre></AdvancedDetails>
            </article>;
          })}
        </div>}
      </AdminCard>
      <Callout tone="info" title="Controles operativos">Las operaciones requieren autorización administrativa, confirmación, idempotencia y quedan auditadas. Un índice único en la base evita dos ejecuciones simultáneas de la misma automatización desde Administración; los workflows de GitHub conservan además su propio grupo de concurrencia y protección de entorno. No se permite ejecutar comandos, código ni consultas arbitrarias. Las intervenciones que requieren reprogramación se documentan mediante el informe técnico del Centro de incidencias.</Callout>
    </>}
  </>;
}
