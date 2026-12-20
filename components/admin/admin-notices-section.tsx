"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { AdminNotice } from "@/lib/admin-notices";
import { AdminCard, Callout, EmptyState, ErrorMessage, formatDate, LoadingMessage, safeHttpsUrl, SectionHeader, StatusBadge } from "@/components/admin/admin-ui";

type NoticeForm = { id?: string; title: string; body: string; priority: AdminNotice["priority"]; startsAt: string; endsAt: string; url: string; active: boolean };
const emptyNotice = (): NoticeForm => ({ title: "", body: "", priority: "normal", startsAt: "", endsAt: "", url: "", active: false });
const localDate = (value: string | null) => {
  if (!value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "";
};
const PRIORITY_LABELS: Record<AdminNotice["priority"], string> = { normal: "Normal", importante: "Importante", urgente: "Urgente" };

export function AdminNoticesSection() {
  const [notices, setNotices] = useState<AdminNotice[] | null>(null);
  const [form, setForm] = useState<NoticeForm>(emptyNotice);
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [error, setError] = useState(""), [noticeText, setNoticeText] = useState("");
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const current = ++requestId.current;
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/admin/notices", { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "Tu cuenta no tiene acceso administrativo." : "No se pudieron cargar los avisos.");
      const data = await response.json() as AdminNotice[];
      if (current === requestId.current) setNotices(data);
    } catch (reason) {
      if (current === requestId.current) setError(reason instanceof Error ? reason.message : "No se pudieron cargar los avisos.");
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => { void load(); });
    return () => { requestId.current += 1; };
  }, [load]);

  const edit = (notice: AdminNotice) => {
    setNoticeText("");
    setForm({
      id: notice.id, title: notice.title, body: notice.body, priority: notice.priority,
      startsAt: localDate(notice.startsAt), endsAt: localDate(notice.endsAt), url: notice.url || "", active: notice.active,
    });
  };

  const save = async (next: NoticeForm) => {
    setSaving(true); setError(""); setNoticeText("");
    try {
      const response = await fetch("/api/admin/notices", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...next,
          startsAt: next.startsAt ? new Date(next.startsAt).toISOString() : null,
          endsAt: next.endsAt ? new Date(next.endsAt).toISOString() : null,
          url: next.url || null,
        }),
      });
      if (!response.ok) throw new Error("No se pudo guardar el aviso. Revisá los datos y las fechas.");
      setNoticeText(next.id ? "Aviso actualizado." : "Aviso creado.");
      setForm(emptyNotice());
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo guardar el aviso.");
    } finally { setSaving(false); }
  };

  return <>
    <SectionHeader title="Avisos de Inicio" description="Avisos importantes que se muestran en la pantalla de inicio de DocenteTuc. Podés crearlos, editarlos, programarlos y activarlos o desactivarlos." loading={loading && !notices} onRefresh={() => void load()} />
    <ErrorMessage message={error} />
    {noticeText && <Callout tone="ok">{noticeText}</Callout>}
    <div className="dt-admin-layout-admin-forms">
      <AdminCard title={form.id ? "Editar aviso" : "Nuevo aviso"} description="Los avisos no se eliminan: se desactivan para conservar la auditoría.">
        <form className="dt-admin-form" onSubmit={(event) => { event.preventDefault(); void save(form); }}>
          <label>Título<input required maxLength={140} className="dt-admin-input" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} /></label>
          <label>Prioridad<select className="dt-admin-input" value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value as NoticeForm["priority"] })}>
            <option value="normal">Normal</option><option value="importante">Importante</option><option value="urgente">Urgente</option>
          </select></label>
          <label className="dt-admin-form-wide">Texto<textarea required maxLength={2000} rows={4} className="dt-admin-input" value={form.body} onChange={(event) => setForm({ ...form, body: event.target.value })} /></label>
          <label>Inicio (opcional)<input type="datetime-local" className="dt-admin-input" value={form.startsAt} onChange={(event) => setForm({ ...form, startsAt: event.target.value })} /></label>
          <label>Fin (opcional)<input type="datetime-local" className="dt-admin-input" value={form.endsAt} onChange={(event) => setForm({ ...form, endsAt: event.target.value })} /></label>
          <label className="dt-admin-form-wide">Enlace HTTPS (opcional)<input type="url" className="dt-admin-input" value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} placeholder="https://" /></label>
          <label className="dt-admin-checkbox dt-admin-form-wide"><input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} />Activo</label>
          <div className="dt-admin-form-actions dt-admin-form-wide">
            <button disabled={saving} className="dt-admin-btn dt-admin-btn-primary">{saving ? "Guardando…" : "Guardar aviso"}</button>
            {form.id && <button type="button" className="dt-admin-btn" disabled={saving} onClick={() => setForm(emptyNotice())}>Cancelar edición</button>}
          </div>
        </form>
      </AdminCard>
      <AdminCard title="Avisos registrados" description="Estado y vigencia de cada aviso.">
        {loading && !notices && <LoadingMessage label="Cargando avisos…" />}
        {notices && notices.length === 0 && <EmptyState>Todavía no hay avisos registrados.</EmptyState>}
        {notices && notices.length > 0 && <div className="dt-admin-list">
          {notices.map((notice) => {
            const url = safeHttpsUrl(notice.url);
            return <article key={notice.id} className="dt-admin-row-card">
              <div className="dt-admin-row-main">
                <div className="dt-admin-row-title-line"><h3>{notice.title}</h3>
                  <StatusBadge tone={notice.active ? "ok" : "neutral"}>{notice.active ? "Activo" : "Inactivo"}</StatusBadge>
                  <StatusBadge tone={notice.priority === "urgente" ? "danger" : notice.priority === "importante" ? "warning" : "neutral"}>{PRIORITY_LABELS[notice.priority] || notice.priority}</StatusBadge>
                </div>
                <p className="dt-admin-preline">{notice.body}</p>
                <p className="dt-admin-meta">Vigencia: {formatDate(notice.startsAt, "sin inicio definido")} → {formatDate(notice.endsAt, "sin fin definido")}</p>
                {url && <a className="dt-admin-source-link" href={url} target="_blank" rel="noreferrer">Abrir enlace del aviso<ExternalLink aria-hidden="true" /></a>}
                <div className="dt-admin-row-actions">
                  <button type="button" className="dt-admin-btn" onClick={() => edit(notice)}>Editar</button>
                  <button type="button" className="dt-admin-btn" disabled={saving} onClick={() => void save({
                    id: notice.id, title: notice.title, body: notice.body, priority: notice.priority,
                    startsAt: localDate(notice.startsAt), endsAt: localDate(notice.endsAt), url: notice.url || "", active: !notice.active,
                  })}>{notice.active ? "Desactivar" : "Activar"}</button>
                </div>
              </div>
            </article>;
          })}
        </div>}
      </AdminCard>
    </div>
  </>;
}
