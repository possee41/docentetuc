"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, RefreshCw } from "lucide-react";
import { nextThemeChange, parseThemePreference, resolveTheme, THEME_STORAGE_KEY, type ResolvedTheme, type ThemePreference } from "@/lib/theme";

export type Tone = "ok" | "warning" | "danger" | "info" | "neutral";

export const formatDate = (value: string | number | null | undefined, fallback = "No disponible") => {
  if (value == null || value === "") return fallback;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("es-AR", { dateStyle: "medium", timeStyle: "short" }) : fallback;
};

export const formatDay = (value: string | null | undefined, fallback = "No informado") => {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString("es-AR", { dateStyle: "medium" }) : fallback;
};

export const formatNumber = (value: number | null | undefined) => typeof value === "number" && Number.isFinite(value)
  ? value.toLocaleString("es-AR") : "No disponible";

export const formatBytes = (value: number) => {
  if (!Number.isFinite(value) || value < 0) return "No disponible";
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toLocaleString("es-AR", { maximumFractionDigits: 1 })} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toLocaleString("es-AR", { maximumFractionDigits: 1 })} MB`;
  return `${(value / 1024 ** 3).toLocaleString("es-AR", { maximumFractionDigits: 2 })} GB`;
};

export const safeHttpsUrl = (value: string | null | undefined) => {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
};

export const STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Vigente", UPCOMING: "Próximo", CLOSED: "Cerrado", EXPIRED: "Vencido",
  REMOVED_FROM_SOURCE: "Retirado de la fuente", UNKNOWN: "Sin confirmar",
  operational: "Operativa", attention: "Requiere atención", unknown: "Sin verificación",
  success: "Correcta", failed: "Con error", pending: "Pendiente", sent: "Aceptada", skipped: "Omitida",
  candidate: "Candidata", approved: "Aprobada", published: "Publicada", rejected: "Rechazada", archived: "Archivada",
  open: "Abierto", reviewed: "Revisado", dismissed: "Descartado",
};

export const statusLabel = (value: string | null | undefined) => {
  if (!value) return "Sin datos";
  return STATUS_LABELS[value] || STATUS_LABELS[value.toLowerCase()] || value;
};

export const statusTone = (value: string | null | undefined): Tone => {
  const normalized = (value || "").toLowerCase();
  if (["ok", "operational", "active", "success", "sent", "published", "approved"].includes(normalized)) return "ok";
  if (["partial", "upcoming", "candidate", "pending", "attention", "skipped"].includes(normalized)) return "warning";
  if (["failed", "error", "rejected", "removed_from_source", "blocked"].includes(normalized)) return "danger";
  return "neutral";
};

export function useAdminTheme() {
  const [preference, setPreference] = useState<ThemePreference>("auto");
  const [resolved, setResolved] = useState<ResolvedTheme>("light");

  const apply = useCallback((next: ThemePreference) => {
    const theme = resolveTheme(next);
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    setResolved(theme);
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      const stored = parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
      setPreference(stored);
      apply(stored);
    });
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const stored = parseThemePreference(event.newValue);
      setPreference(stored);
      apply(stored);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [apply]);

  useEffect(() => {
    queueMicrotask(() => apply(preference));
    if (preference !== "auto") return;
    const now = new Date();
    const delay = Math.max(1000, nextThemeChange(now).getTime() - now.getTime());
    const timer = window.setTimeout(() => queueMicrotask(() => apply("auto")), Math.min(delay, 2_147_000_000));
    return () => window.clearTimeout(timer);
  }, [preference, apply]);

  const change = useCallback((next: ThemePreference) => {
    try { window.localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* almacenamiento no disponible */ }
    setPreference(next);
    apply(next);
  }, [apply]);

  return { preference, resolved, change };
}

export function useAdminSection<T>(section: string, params?: URLSearchParams | string, enabled = true) {
  const query = typeof params === "string" ? params : params?.toString() || "";
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  const key = `${section}?${query}`;

  const reload = useCallback(async () => {
    if (!enabled) return;
    const current = ++requestId.current;
    setLoading(true); setError("");
    try {
      const response = await fetch(`/api/admin/data?section=${encodeURIComponent(section)}${query ? `&${query}` : ""}`, {
        credentials: "same-origin", cache: "no-store",
      });
      if (!response.ok) throw new Error(response.status === 401 || response.status === 403
        ? "Tu cuenta no tiene acceso administrativo." : "No se pudo cargar la sección. Intentá nuevamente.");
      const payload = await response.json() as T;
      if (current === requestId.current) setData(payload);
    } catch (reason) {
      if (current === requestId.current) setError(reason instanceof Error ? reason.message : "No se pudo cargar la sección.");
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [section, query, enabled]);

  useEffect(() => {
    if (!enabled) return;
    queueMicrotask(() => { void reload(); });
    return () => { requestId.current += 1; };
  }, [reload, enabled, key]);

  return { data, loading, error, reload };
}

export function createOperationKey() {
  try {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return `op-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  } catch {
    return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
  }
}

export function usePersistentState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(initial);
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    queueMicrotask(() => {
      try {
        const raw = window.sessionStorage.getItem(`dt-admin:${key}`);
        if (raw !== null) setValue(JSON.parse(raw) as T);
      } catch { /* sessionStorage no disponible */ }
      setRestored(true);
    });
  }, [key]);
  useEffect(() => {
    if (!restored) return;
    try { window.sessionStorage.setItem(`dt-admin:${key}`, JSON.stringify(value)); } catch { /* sin persistencia */ }
  }, [key, value, restored]);
  return [value, setValue, restored] as const;
}

export function QuickDiagnosticButton({ onDone, label = "Ejecutar diagnóstico" }: { onDone?: () => void; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [tone, setTone] = useState<Tone>("info");
  const run = async () => {
    if (busy) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/admin/operations", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_diagnostics", idempotencyKey: createOperationKey(), target: "diagnostico" }),
      });
      const data = await response.json().catch(() => ({})) as { operation?: { summary?: string; status?: string }; error?: string };
      if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "No se pudo ejecutar el diagnóstico.");
      setMessage(data.operation?.summary || "Diagnóstico completado.");
      setTone(data.operation?.status === "success" ? "ok" : data.operation?.status === "failed" ? "danger" : "warning");
      onDone?.();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "No se pudo ejecutar el diagnóstico.");
      setTone("danger");
    } finally { setBusy(false); }
  };
  return <div className="dt-admin-quick-op">
    <button type="button" className="dt-admin-btn" onClick={() => void run()} disabled={busy}>
      <RefreshCw className={busy ? "dt-admin-spin" : ""} aria-hidden="true" />{busy ? "Diagnosticando…" : label}
    </button>
    {message && <span role="status" className={`dt-admin-quick-msg dt-admin-quick-msg-${tone}`}>{message}</span>}
  </div>;
}

export function SectionHeader({ title, description, generatedAt, loading, onRefresh, children }: {
  title: string; description: string; generatedAt?: string | null; loading?: boolean; onRefresh?: () => void; children?: ReactNode;
}) {
  return <header className="dt-admin-section-header">
    <div className="dt-admin-section-heading">
      <p className="dt-admin-eyebrow">Administración</p>
      <h1>{title}</h1>
      <p className="dt-admin-lead">{description}</p>
      {generatedAt && <p className="dt-admin-meta">Datos consultados: {formatDate(generatedAt)}</p>}
    </div>
    {(onRefresh || children) && <div className="dt-admin-header-actions">
      {children}
      {onRefresh && <button type="button" className="dt-admin-btn" onClick={onRefresh} disabled={loading}>
        <RefreshCw className={loading ? "dt-admin-spin" : ""} aria-hidden="true" />Actualizar
      </button>}
    </div>}
  </header>;
}

export function AdminCard({ title, description, action, children, className = "" }: {
  title?: string; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string;
}) {
  return <section className={`dt-admin-card ${className}`}>
    {(title || action) && <div className="dt-admin-card-head">
      <div>{title && <h2>{title}</h2>}{description && <p className="dt-admin-card-desc">{description}</p>}</div>
      {action && <div className="dt-admin-card-action">{action}</div>}
    </div>}
    {children}
  </section>;
}

export function StatusBadge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`dt-admin-badge dt-admin-badge-${tone}`}>{children}</span>;
}

export function Metric({ label, value, hint, tone = "neutral" }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone }) {
  const textual = typeof value === "string" && !/^[\d.,%\s-]+$/.test(value);
  return <div className={`dt-admin-metric dt-admin-metric-${tone}${textual ? " dt-admin-metric-textual" : ""}`}>
    <p className="dt-admin-metric-label">{label}</p>
    <p className="dt-admin-metric-value">{value}</p>
    {hint && <p className="dt-admin-metric-hint">{hint}</p>}
  </div>;
}

export function Callout({ tone = "info", title, children }: { tone?: Tone; title?: string; children: ReactNode }) {
  const Icon = tone === "ok" ? CheckCircle2 : tone === "warning" || tone === "danger" ? AlertTriangle : Info;
  return <div className={`dt-admin-callout dt-admin-callout-${tone}`} role={tone === "danger" ? "alert" : undefined}>
    <Icon aria-hidden="true" />
    <div>{title && <strong>{title}</strong>}<div>{children}</div></div>
  </div>;
}

export function ErrorMessage({ message }: { message: string }) {
  if (!message) return null;
  return <Callout tone="danger">{message}</Callout>;
}

export function LoadingMessage({ label = "Cargando información…" }: { label?: string }) {
  return <p className="dt-admin-loading" role="status">{label}</p>;
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="dt-admin-empty">{children}</p>;
}

export function AdvancedDetails({ title = "Diagnóstico avanzado", children }: { title?: string; children: ReactNode }) {
  return <details className="dt-admin-details">
    <summary>{title}</summary>
    <div className="dt-admin-details-body">{children}</div>
  </details>;
}

export function Pagination({ page, hasMore, onChange, disabled }: { page: number; hasMore: boolean; onChange: (next: number) => void; disabled?: boolean }) {
  return <div className="dt-admin-pagination">
    <button type="button" className="dt-admin-btn" disabled={disabled || page <= 0} onClick={() => onChange(page - 1)}>Anterior</button>
    <span>Página {page + 1}</span>
    <button type="button" className="dt-admin-btn" disabled={disabled || !hasMore} onClick={() => onChange(page + 1)}>Siguiente</button>
  </div>;
}

export function ProgressBar({ percent }: { percent: number }) {
  const width = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0));
  const tone = width >= 90 ? "danger" : width >= 75 ? "warning" : "ok";
  return <div className="dt-admin-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(width)}>
    <span className={`dt-admin-progress-fill dt-admin-progress-${tone}`} style={{ width: `${width}%` }} />
  </div>;
}

export function ActivityList({ items }: { items: { area: string; actionLabel: string; actor: string; createdAt: string | null }[] }) {
  if (items.length === 0) return <EmptyState>Todavía no hay actividad administrativa registrada.</EmptyState>;
  return <ul className="dt-admin-activity">
    {items.map((item, index) => <li key={`${item.createdAt}-${index}`}>
      <span className="dt-admin-activity-dot" aria-hidden="true" />
      <div>
        <p><strong>{item.actionLabel}</strong> · <span>{item.area}</span></p>
        <p className="dt-admin-meta">{item.actor} · {formatDate(item.createdAt)}</p>
      </div>
    </li>)}
  </ul>;
}
