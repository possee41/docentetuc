"use client";

import { StatusBadge, type Tone } from "@/components/admin/admin-ui";

type CheckStatus = "ok" | "warning" | "failed" | "not_verified" | "disabled";
type DiagnosticCheckView = { id: string; label: string; status: CheckStatus; detail: string };

const CHECK_LABELS: Record<string, string> = {
  ok: "Correcto",
  warning: "Requiere atención",
  failed: "Falla detectada",
  not_verified: "No verificado",
  disabled: "Deshabilitado",
};
const CHECK_TONES: Record<string, Tone> = {
  ok: "ok",
  warning: "warning",
  failed: "danger",
  not_verified: "neutral",
  disabled: "neutral",
};
const PHASE_LABELS: Record<string, string> = {
  dispatched: "Despachada · esperando ejecución",
  queued: "En cola",
  in_progress: "En ejecución",
  completed: "Completada",
  failed: "Fallida",
  blocked: "No ejecutada",
  completed_with_warnings: "Completada con advertencias",
};
const MODE_LABELS: Record<string, string> = {
  local_synthetic: "Sintética local",
  github: "GitHub Actions",
};

function safeChecks(value: unknown): DiagnosticCheckView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const raw = item as Record<string, unknown>;
    if (typeof raw.id !== "string" || typeof raw.label !== "string" || typeof raw.detail !== "string") return [];
    const status = ["ok", "warning", "failed", "not_verified", "disabled"].includes(String(raw.status))
      ? String(raw.status) as CheckStatus : "not_verified";
    return [{ id: raw.id, label: raw.label, status, detail: raw.detail }];
  });
}

function safeSource(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const health = raw.health && typeof raw.health === "object" && !Array.isArray(raw.health)
    ? raw.health as Record<string, unknown> : null;
  return {
    label: typeof raw.label === "string" ? raw.label : "Fuente",
    lifecycle: typeof raw.lifecycle === "string" ? raw.lifecycle : "",
    healthLabel: typeof health?.label === "string" ? health.label : "",
    pendingNote: typeof raw.pendingNote === "string" ? raw.pendingNote : "",
  };
}

function readableLines(result: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const counts = result.counts && typeof result.counts === "object" && !Array.isArray(result.counts)
    ? result.counts as Record<string, unknown> : null;
  if (counts) {
    const value = (key: string) => typeof counts[key] === "number" ? String(counts[key]) : "no informado";
    lines.push(`Nuevas: ${value("new")} · Actualizadas: ${value("updated")} · Rechazadas: ${value("rejected")} · Duplicadas: ${value("duplicates")}${counts.published !== undefined ? ` · Publicadas: ${value("published")}` : ""}`);
  }
  if (typeof result.recovered === "number") {
    const parts = [`Entregas o bloqueos recuperados: ${result.recovered}`];
    if (typeof result.failedBefore === "number") parts.push(`Fallidas antes: ${result.failedBefore}`);
    if (typeof result.remainingFailed === "number") parts.push(`Fallidas restantes: ${result.remainingFailed}`);
    if (typeof result.blocked === "number") parts.push(`Bloqueadas: ${result.blocked}`);
    if (typeof result.duplicateRowsCreated === "number") parts.push(`Filas nuevas informadas: ${result.duplicateRowsCreated}`);
    lines.push(parts.join(" · "));
  }
  if (typeof result.published === "number") {
    const parts = [`Publicadas: ${result.published}`];
    if (typeof result.examined === "number") parts.push(`Examinadas: ${result.examined}`);
    if (typeof result.remainingCandidates === "number") parts.push(`Candidatas restantes: ${result.remainingCandidates}`);
    lines.push(parts.join(" · "));
  }
  if (typeof result.enabled === "boolean") {
    lines.push(`Publicación automática de Noticias: ${result.enabled ? "Activada" : "Desactivada"}${result.changed === false ? " (sin cambios)" : ""}`);
  }
  if (typeof result.mode === "string" || typeof result.phase === "string") {
    const parts: string[] = [];
    if (typeof result.mode === "string") parts.push(`Modo: ${MODE_LABELS[result.mode] || result.mode}`);
    if (typeof result.phase === "string") parts.push(`Fase: ${PHASE_LABELS[result.phase] || result.phase}`);
    if (typeof result.progress === "number") parts.push(`Progreso: ${Math.round(result.progress)} %`);
    if (parts.length) lines.push(parts.join(" · "));
  }
  if (typeof result.errorCode === "string") lines.push(`Código controlado: ${result.errorCode}`);
  if (typeof result.dispatchMode === "string") {
    const mode = result.dispatchMode === "worker" ? "Worker activo" : result.dispatchMode === "disabled" ? "Despacho deshabilitado" : result.dispatchMode;
    lines.push(`Modo de despacho push: ${mode}`);
  }
  return lines;
}

export function OperationResultSummary({ result }: { result: Record<string, unknown> }) {
  const checks = safeChecks(result.checks);
  const source = safeSource(result.source);
  if (checks.length > 0) {
    return <div className="dt-admin-result-summary">
      {source && <p className="dt-admin-meta">Diagnóstico específico de {source.label}{source.healthLabel ? ` · ${source.healthLabel}` : ""}{source.pendingNote ? ` · ${source.pendingNote}` : ""}</p>}
      <div className="dt-admin-status-list">
        {checks.map((check) => <div key={check.id} className="dt-admin-status-row">
          <div>
            <p className="dt-admin-status-title">{check.label}</p>
            <p className="dt-admin-meta">{check.detail}</p>
          </div>
          <StatusBadge tone={CHECK_TONES[check.status] || "neutral"}>{CHECK_LABELS[check.status] || "Revisado"}</StatusBadge>
        </div>)}
      </div>
    </div>;
  }
  const lines = readableLines(result);
  if (!lines.length) return <p className="dt-admin-meta">La operación terminó correctamente y quedó registrada en el historial auditado.</p>;
  return <ul className="dt-admin-plain-list dt-admin-result-summary">{lines.map((line) => <li key={line}>{line}</li>)}</ul>;
}
