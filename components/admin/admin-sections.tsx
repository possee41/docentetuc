"use client";

import { useEffect } from "react";
import { ArrowRight, ExternalLink, Search, ShieldCheck } from "lucide-react";
import { OPERATIONAL_CONDITION_LABELS, type OperationalStatus } from "@/lib/operational-status";
import {
  ActivityList, AdminCard, AdvancedDetails, Callout, EmptyState, ErrorMessage, formatBytes, formatDate, formatDay, formatNumber,
  LoadingMessage, Metric, Pagination, ProgressBar, QuickDiagnosticButton, safeHttpsUrl, SectionHeader, StatusBadge, statusLabel, statusTone,
  useAdminSection, usePersistentState, type Tone,
} from "@/components/admin/admin-ui";

export type Navigate = (section: string) => void;

type SourceState = "operational" | "degraded" | "disabled" | "unknown";
type SourceRow = {
  source: string; label: string; status: string; lifecycle?: string;
  health: { state: SourceState; label: string; reason: string; subtype?: string };
  pendingNote?: string;
  lastAttemptAt: string | null; lastSuccessfulSyncAt: string | null; syncedAt: string | null; itemCount: number | null;
  errorCode: string | null;
  operational?: OperationalStatus;
};
type Activity = { area: string; actionLabel: string; actor: string; createdAt: string | null };
type ResourceMetric = { key: string; label: string; unit: string; used: number; limit: number; remaining: number; percent: number };
type ResourceUsage = {
  available: boolean; source: string; checkedAt: string; plan: string | null; freeTier: boolean | null; overages: boolean | null;
  reason: string | null; message: string; metrics: ResourceMetric[];
};
type Task = { id: string; label: string; count: number; detail: string; section: string; tone: string };

type OverviewData = {
  generatedAt: string;
  counts: {
    users: number; activeSessions: number; profiles: number; linkedInstallations: number; publicProfiles: number;
    communityPosts: number; communityComments: number; openReports: number; pendingPreModeration: number;
    newsPublished: number; newsCandidates: number; newsApproved: number; newsRejected: number; newsArchived: number;
    activeNotices: number; pushSubscriptionsActive: number; savedPublications: number; manualEvents: number;
    personalizedProfiles: number; automaticProfiles: number;
  };
  opportunities: { total: number; sime: { total: number; active: number; toReview: number }; acts: { total: number; current: number };
    calls: { total: number; active: number }; padrones: { total: number }; comunicados: { total: number };
    boardsOther: { total: number }; pendingClassification: { total: number } };
  trainings: { total: number; active: number; unknown: number; closed: number; platforms: { source: string; label: string; total: number; active: number; closed: number }[] };
  sources: { rows: SourceRow[]; operational: number; degraded: number; disabled: number; unknown: number; attention: number };
  services: {
    publicCatalog: { status: string; detail: string };
    news: { status: string; lastAttemptAt: string | null; lastSuccessfulAt: string | null; pendingCandidates: number; autoPublishEnabled: boolean; policyVersion: string };
    notifications: { status: string; mode: string; workerDispatchEnabled: boolean; deliveries: Record<string, number>; lastAcceptedAt: string | null; lastAttemptAt: string | null; recentErrorCodes: string[] };
    ai: { configured: boolean; provider: string; model: string };
    dataAuthority: { publicCatalog: string; auth: string };
  };
  tasks: Task[]; recent: Activity[]; resources: ResourceUsage;
};

const MODE_LABELS: Record<string, string> = { worker: "Worker de DocenteTuc", external: "Ejecutor externo", disabled: "Deshabilitado" };
const SOURCE_STATE_LABELS: Record<SourceState, string> = { operational: "Operativo", degraded: "Degradado", disabled: "Deshabilitado", unknown: "No verificado" };
const SOURCE_STATE_TONES: Record<SourceState, Tone> = { operational: "ok", degraded: "warning", disabled: "neutral", unknown: "neutral" };
const OPERATIONAL_CONDITION_TONES: Record<string, Tone> = {
  ok: "ok", expected_partial: "info", external_error: "warning", internal_error: "danger", unknown: "neutral", not_applicable: "neutral",
};
const operationalConditionLabel = (operational?: OperationalStatus) =>
  operational ? OPERATIONAL_CONDITION_LABELS[operational.condition] || operational.condition : "";
const operationalPendingText = (operational: OperationalStatus) =>
  operational.pendingCount == null
    ? `No disponible (${operational.pendingSource})`
    : `${formatNumber(operational.pendingCount)} ${operational.pendingLabel} (${operational.pendingSource})`;
const LIFECYCLE_LABELS: Record<string, string> = { active: "Proceso activo", legacy: "Registro histórico", static: "Contenido estático", manual: "Manual deshabilitado" };
const serviceStateLabel = (status: string) => status === "operational" ? "Operativo" : status === "degraded" ? "Degradado" : status === "disabled" ? "Deshabilitado" : "No verificado";
const serviceStateTone = (status: string): Tone => status === "operational" ? "ok" : status === "degraded" ? "warning" : "neutral";
const ACTIVITY_SECTIONS: Record<string, string> = {
  news: "news", "news-candidates": "news", "news-unknown": "news", "community-reports": "community", "community-pre": "community",
  sources: "sources", push: "notifications", notifications: "notifications",
};

export function OverviewSection({ onNavigate }: { onNavigate: Navigate }) {
  const { data, loading, error, reload } = useAdminSection<OverviewData>("overview");
  if (loading && !data) return <><SectionHeader title="Resumen general" description="Estado operativo y tareas pendientes de DocenteTuc." loading={loading} /><LoadingMessage /></>;
  if (error && !data) return <><SectionHeader title="Resumen general" description="Estado operativo y tareas pendientes de DocenteTuc." /><ErrorMessage message={error} /></>;
  if (!data) return null;
  const pendingTasks = data.tasks.filter((task) => task.count > 0);
  const activeOpportunities = data.opportunities.sime.active + data.opportunities.acts.current + data.opportunities.calls.active;
  const deliveries = data.services.notifications.deliveries;
  const notificationStatus = data.services.notifications.status || (data.services.notifications.mode === "disabled" ? "disabled" : "operational");
  return <>
    <SectionHeader title="Resumen general" description="Estado operativo, tareas pendientes y actividad reciente en un solo lugar." generatedAt={data.generatedAt} loading={loading} onRefresh={() => void reload()}>
      <button type="button" className="dt-admin-btn dt-admin-btn-primary" onClick={() => onNavigate("incidents")}>Abrir centro de incidencias</button>
    </SectionHeader>

    <div className="dt-admin-metrics dt-admin-metrics-6">
      <Metric label="Cuentas registradas" value={formatNumber(data.counts.users)} hint={`${formatNumber(data.counts.activeSessions)} con sesión no vencida · no equivale a usuarios activos`} />
      <Metric label="Perfiles creados" value={formatNumber(data.counts.profiles)} hint={`${formatNumber(data.counts.personalizedProfiles)} personalizados · ${formatNumber(data.counts.automaticProfiles)} automáticos · ${formatNumber(data.counts.publicProfiles)} públicos`} />
      <Metric label="Oportunidades vigentes" value={formatNumber(activeOpportunities)} hint={`${formatNumber(data.opportunities.sime.total + data.opportunities.acts.total + data.opportunities.calls.total)} documentos de SIME, actos y llamados`} tone={activeOpportunities > 0 ? "ok" : "neutral"} />
      <Metric label="Capacitaciones vigentes" value={formatNumber(data.trainings.active)} hint={`${formatNumber(data.trainings.total)} registradas · ${formatNumber(data.trainings.unknown)} sin fecha confirmada`} />
      <Metric label="Noticias publicadas" value={formatNumber(data.counts.newsPublished)} hint={`${formatNumber(data.counts.newsCandidates)} candidatas · ${formatNumber(data.counts.newsApproved)} aprobadas sin publicar`} />
      <Metric label="Suscripciones push activas" value={formatNumber(data.counts.pushSubscriptionsActive)} hint={`${formatNumber(data.counts.activeNotices)} avisos activos en Inicio`} />
    </div>

    <div className="dt-admin-layout-2">
      <AdminCard title="Tareas que requieren atención" description={pendingTasks.length === 0 ? "No hay tareas pendientes registradas en las áreas revisadas." : `${pendingTasks.length} ${pendingTasks.length === 1 ? "área requiere" : "áreas requieren"} revisión.`}>
        <div className="dt-admin-tasks">
          {data.tasks.map((task) => <div key={task.id} className={`dt-admin-task ${task.count > 0 ? "is-pending" : ""}`}>
            <div>
              <p className="dt-admin-task-title">{task.label}</p>
              <p className="dt-admin-meta">{task.detail}</p>
            </div>
            <div className="dt-admin-task-side">
              <StatusBadge tone={task.count > 0 ? (task.tone === "danger" ? "danger" : "warning") : "ok"}>{task.count > 0 ? `${formatNumber(task.count)} pendiente${task.count === 1 ? "" : "s"}` : "Sin pendientes"}</StatusBadge>
              {task.count > 0 && <button type="button" className="dt-admin-link-btn" onClick={() => onNavigate(ACTIVITY_SECTIONS[task.section] || task.section)}>Revisar<ArrowRight aria-hidden="true" /></button>}
            </div>
          </div>)}
        </div>
      </AdminCard>

      <AdminCard title="Servicios y automatizaciones" description="Estado resumido de los componentes principales.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row">
            <div><p className="dt-admin-status-title">Catálogo público</p><p className="dt-admin-meta">{data.services.publicCatalog.detail}</p></div>
            <StatusBadge tone={serviceStateTone(data.services.publicCatalog.status)}>{serviceStateLabel(data.services.publicCatalog.status)}</StatusBadge>
          </div>
          <div className="dt-admin-status-row">
            <div><p className="dt-admin-status-title">Noticias y publicación automática</p><p className="dt-admin-meta">Última sincronización: {formatDate(data.services.news.lastSuccessfulAt || data.services.news.lastAttemptAt)} · Publicación automática {data.services.news.autoPublishEnabled ? "activada" : "desactivada"}</p></div>
            <button type="button" className="dt-admin-link-btn" onClick={() => onNavigate("news")}>Abrir<ArrowRight aria-hidden="true" /></button>
          </div>
          <div className="dt-admin-status-row">
            <div><p className="dt-admin-status-title">Notificaciones push</p><p className="dt-admin-meta">{MODE_LABELS[data.services.notifications.mode] || "Sin configurar"} · {formatNumber(deliveries.sent || 0)} aceptadas · {formatNumber(deliveries.failed || 0)} fallidas</p></div>
            <div className="dt-admin-inline-actions"><StatusBadge tone={serviceStateTone(notificationStatus)}>{serviceStateLabel(notificationStatus)}</StatusBadge><button type="button" className="dt-admin-link-btn" onClick={() => onNavigate("notifications")}>Ver<ArrowRight aria-hidden="true" /></button></div>
          </div>
          <div className="dt-admin-status-row">
            <div><p className="dt-admin-status-title">Asistente de IA</p><p className="dt-admin-meta">{data.services.ai.configured ? "Configurado para responder consultas" : "No configurado en este entorno"}</p></div>
            <StatusBadge tone={data.services.ai.configured ? "ok" : "neutral"}>{data.services.ai.configured ? "Disponible" : "Sin configurar"}</StatusBadge>
          </div>
          <div className="dt-admin-status-row">
            <div><p className="dt-admin-status-title">Autoridad de datos</p><p className="dt-admin-meta">Catálogo público: {data.services.dataAuthority.publicCatalog} · Autenticación: {data.services.dataAuthority.auth}</p></div>
            <button type="button" className="dt-admin-link-btn" onClick={() => onNavigate("infrastructure")}>Infraestructura<ArrowRight aria-hidden="true" /></button>
          </div>
        </div>
      </AdminCard>
    </div>

    <div className="dt-admin-layout-2">
      <AdminCard title="Fuentes oficiales" description={`${formatNumber(data.sources.operational)} operativas · ${formatNumber(data.sources.degraded)} degradadas · ${formatNumber(data.sources.disabled)} deshabilitadas · ${formatNumber(data.sources.unknown)} no verificadas`} action={<button type="button" className="dt-admin-link-btn" onClick={() => onNavigate("sources")}>Ver todas<ArrowRight aria-hidden="true" /></button>}>
        <div className="dt-admin-status-list">
          {data.sources.rows.map((row) => <div key={row.source} className="dt-admin-status-row">
            <div>
              <p className="dt-admin-status-title">{row.label} <span className="dt-admin-meta">· {LIFECYCLE_LABELS[row.lifecycle || "active"] || "Proceso activo"}</span></p>
              <p className="dt-admin-meta">{row.health.reason}{row.pendingNote ? ` · ${row.pendingNote}` : ""}</p>
            </div>
            <StatusBadge tone={SOURCE_STATE_TONES[row.health.state]}>{row.health.label || SOURCE_STATE_LABELS[row.health.state]}</StatusBadge>
          </div>)}
        </div>
      </AdminCard>

      <AdminCard title="Actividad reciente" description="Últimos movimientos registrados en Noticias, Avisos y Comunidad.">
        <ActivityList items={data.recent} />
      </AdminCard>
    </div>

    <AdminCard title="Consumo de Turso" description="Resumen del consumo verificado del plan gratuito." action={<button type="button" className="dt-admin-link-btn" onClick={() => onNavigate("infrastructure")}>Ver detalle<ArrowRight aria-hidden="true" /></button>}>
      {data.resources.available ? <div className="dt-admin-resource-grid">
        {data.resources.metrics.map((metric) => <div key={metric.key} className="dt-admin-resource">
          <div className="dt-admin-resource-head"><span>{metric.label}</span><strong>{Math.round(metric.percent)} %</strong></div>
          <ProgressBar percent={metric.percent} />
          <p className="dt-admin-meta">{formatNumber(metric.used)} de {formatNumber(metric.limit)} {metric.unit}</p>
        </div>)}
      </div> : <Callout tone="warning" title="Consumo no verificado en este entorno">{data.resources.message} Podés ver el detalle en Infraestructura y consumo.</Callout>}
    </AdminCard>
  </>;
}

type GrowthBucket = { total: number; automatic: number; personalized: number };
type GrowthData = {
  generatedAt: string;
  accounts: { total: number; admins: number; nonAdminAccounts: number; last7Days: number; last30Days: number;
    withGoogleAccount: number; withPrivateProfile: number; withPersonalizedProfile: number; withAutomaticProfile: number;
    withoutPrivateProfile: number; withPublicProfile: number; withLinkedInstallation: number };
  sessions: { totalRows: number; usersWithAnySession: number; nonExpiredRows: number;
    accountsWithNonExpiredSession: number; note: string };
  profiles: { total: number; personalized: number; automatic: number; withTrainingAlerts: number;
    buckets: { account: GrowthBucket; linkedSource: GrowthBucket; deviceWithCredential: GrowthBucket;
      deviceWithoutCredential: GrowthBucket; other: GrowthBucket } };
  installations: { linkedInstallations: number; linkedAccounts: number; linkedDevices: number;
    accountsWithMultipleLinks: number; installationCredentials: number; credentialsWithProfile: number;
    credentialsWithoutProfile: number; deviceProfilesWithoutCredential: number; note: string };
  push: { activeSubscriptions: number; totalSubscriptions: number; activeDevices: number; activeAccounts: number;
    activeDeviceProfiles: number; activeWithoutCredential: number;
    platform: { android: number; ios: number; desktop: number; unknown: number };
    dispatchMode: string; note: string };
  unavailable: { activity: Record<string, null>; reasons: { key: string; label: string; reason: string }[] };
  notes: string[];
};

export function GrowthSection() {
  const { data, loading, error, reload } = useAdminSection<GrowthData>("growth");
  if (loading && !data) return <><SectionHeader title="Estadísticas y crecimiento" description="Indicadores administrativos separados por cuentas, perfiles, instalaciones y suscripciones." loading={loading} /><LoadingMessage /></>;
  if (error && !data) return <><SectionHeader title="Estadísticas y crecimiento" description="Indicadores administrativos separados por cuentas, perfiles, instalaciones y suscripciones." /><ErrorMessage message={error} /></>;
  if (!data) return null;
  const linkedPercent = data.accounts.total > 0 ? Math.round((data.installations.linkedAccounts / data.accounts.total) * 100) : 0;
  const bucketLabels: [keyof GrowthData["profiles"]["buckets"], string][] = [
    ["account", "Cuenta registrada"],
    ["linkedSource", "Fuente de instalación vinculada (duplicado técnico)"],
    ["deviceWithCredential", "Dispositivo con credencial (sin vincular)"],
    ["deviceWithoutCredential", "Dispositivo histórico sin credencial"],
    ["other", "Otros"],
  ];
  const unavailableOrder = ["uniqueVisitors", "anonymousVisitors", "activeAccounts", "platform", "pushPeople"];
  const unavailableReasons = [...data.unavailable.reasons].sort((a, b) => unavailableOrder.indexOf(a.key) - unavailableOrder.indexOf(b.key));
  return <>
    <SectionHeader title="Estadísticas y crecimiento" description="Indicadores administrativos separados por cuentas registradas, perfiles, instalaciones y suscripciones. Solo lectura; las métricas sin fuente fiable se muestran como No disponible." generatedAt={data.generatedAt} loading={loading} onRefresh={() => void reload()} />
    <div className="dt-admin-metrics dt-admin-metrics-4">
      <Metric label="Cuentas registradas" value={formatNumber(data.accounts.total)} hint={`${formatNumber(data.accounts.nonAdminAccounts)} no administradoras · ${formatNumber(data.accounts.admins)} administración`} />
      <Metric label="Altas últimos 7 días" value={formatNumber(data.accounts.last7Days)} hint="Fechas mixtas normalizadas" />
      <Metric label="Altas últimos 30 días" value={formatNumber(data.accounts.last30Days)} hint="Fechas mixtas normalizadas" />
      <Metric label="Cuentas con sesión no vencida" value={formatNumber(data.sessions.accountsWithNonExpiredSession)} hint={`${formatNumber(data.sessions.nonExpiredRows)} sesiones · no equivale a usuarios activos`} tone="neutral" />
    </div>
    <div className="dt-admin-layout-2">
      <AdminCard title="Cuentas registradas" description="Cuentas de autenticación. Las cuentas no administradoras no se clasifican automáticamente como docentes.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Total de cuentas</p><p className="dt-admin-meta">Cuentas de autenticación con proveedor Google.</p></div><strong>{formatNumber(data.accounts.total)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Administración</p><p className="dt-admin-meta">Cuentas con rol administrativo.</p></div><strong>{formatNumber(data.accounts.admins)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Otras cuentas</p><p className="dt-admin-meta">Cuentas no administradoras; no se etiquetan automáticamente como docentes.</p></div><strong>{formatNumber(data.accounts.nonAdminAccounts)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Con cuenta Google</p><p className="dt-admin-meta">Cuentas vinculadas al proveedor de autenticación.</p></div><strong>{formatNumber(data.accounts.withGoogleAccount)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Con perfil privado</p><p className="dt-admin-meta">{formatNumber(data.accounts.withPersonalizedProfile)} personalizados · {formatNumber(data.accounts.withAutomaticProfile)} automáticos vacíos.</p></div><strong>{formatNumber(data.accounts.withPrivateProfile)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Sin perfil privado</p><p className="dt-admin-meta">Cuentas registradas que todavía no abrieron o crearon su perfil privado.</p></div><strong>{formatNumber(data.accounts.withoutPrivateProfile)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Con perfil público</p><p className="dt-admin-meta">Identidad pública explícita; no es un directorio de usuarios.</p></div><strong>{formatNumber(data.accounts.withPublicProfile)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Con instalación vinculada</p><p className="dt-admin-meta">Cuentas con al menos una instalación vinculada.</p></div><strong>{formatNumber(data.accounts.withLinkedInstallation)}</strong></div>
        </div>
      </AdminCard>
      <AdminCard title="Sesiones" description="Una sesión no vencida indica un registro de sesión vigente por 7 días; no demuestra actividad diaria ni identifica usuarios activos.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Filas de sesión</p><p className="dt-admin-meta">Registros históricos y vigentes de autenticación.</p></div><strong>{formatNumber(data.sessions.totalRows)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Cuentas con alguna sesión registrada</p><p className="dt-admin-meta">Cuentas distintas que alguna vez iniciaron sesión.</p></div><strong>{formatNumber(data.sessions.usersWithAnySession)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Sesiones no vencidas</p><p className="dt-admin-meta">Filas con vencimiento posterior al momento de referencia.</p></div><strong>{formatNumber(data.sessions.nonExpiredRows)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Cuentas con sesión no vencida</p><p className="dt-admin-meta">{data.sessions.note}</p></div><strong>{formatNumber(data.sessions.accountsWithNonExpiredSession)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Último acceso por cuenta</p><p className="dt-admin-meta">No se registra un último acceso confiable.</p></div><StatusBadge tone="neutral">No disponible</StatusBadge></div>
        </div>
      </AdminCard>
    </div>
    <AdminCard title="Perfiles" description="Se separan perfiles personalizados de los creados automáticamente. No se eliminan perfiles vacíos, duplicados técnicos ni registros históricos.">
      <div className="dt-admin-metrics dt-admin-metrics-4">
        <Metric label="Total de perfiles" value={formatNumber(data.profiles.total)} hint="Filas en profiles; no equivale a docentes" />
        <Metric label="Perfiles personalizados" value={formatNumber(data.profiles.personalized)} hint="Difieren de los valores por defecto" />
        <Metric label="Perfiles automáticos vacíos" value={formatNumber(data.profiles.automatic)} hint="Creados en el primer acceso con valores por defecto" />
        <Metric label="Con alertas de capacitaciones" value={formatNumber(data.profiles.withTrainingAlerts)} hint="Preferencia de notificación activada" />
      </div>
      <div className="dt-admin-table-wrap"><table className="dt-admin-table">
        <thead><tr><th>Origen del perfil</th><th>Total</th><th>Personalizados</th><th>Automáticos vacíos</th></tr></thead>
        <tbody>{bucketLabels.map(([key, label]) => <tr key={key}><td>{label}</td><td>{formatNumber(data.profiles.buckets[key].total)}</td><td>{formatNumber(data.profiles.buckets[key].personalized)}</td><td>{formatNumber(data.profiles.buckets[key].automatic)}</td></tr>)}</tbody>
      </table></div>
      <p className="dt-admin-meta">Un perfil personalizado es una fila con algún dato distinto de los valores por defecto; no implica una persona ni un docente único. Los perfiles de instalación vinculada conservan su fila fuente como duplicado técnico.</p>
    </AdminCard>
    <div className="dt-admin-layout-2">
      <AdminCard title="Instalaciones" description="Vinculaciones explícitas entre una instalación y una cuenta. No se cuentan credenciales como descargas ni personas únicas.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Instalaciones vinculadas</p><p className="dt-admin-meta">{formatNumber(data.installations.linkedAccounts)} cuentas ({linkedPercent} %) · {formatNumber(data.installations.linkedDevices)} dispositivos distintos.</p></div><strong>{formatNumber(data.installations.linkedInstallations)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Cuentas con más de una vinculación</p><p className="dt-admin-meta">Cuentas con más de un dispositivo vinculado.</p></div><strong>{formatNumber(data.installations.accountsWithMultipleLinks)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Credenciales de instalación</p><p className="dt-admin-meta">Identificadores técnicos creados; no son descargas ni personas.</p></div><strong>{formatNumber(data.installations.installationCredentials)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-meta">{formatNumber(data.installations.credentialsWithProfile)} con perfil de dispositivo · {formatNumber(data.installations.credentialsWithoutProfile)} sin perfil · {formatNumber(data.installations.deviceProfilesWithoutCredential)} perfiles históricos sin credencial.</p></div></div>
        </div>
        <Callout tone="info" title="Lectura correcta">{data.installations.note}</Callout>
      </AdminCard>
      <AdminCard title="Suscripciones push" description="Suscripciones guardadas por dispositivo. No representan personas ni confirman entrega.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Suscripciones activas</p><p className="dt-admin-meta">Filas con active=1 en la base.</p></div><strong>{formatNumber(data.push.activeSubscriptions)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Dispositivos con suscripción activa</p><p className="dt-admin-meta">{formatNumber(data.push.activeAccounts)} de cuentas · {formatNumber(data.push.activeDeviceProfiles)} perfiles de dispositivo · {formatNumber(data.push.activeWithoutCredential)} sin credencial histórica.</p></div><strong>{formatNumber(data.push.activeDevices)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Plataforma aproximada</p><p className="dt-admin-meta">Android {formatNumber(data.push.platform.android)} · iOS {formatNumber(data.push.platform.ios)} · escritorio {formatNumber(data.push.platform.desktop)} · desconocida {formatNumber(data.push.platform.unknown)}.</p></div></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Despacho de notificaciones</p><p className="dt-admin-meta">Modo configurado actual.</p></div><StatusBadge tone={data.push.dispatchMode === "disabled" ? "neutral" : "info"}>{data.push.dispatchMode === "disabled" ? "Deshabilitado" : data.push.dispatchMode === "worker" ? "Worker" : data.push.dispatchMode === "external" ? "Externo" : data.push.dispatchMode}</StatusBadge></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Personas alcanzadas por push</p><p className="dt-admin-meta">Sin fuente fiable por dispositivo ni entrega reciente.</p></div><StatusBadge tone="neutral">No disponible</StatusBadge></div>
        </div>
        <Callout tone="info" title="Lectura correcta">{data.push.note}</Callout>
      </AdminCard>
    </div>
    <AdminCard title="Actividad, visitantes y plataformas" description="Estas métricas no tienen todavía una fuente fiable. No se implementó seguimiento nuevo de visitantes en esta etapa.">
      <div className="dt-admin-status-list">
        {unavailableReasons.map((item) => <div key={item.key} className="dt-admin-status-row">
          <div><p className="dt-admin-status-title">{item.label}</p><p className="dt-admin-meta">{item.reason}</p></div>
          <StatusBadge tone="neutral">No disponible</StatusBadge>
        </div>)}
      </div>
    </AdminCard>
    <Callout tone="info" title="Cómo leer estos indicadores">
      <ul className="dt-admin-plain-list">{data.notes.map((note) => <li key={note}>{note}</li>)}</ul>
    </Callout>
  </>;
}

type UsersData = {
  generatedAt: string;
  items: { name: string; email: string; createdAt: string | null; status: string; role: string; lastAccess: null;
    hasNonExpiredSession: boolean; hasPrivateProfile: boolean; hasPersonalizedProfile: boolean; hasAutomaticProfile: boolean;
    profileKind: "personalized" | "automatic" | "none";
    hasPublicProfile: boolean; hasGoogleAccount: boolean; linkedInstallations: number }[];
  stats: { total: number; activeSessions: number; activeSessionRows: number; last7: number; last30: number; admins: number; moderators: number;
    nonAdminAccounts: number; linkedInstallations: number; linkedAccounts: number; privateProfiles: number;
    personalizedProfiles: number; automaticProfiles: number; publicProfiles: number };
};

export function UsersSection() {
  const [filters, setFilters] = usePersistentState("users-filters", { query: "", submitted: "" });
  const query = filters.query, submitted = filters.submitted;
  const setQuery = (value: string) => setFilters((current) => ({ ...current, query: value }));
  const setSubmitted = (value: string) => setFilters((current) => ({ ...current, submitted: value }));
  const params = new URLSearchParams();
  if (submitted) params.set("q", submitted);
  const { data, loading, error, reload } = useAdminSection<UsersData>("directory", params);
  return <>
    <SectionHeader title="Usuarios" description="Cuentas registradas, perfiles y sesiones no vencidas. Esta sección es de consulta: los roles y estados de cuenta se administran fuera del panel." generatedAt={data?.generatedAt} loading={loading} onRefresh={() => void reload()} />
    <ErrorMessage message={error} />
    {data && <div className="dt-admin-metrics dt-admin-metrics-6">
      <Metric label="Cuentas totales" value={formatNumber(data.stats.total)} hint={`${formatNumber(data.stats.nonAdminAccounts)} no administradoras`} />
      <Metric label="Cuentas con sesión no vencida" value={formatNumber(data.stats.activeSessions)} hint={`${formatNumber(data.stats.activeSessionRows)} sesiones · no equivale a usuarios activos`} />
      <Metric label="Altas últimos 7 días" value={formatNumber(data.stats.last7)} />
      <Metric label="Altas últimos 30 días" value={formatNumber(data.stats.last30)} />
      <Metric label="Perfiles privados" value={formatNumber(data.stats.privateProfiles)} hint={`${formatNumber(data.stats.personalizedProfiles)} personalizados · ${formatNumber(data.stats.automaticProfiles)} automáticos · ${formatNumber(data.stats.publicProfiles)} públicos`} />
      <Metric label="Roles administrativos" value={formatNumber(data.stats.admins + data.stats.moderators)} hint={`${formatNumber(data.stats.admins)} admin · ${formatNumber(data.stats.moderators)} moderación`} />
    </div>}
    <AdminCard title="Directorio de cuentas" description="Hasta 100 cuentas por búsqueda. El último acceso no está disponible porque no se registra de forma confiable.">
      <form className="dt-admin-search" onSubmit={(event) => { event.preventDefault(); setSubmitted(query.trim()); }}>
        <label htmlFor="admin-user-search">Buscar por nombre o correo</label>
        <div className="dt-admin-search-row">
          <input id="admin-user-search" className="dt-admin-input" value={query} maxLength={120} onChange={(event) => setQuery(event.target.value)} placeholder="Nombre o correo electrónico" />
          <button className="dt-admin-btn dt-admin-btn-primary" disabled={loading}><Search aria-hidden="true" />Buscar</button>
          {submitted && <button type="button" className="dt-admin-btn" onClick={() => { setQuery(""); setSubmitted(""); }}>Limpiar</button>}
        </div>
      </form>
      {loading && !data && <LoadingMessage />}
      {data && data.items.length === 0 && <EmptyState>No se encontraron usuarios con esa búsqueda.</EmptyState>}
      {data && data.items.length > 0 && <div className="dt-admin-list">
        {data.items.map((user, index) => <article key={`${user.email}-${index}`} className="dt-admin-row-card">
          <div className="dt-admin-row-main">
            <div className="dt-admin-row-title-line">
              <h3>{user.name || "Sin nombre"}</h3>
              <StatusBadge tone={user.role === "admin" ? "info" : user.role === "moderator" ? "neutral" : "neutral"}>{user.role === "admin" ? "Administración" : user.role === "moderator" ? "Moderación" : "Cuenta"}</StatusBadge>
              <StatusBadge tone={user.hasNonExpiredSession ? "ok" : "neutral"}>{user.status}</StatusBadge>
            </div>
            <p className="dt-admin-row-email">{user.email || "Sin correo registrado"}</p>
            <p className="dt-admin-meta">Registro: {formatDate(user.createdAt)} · Último acceso: no disponible</p>
            <div className="dt-admin-tags">
              <span className={`dt-admin-tag ${user.profileKind === "personalized" ? "is-on" : ""}`}>{user.profileKind === "personalized" ? "Perfil personalizado" : user.profileKind === "automatic" ? "Perfil automático vacío" : "Sin perfil privado"}</span>
              <span className={`dt-admin-tag ${user.hasPublicProfile ? "is-on" : ""}`}>{user.hasPublicProfile ? "Perfil público activo" : "Sin perfil público"}</span>
              <span className={`dt-admin-tag ${user.hasGoogleAccount ? "is-on" : ""}`}>{user.hasGoogleAccount ? "Cuenta vinculada" : "Sin cuenta vinculada"}</span>
              <span className={`dt-admin-tag ${user.linkedInstallations > 0 ? "is-on" : ""}`}>{user.linkedInstallations > 0 ? `${user.linkedInstallations} instalación${user.linkedInstallations === 1 ? "" : "es"} vinculada${user.linkedInstallations === 1 ? "" : "s"}` : "Sin instalaciones vinculadas"}</span>
            </div>
          </div>
        </article>)}
      </div>}
      <Callout tone="info" title="Acciones no disponibles">No existe una API para cambiar roles, suspender cuentas ni consultar un historial completo de accesos. No se muestran botones simulados para esas tareas.</Callout>
    </AdminCard>
  </>;
}

type OpportunityItem = {
  id: string; title: string; kind: string; category: string; source: string; sourceLabel: string; junta: string; level: string;
  location: string; character: string; status: string; sourceStatus: string; startsAt: string | null; endsAt: string | null;
  officialUrl: string | null; sourcePublishedAt: string | null; updatedAt: string | null; issues: string[]; dateStatus: string | null;
};
type OpportunitiesData = {
  generatedAt: string; tab: string; status: string | null; q: string; page: number; hasMore: boolean; items: OpportunityItem[];
  summary: OverviewData["opportunities"];
  issues: { id: string; label: string; count: number; detail: string }[];
};
const OPPORTUNITY_TABS: [string, string][] = [["sime", "SIME"], ["actos", "Actos de designación"], ["llamados", "Llamados abiertos"],
  ["padrones", "Padrones"], ["comunicados", "Comunicados"], ["juntas_otros", "Otras de Juntas"], ["all", "Todo"]];
const OPPORTUNITY_STATUSES = ["ACTIVE", "UPCOMING", "CLOSED", "EXPIRED", "UNKNOWN"];

export function OpportunitiesSection() {
  const [filters, setFilters] = usePersistentState("opportunities-filters", { tab: "sime", status: "", query: "", submitted: "", page: 0 });
  const { tab, status, query, submitted, page } = filters;
  const setTab = (value: string) => setFilters((current) => ({ ...current, tab: value }));
  const setStatus = (value: string) => setFilters((current) => ({ ...current, status: value }));
  const setQuery = (value: string) => setFilters((current) => ({ ...current, query: value }));
  const setSubmitted = (value: string) => setFilters((current) => ({ ...current, submitted: value }));
  const setPage = (value: number) => setFilters((current) => ({ ...current, page: value }));
  const params = new URLSearchParams({ tab, page: String(page) });
  if (status) params.set("status", status);
  if (submitted) params.set("q", submitted);
  const { data, loading, error, reload } = useAdminSection<OpportunitiesData>("opportunities", params);
  const summary = data?.summary;
  const summaryCards = tab === "sime" && summary ? [
    ["Total SIME", summary.sime.total, "Registros en el catálogo"],
    ["Vigentes", summary.sime.active, "Inscripciones activas o próximas"],
    ["Requieren verificación", summary.sime.toReview, "Procedimientos pendientes de verificar"],
  ] : tab === "actos" && summary ? [["Actos indexados", summary.acts.total, "Incluye históricos"], ["Vigentes o próximos", summary.acts.current, "Según estado normalizado"]]
    : tab === "llamados" && summary ? [["Llamados indexados", summary.calls.total, "Incluye históricos"], ["Vigentes o próximos", summary.calls.active, "Según estado normalizado"]]
    : tab === "padrones" && summary ? [["Padrones", summary.padrones.total, "Documentos indexados"]]
    : tab === "comunicados" && summary ? [["Comunicados", summary.comunicados.total, "Documentos indexados"]]
    : summary ? [["Documentos totales", summary.total, "Todas las fuentes del catálogo"], ["Clasificación pendiente", summary.pendingClassification.total, "Documentos de Juntas por clasificar"], ["Otras de Juntas", summary.boardsOther.total, "Resoluciones y otros documentos"]] : [];
  return <>
    <SectionHeader title="Oportunidades docentes" description="Vacantes SIME, actos de designación, llamados abiertos y documentos de Juntas. Consulta de solo lectura del catálogo público." generatedAt={data?.generatedAt} loading={loading} onRefresh={() => void reload()} />
    <ErrorMessage message={error} />
    <div className="dt-admin-tabs" role="tablist" aria-label="Tipos de oportunidades">
      {OPPORTUNITY_TABS.map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={tab === value}
        className={tab === value ? "is-active" : ""} onClick={() => { setTab(value); setPage(0); }}>{label}</button>)}
    </div>
    {summaryCards.length > 0 && <div className="dt-admin-metrics dt-admin-metrics-3">
      {summaryCards.map(([label, value, hint]) => <Metric key={String(label)} label={String(label)} value={formatNumber(Number(value))} hint={String(hint)} />)}
    </div>}
    {data && data.issues.length > 0 && <div className="dt-admin-callouts">
      {data.issues.map((issue) => <Callout key={issue.id} tone="warning" title={`${issue.label}: ${formatNumber(issue.count)}`}>{issue.detail}</Callout>)}
    </div>}
    <AdminCard title="Publicaciones del catálogo" description="Los datos provienen de la base pública de Turso. Desde aquí no se editan ni se eliminan publicaciones.">
      <div className="dt-admin-filters">
        <label>Estado<select className="dt-admin-input" value={status} onChange={(event) => { setStatus(event.target.value); setPage(0); }}>
          <option value="">Todos</option>{OPPORTUNITY_STATUSES.map((value) => <option key={value} value={value}>{statusLabel(value)}</option>)}
        </select></label>
        <form className="dt-admin-filter-search" onSubmit={(event) => { event.preventDefault(); setSubmitted(query.trim()); setPage(0); }}>
          <label htmlFor="opportunity-search">Buscar en el catálogo</label>
          <div className="dt-admin-search-row"><input id="opportunity-search" className="dt-admin-input" value={query} maxLength={100} onChange={(event) => setQuery(event.target.value)} placeholder="Título, fuente o categoría" />
            <button className="dt-admin-btn" disabled={loading}><Search aria-hidden="true" />Buscar</button></div>
        </form>
      </div>
      {loading && !data && <LoadingMessage />}
      {data && data.items.length === 0 && <EmptyState>No se encontraron publicaciones con estos filtros.</EmptyState>}
      {data && <div className="dt-admin-list">
        {data.items.map((item) => {
          const url = safeHttpsUrl(item.officialUrl);
          return <article key={item.id} className="dt-admin-row-card">
            <div className="dt-admin-row-main">
              <div className="dt-admin-row-title-line"><h3>{item.title}</h3><StatusBadge tone={statusTone(item.status)}>{statusLabel(item.status)}</StatusBadge></div>
              <p className="dt-admin-meta">{item.sourceLabel || item.source} · {item.category || "Sin categoría"}{item.level ? ` · Nivel ${item.level}` : ""}{item.location ? ` · ${item.location}` : ""}</p>
              <p className="dt-admin-meta">Publicado en la fuente: {formatDay(item.sourcePublishedAt, "sin fecha informada")} · Actualizado: {formatDate(item.updatedAt)}</p>
              {item.endsAt && <p className="dt-admin-meta">Cierre informado: {formatDate(item.endsAt)}</p>}
              {item.issues.length > 0 && <div className="dt-admin-tags">{item.issues.map((issue) => <span key={issue} className="dt-admin-tag is-warning">{issue}</span>)}</div>}
              {url && <a className="dt-admin-source-link" href={url} target="_blank" rel="noreferrer">Abrir fuente oficial<ExternalLink aria-hidden="true" /></a>}
            </div>
          </article>;
        })}
      </div>}
      {data && <Pagination page={data.page} hasMore={data.hasMore} disabled={loading} onChange={setPage} />}
    </AdminCard>
  </>;
}

type TrainingItem = { id: string; title: string; category: string; source: string; sourceLabel: string; status: string;
  startsAt: string | null; endsAt: string | null; registrationOpenAt: string | null; registrationCloseAt: string | null;
  expiresAt: string | null; sourcePublishedAt: string | null; updatedAt: string | null; officialUrl: string | null };
type TrainingsData = {
  generatedAt: string; source: string; status: string | null; q: string; page: number; hasMore: boolean;
  summary: { total: number; active: number; unknown: number; closed: number; platforms: { source: string; label: string; total: number; active: number; upcoming: number; unknown: number; closed: number }[] };
  items: TrainingItem[];
  sync: (SourceRow & { label: string })[];
  fdciControl: { status: string; lastResult: string | null };
};

export function TrainingsSection() {
  const [filters, setFilters] = usePersistentState("trainings-filters", { source: "", status: "", query: "", submitted: "", page: 0 });
  const { source, status, query, submitted, page } = filters;
  const setSource = (value: string) => setFilters((current) => ({ ...current, source: value }));
  const setStatus = (value: string) => setFilters((current) => ({ ...current, status: value }));
  const setQuery = (value: string) => setFilters((current) => ({ ...current, query: value }));
  const setSubmitted = (value: string) => setFilters((current) => ({ ...current, submitted: value }));
  const setPage = (value: number) => setFilters((current) => ({ ...current, page: value }));
  const params = new URLSearchParams({ page: String(page) });
  if (source) params.set("source", source);
  if (status) params.set("status", status);
  if (submitted) params.set("q", submitted);
  const { data, loading, error, reload } = useAdminSection<TrainingsData>("trainings", params);
  return <>
    <SectionHeader title="Capacitaciones" description="Cursos y formaciones de FDCI, INFoD y CeNET/INET. La vigencia depende de la información que publica cada plataforma." generatedAt={data?.generatedAt} loading={loading} onRefresh={() => void reload()} />
    <ErrorMessage message={error} />
    {data && <div className="dt-admin-metrics dt-admin-metrics-4">
      <Metric label="Total de capacitaciones" value={formatNumber(data.summary.total)} />
      <Metric label="Vigentes o próximas" value={formatNumber(data.summary.active)} tone={data.summary.active > 0 ? "ok" : "neutral"} />
      <Metric label="Sin fecha confirmada" value={formatNumber(data.summary.unknown)} hint="No se presentan como aperturas vigentes" tone={data.summary.unknown > 0 ? "warning" : "neutral"} />
      <Metric label="Finalizadas o retiradas" value={formatNumber(data.summary.closed)} />
    </div>}
    {data && data.summary.platforms.length > 0 && <AdminCard title="Estado por plataforma" description="Distribución de cursos y capacitaciones según la fuente.">
      <div className="dt-admin-platform-grid">
        {data.summary.platforms.map((platform) => <div key={platform.source} className="dt-admin-platform">
          <h3>{platform.label}</h3>
          <p className="dt-admin-platform-total">{formatNumber(platform.total)} registros</p>
          <p className="dt-admin-meta">{formatNumber(platform.active + platform.upcoming)} vigentes o próximos · {formatNumber(platform.unknown)} sin confirmar · {formatNumber(platform.closed)} finalizados</p>
        </div>)}
      </div>
    </AdminCard>}
    <AdminCard title="Automatizaciones de capacitaciones" description="Estado de las fuentes de formación y del importador de FDCI. Los controles operativos se gestionan fuera de este panel.">
      {data ? <>
        {data.sync.some((row) => row.health.state !== "operational") && <div className="dt-admin-callouts">
          {data.sync.filter((row) => row.health.state !== "operational").map((row) => <Callout key={row.source} tone={row.health.state === "degraded" ? "warning" : "info"} title={`${row.label}: ${row.health.label} (${SOURCE_STATE_LABELS[row.health.state]})`}>{row.health.reason}{row.pendingNote ? ` · ${row.pendingNote}` : ""} · Último éxito: {formatDate(row.lastSuccessfulSyncAt, "sin registro")}</Callout>)}
        </div>}
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Control de importación FDCI</p><p className="dt-admin-meta">Estado: {data.fdciControl.status === "HALTED" ? "detenido" : data.fdciControl.status === "ACTIVE" || data.fdciControl.status === "RUNNING" ? "habilitado" : data.fdciControl.status.toLowerCase()}</p></div>
            <StatusBadge tone={data.fdciControl.status === "HALTED" ? "neutral" : "warning"}>{data.fdciControl.status === "HALTED" ? "Detenido" : data.fdciControl.status}</StatusBadge></div>
        </div>
        <AdvancedDetails title="Diagnóstico técnico de capacitaciones">
          <dl className="dt-admin-dl">
            <div><dt>Control FDCI</dt><dd>{data.fdciControl.status}{data.fdciControl.lastResult ? ` · ${data.fdciControl.lastResult}` : ""}</dd></div>
            {data.sync.map((row) => <div key={row.source}><dt>{row.label}</dt><dd>{row.status} · último intento {formatDate(row.lastAttemptAt, "sin registro")} · último éxito {formatDate(row.lastSuccessfulSyncAt, "sin registro")}</dd></div>)}
          </dl>
        </AdvancedDetails>
      </> : loading && <LoadingMessage />}
    </AdminCard>
    <AdminCard title="Listado de capacitaciones" description="Hasta 40 resultados por página.">
      <div className="dt-admin-filters">
        <label>Plataforma<select className="dt-admin-input" value={source} onChange={(event) => { setSource(event.target.value); setPage(0); }}>
          <option value="">Todas</option><option value="Capacitación Docente">FDCI · Capacitación Docente</option><option value="INFoD">INFoD / AulaS-TIC</option><option value="CeNET">CeNET / INET</option>
        </select></label>
        <label>Estado<select className="dt-admin-input" value={status} onChange={(event) => { setStatus(event.target.value); setPage(0); }}>
          <option value="">Todos</option>{OPPORTUNITY_STATUSES.map((value) => <option key={value} value={value}>{statusLabel(value)}</option>)}
        </select></label>
        <form className="dt-admin-filter-search" onSubmit={(event) => { event.preventDefault(); setSubmitted(query.trim()); setPage(0); }}>
          <label htmlFor="training-search">Buscar</label>
          <div className="dt-admin-search-row"><input id="training-search" className="dt-admin-input" value={query} maxLength={100} onChange={(event) => setQuery(event.target.value)} placeholder="Título, plataforma o categoría" />
            <button className="dt-admin-btn" disabled={loading}><Search aria-hidden="true" />Buscar</button></div>
        </form>
      </div>
      {loading && !data && <LoadingMessage />}
      {data && data.items.length === 0 && <EmptyState>No se encontraron capacitaciones con estos filtros.</EmptyState>}
      {data && <div className="dt-admin-list">
        {data.items.map((item) => {
          const url = safeHttpsUrl(item.officialUrl);
          return <article key={item.id} className="dt-admin-row-card"><div className="dt-admin-row-main">
            <div className="dt-admin-row-title-line"><h3>{item.title}</h3><StatusBadge tone={statusTone(item.status)}>{statusLabel(item.status)}</StatusBadge></div>
            <p className="dt-admin-meta">{item.sourceLabel} · {item.category || "Sin categoría"}</p>
            <p className="dt-admin-meta">Inscripción: {formatDate(item.registrationOpenAt, "sin fecha")} → {formatDate(item.registrationCloseAt, "sin fecha")} · Curso: {formatDate(item.startsAt, "sin fecha")} → {formatDate(item.endsAt, "sin fecha")}</p>
            <p className="dt-admin-meta">Publicado en la fuente: {formatDay(item.sourcePublishedAt, "sin fecha informada")} · Actualizado: {formatDate(item.updatedAt)}</p>
            {url && <a className="dt-admin-source-link" href={url} target="_blank" rel="noreferrer">Abrir plataforma oficial<ExternalLink aria-hidden="true" /></a>}
          </div></article>;
        })}
      </div>}
      {data && <Pagination page={data.page} hasMore={data.hasMore} disabled={loading} onChange={setPage} />}
    </AdminCard>
  </>;
}

type SourcesData = {
  generatedAt: string; sources: SourceRow[];
  news: { lastAttemptAt: string | null; lastSuccessfulAt: string | null; status: string; pendingCandidates: number; autoPublishEnabled: boolean; policyVersion: string; updatedAt: string | null; operational?: OperationalStatus };
  fdci: { controlStatus: string; lastResult: string | null; checkpointRevision: number; checkpointCycle: number; lastCycleStatus: string | null; lastCompletedAt: string | null; pendingQueue?: number | null; lastErrorCode?: string | null; failures?: number | null };
  notes: string[];
};

export function SourcesSection({ onNavigate }: { onNavigate: Navigate }) {
  const { data, loading, error, reload } = useAdminSection<SourcesData>("sources");
  if (loading && !data) return <><SectionHeader title="Fuentes y automatizaciones" description="Estado de sincronización de fuentes oficiales y automatizaciones." loading={loading} /><LoadingMessage /></>;
  if (error && !data) return <><SectionHeader title="Fuentes y automatizaciones" description="Estado de sincronización de fuentes oficiales y automatizaciones." /><ErrorMessage message={error} /></>;
  if (!data) return null;
  const operational = data.sources.filter((row) => row.health.state === "operational").length;
  const degraded = data.sources.filter((row) => row.health.state === "degraded").length;
  const disabled = data.sources.filter((row) => row.health.state === "disabled").length;
  const unknown = data.sources.filter((row) => row.health.state === "unknown").length;
  return <>
    <SectionHeader title="Fuentes y automatizaciones" description="Estado de sincronización de las fuentes oficiales y de los controles automáticos existentes. Esta vista es de solo lectura." generatedAt={data.generatedAt} loading={loading} onRefresh={() => void reload()}>
      <QuickDiagnosticButton onDone={() => void reload()} />
      <button type="button" className="dt-admin-btn" onClick={() => onNavigate("automations")}>Automatizaciones</button>
      <button type="button" className="dt-admin-btn" onClick={() => onNavigate("incidents")}>Centro de incidencias</button>
    </SectionHeader>
    <div className="dt-admin-metrics dt-admin-metrics-4">
      <Metric label="Fuentes operativas" value={formatNumber(operational)} tone={operational > 0 ? "ok" : "neutral"} />
      <Metric label="Fuentes degradadas" value={formatNumber(degraded)} hint="Recorrido parcial o sin éxito reciente" tone={degraded > 0 ? "warning" : "ok"} />
      <Metric label="Fuentes deshabilitadas" value={formatNumber(disabled)} hint="Históricas, estáticas o manuales" tone="neutral" />
      <Metric label="Fuentes no verificadas" value={formatNumber(unknown)} hint="Sin estado reciente verificable" tone="neutral" />
    </div>
    <AdminCard title="Fuentes oficiales" description="Estados diferenciados: operativo, degradado, deshabilitado intencionalmente/no aplica y no verificado. Los registros históricos no se presentan como fallas actuales.">
      <div className="dt-admin-list">
        {data.sources.map((row) => {
          const operational = row.operational;
          const showOperational = operational && operational.condition !== "not_applicable";
          return <article key={row.source} className="dt-admin-row-card">
          <div className="dt-admin-row-main">
            <div className="dt-admin-row-title-line"><h3>{row.label || row.source}</h3><StatusBadge tone={SOURCE_STATE_TONES[row.health.state]}>{row.health.label}</StatusBadge>{showOperational && <StatusBadge tone={OPERATIONAL_CONDITION_TONES[operational.condition] || "neutral"}>{operationalConditionLabel(operational)}</StatusBadge>}<StatusBadge tone="neutral">{LIFECYCLE_LABELS[row.lifecycle || "active"] || "Proceso activo"}</StatusBadge></div>
            <p className="dt-admin-meta">{row.health.reason}</p>
            <p className="dt-admin-meta">Pendientes: {row.pendingNote || "No informado"}</p>
            <p className="dt-admin-meta">Último intento: {formatDate(row.lastAttemptAt, "sin registro")} · Último éxito: {formatDate(row.lastSuccessfulSyncAt, "sin registro")} · Registros en catálogo: {row.itemCount == null ? "No informado" : formatNumber(row.itemCount)}</p>
            {showOperational && <>
              <p className="dt-admin-meta">Último intento real: {formatDate(operational.lastAttemptAt, "sin registro")} ({operational.lastAttemptSource}) · Última ejecución exitosa: {formatDate(operational.lastSuccessAt, "sin registro")} ({operational.lastSuccessSource})</p>
              <p className="dt-admin-meta">Pendientes operativos: {operationalPendingText(operational)} · Estado operativo: {operationalConditionLabel(operational)} — {operational.conditionDetail}</p>
              {operational.lastFailure && <p className="dt-admin-meta">Último fallo técnico: {operational.lastFailure.confirmed ? "Causa técnica confirmada" : "Causa técnica no confirmada"}{operational.lastFailure.code ? ` (${operational.lastFailure.code})` : ""} · {formatDate(operational.lastFailure.at, "sin fecha")} · {operational.lastFailure.message} ({operational.lastFailure.source})</p>}
            </>}
          </div>
        </article>;
        })}
      </div>
      <AdvancedDetails title="Diagnóstico técnico de fuentes">
        <div className="dt-admin-table-wrap"><table className="dt-admin-table">
          <thead><tr><th>Fuente técnica</th><th>Proceso</th><th>Estado sync_state</th><th>Salud</th><th>Clasificación operativa</th><th>Pendientes</th><th>Código de fallo</th><th>Último intento</th><th>Último éxito</th></tr></thead>
          <tbody>{data.sources.map((row) => <tr key={row.source}><td>{row.source}</td><td>{LIFECYCLE_LABELS[row.lifecycle || "active"] || "Activo"}</td><td>{row.status}</td><td>{SOURCE_STATE_LABELS[row.health.state]}</td><td>{operationalConditionLabel(row.operational) || "—"}</td><td>{row.operational?.pendingCount == null ? "—" : formatNumber(row.operational.pendingCount)}</td><td>{row.operational?.lastFailure?.code || row.errorCode || "—"}{row.operational?.lastFailure ? ` (${row.operational.lastFailure.confirmed ? "confirmado" : "no confirmado"})` : ""}</td><td>{formatDate(row.lastAttemptAt)}</td><td>{formatDate(row.lastSuccessfulSyncAt)}</td></tr>)}</tbody>
        </table></div>
        <p className="dt-admin-meta">El historial de corridas y los contadores de altas/cambios de las fuentes diarias no están expuestos en la proyección pública; para Juntas se usan los checkpoints reales y para FDCI el control y la cola propios.</p>
      </AdvancedDetails>
    </AdminCard>
    <div className="dt-admin-layout-2">
      <AdminCard title="Noticias · publicación automática" description="Estado del control editorial automático.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Publicación automática</p><p className="dt-admin-meta">Política {data.news.policyVersion} · Actualizado: {formatDate(data.news.updatedAt)}</p></div>
            <StatusBadge tone={data.news.autoPublishEnabled ? "ok" : "neutral"}>{data.news.autoPublishEnabled ? "Activada" : "Desactivada"}</StatusBadge></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Última sincronización de noticias</p><p className="dt-admin-meta">Último intento real: {formatDate(data.news.operational?.lastAttemptAt || data.news.lastAttemptAt, "sin registro")}{data.news.operational ? ` (${data.news.operational.lastAttemptSource})` : ""} · Última ejecución exitosa: {formatDate(data.news.operational?.lastSuccessAt || data.news.lastSuccessfulAt, "sin registro")}{data.news.operational ? ` (${data.news.operational.lastSuccessSource})` : ""}</p>
              {data.news.operational && <p className="dt-admin-meta">Estado operativo: {operationalConditionLabel(data.news.operational)} — {data.news.operational.conditionDetail}{data.news.operational.lastFailure ? ` · Último fallo técnico: ${data.news.operational.lastFailure.confirmed ? "Causa técnica confirmada" : "Causa técnica no confirmada"}${data.news.operational.lastFailure.code ? ` (${data.news.operational.lastFailure.code})` : ""}: ${data.news.operational.lastFailure.message} (${data.news.operational.lastFailure.source}).` : ""}</p>}
            </div>
            <div className="dt-admin-inline-actions">{data.news.operational && data.news.operational.condition !== "not_applicable" && <StatusBadge tone={OPERATIONAL_CONDITION_TONES[data.news.operational.condition] || "neutral"}>{operationalConditionLabel(data.news.operational)}</StatusBadge>}<StatusBadge tone={statusTone(data.news.status)}>{statusLabel(data.news.status)}</StatusBadge></div></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Candidatas pendientes</p><p className="dt-admin-meta">Se revisan y publican desde la sección Noticias.{data.news.operational ? ` Fuente del conteo: ${data.news.operational.pendingSource}.` : ""}</p></div><strong>{formatNumber(data.news.operational?.pendingCount ?? data.news.pendingCandidates)}</strong></div>
        </div>
        <div className="dt-admin-inline-actions"><button type="button" className="dt-admin-btn dt-admin-btn-primary" onClick={() => onNavigate("news")}>Ir a Noticias<ArrowRight aria-hidden="true" /></button></div>
      </AdminCard>
      <AdminCard title="Importador FDCI" description="Control de la importación de Capacitación Docente.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Estado del control</p><p className="dt-admin-meta">Último resultado: {data.fdci.lastResult || "sin registro"}</p></div>
            <StatusBadge tone={data.fdci.controlStatus === "HALTED" ? "neutral" : "warning"}>{data.fdci.controlStatus === "HALTED" ? "Detenido" : data.fdci.controlStatus}</StatusBadge></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Último ciclo completado</p><p className="dt-admin-meta">{formatDate(data.fdci.lastCompletedAt, "sin registro")} · Estado: {data.fdci.lastCycleStatus || "sin registro"}</p></div>
            <span className="dt-admin-meta">Revisión {data.fdci.checkpointRevision} · ciclo {data.fdci.checkpointCycle}</span></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Cola pendiente FDCI</p><p className="dt-admin-meta">Elementos en cola de importación registrados.</p></div><strong>{data.fdci.pendingQueue == null ? "No informado" : formatNumber(data.fdci.pendingQueue)}</strong></div>
        </div>
      </AdminCard>
    </div>
    <Callout tone="info" title="Qué se puede hacer desde Administración">
      <ul className="dt-admin-plain-list">{data.notes.map((note) => <li key={note}>{note}</li>)}</ul>
    </Callout>
  </>;
}

type NotificationsData = {
  mode: string; workerDispatchEnabled: boolean; externalExecutionVerified: boolean; simulation: string;
  deliveries: Record<string, number>; recentErrorCodes: string[]; lastAttemptAt: string | null; lastAcceptedAt: string | null; lastJobRunAt: string | null;
  history: { status: string; attempts: number; errorCode: string | null; attemptedAt: string | null; acceptedAt: string | null; category: string }[];
  subscriptions: { total: number; active: number; byPlatform: { android: number; ios: number; desktop: number; unknown: number }; preferencesEnabled: number };
  segmentationNote: string; massSendAvailable: boolean; generatedAt: string;
};

export function NotificationsSection({ onNavigate }: { onNavigate?: Navigate }) {
  const { data, loading, error, reload } = useAdminSection<NotificationsData>("notifications");
  if (loading && !data) return <><SectionHeader title="Notificaciones" description="Estado del servicio push, entregas recientes y suscripciones." loading={loading} /><LoadingMessage /></>;
  if (error && !data) return <><SectionHeader title="Notificaciones" description="Estado del servicio push, entregas recientes y suscripciones." /><ErrorMessage message={error} /></>;
  if (!data) return null;
  const d = data.deliveries;
  return <>
    <SectionHeader title="Notificaciones" description="Estado del servicio de notificaciones push, entregas recientes y suscripciones activas." generatedAt={data.generatedAt} loading={loading} onRefresh={() => void reload()}>
      {onNavigate && <button type="button" className="dt-admin-btn" onClick={() => onNavigate("incidents")}>Ver incidencias relacionadas</button>}
    </SectionHeader>
    {data.mode === "disabled" && <Callout tone="info" title="Despacho de notificaciones deshabilitado">El Worker no está enviando notificaciones push en la configuración vigente. Las entregas fallidas no se reintentan automáticamente mientras el despacho permanezca deshabilitado.</Callout>}
    <div className="dt-admin-metrics dt-admin-metrics-4">
      <Metric label="Despacho configurado" value={MODE_LABELS[data.mode] || "Sin configurar"} hint={data.workerDispatchEnabled ? "El Worker despacha los envíos" : "El Worker no despacha envíos en este modo"} />
      <Metric label="Entregas aceptadas" value={formatNumber(d.sent || 0)} hint={`Última aceptación: ${formatDate(data.lastAcceptedAt, "sin registro")}`} tone={(d.failed || 0) > 0 ? "warning" : "ok"} />
      <Metric label="Entregas con error" value={formatNumber(d.failed || 0)} hint={`Pendientes: ${formatNumber(d.pending || 0)} · Omitidas: ${formatNumber(d.skipped || 0)}`} tone={(d.failed || 0) > 0 ? "danger" : "ok"} />
      <Metric label="Suscripciones activas" value={formatNumber(data.subscriptions.active)} hint={`${formatNumber(data.subscriptions.total)} totales · ${formatNumber(data.subscriptions.preferencesEnabled)} con preferencias activas`} />
    </div>
    <Callout tone="info" title="Envío masivo no disponible">No existe una interfaz para enviar notificaciones masivas ni segmentos guardados. No se muestra un botón simulado. {data.segmentationNote}</Callout>
    <div className="dt-admin-layout-2">
      <AdminCard title="Entregas recientes" description="Últimos 25 intentos registrados. Los códigos técnicos están en el diagnóstico avanzado.">
        {data.history.length === 0 ? <EmptyState>Todavía no hay entregas registradas.</EmptyState> : <div className="dt-admin-list">
          {data.history.map((item, index) => <article key={`${item.attemptedAt}-${index}`} className="dt-admin-row-card dt-admin-row-compact">
            <div className="dt-admin-row-main">
              <div className="dt-admin-row-title-line"><h3>{item.category}</h3><StatusBadge tone={statusTone(item.status)}>{statusLabel(item.status)}</StatusBadge></div>
              <p className="dt-admin-meta">Intento: {formatDate(item.attemptedAt || item.acceptedAt, "sin fecha")} · Intentos realizados: {item.attempts}</p>
            </div>
          </article>)}
        </div>}
        <AdvancedDetails title="Diagnóstico técnico de notificaciones">
          {data.recentErrorCodes.length > 0 && <p className="dt-admin-meta">Códigos de error recientes: {data.recentErrorCodes.join(", ")}</p>}
          <p className="dt-admin-meta">Ejecutor externo: {data.externalExecutionVerified ? "verificado" : "sin ejecución verificada en esta base"} · Último intento: {formatDate(data.lastAttemptAt)} · Última ejecución del job: {formatDate(data.lastJobRunAt)}</p>
          <p className="dt-admin-meta">{data.simulation}</p>
          <div className="dt-admin-table-wrap"><table className="dt-admin-table">
            <thead><tr><th>Fecha</th><th>Categoría</th><th>Estado técnico</th><th>Intentos</th><th>Error</th></tr></thead>
            <tbody>{data.history.map((item, index) => <tr key={index}><td>{formatDate(item.attemptedAt || item.acceptedAt)}</td><td>{item.category}</td><td>{item.status}</td><td>{item.attempts}</td><td>{item.errorCode || "—"}</td></tr>)}</tbody>
          </table></div>
        </AdvancedDetails>
      </AdminCard>
      <AdminCard title="Suscripciones y preferencias" description="Datos agregados; no se muestran destinatarios ni credenciales.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Suscripciones activas</p><p className="dt-admin-meta">Dispositivos o navegadores habilitados para recibir avisos</p></div><strong>{formatNumber(data.subscriptions.active)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Preferencias activas</p><p className="dt-admin-meta">Personas con notificaciones habilitadas</p></div><strong>{formatNumber(data.subscriptions.preferencesEnabled)}</strong></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Plataforma aproximada</p><p className="dt-admin-meta">Android: {formatNumber(data.subscriptions.byPlatform.android)} · iOS: {formatNumber(data.subscriptions.byPlatform.ios)} · Escritorio: {formatNumber(data.subscriptions.byPlatform.desktop)} · Sin dato: {formatNumber(data.subscriptions.byPlatform.unknown)}</p></div></div>
        </div>
        <p className="dt-admin-meta">La plataforma se estima según el navegador que registró la suscripción; puede no coincidir con el dispositivo actual.</p>
      </AdminCard>
    </div>
  </>;
}

type AIData = {
  available: boolean; provider: string; model: string; recentRequests: number; requestWindow: string; recentErrors: string; webFallback: string;
  knowledgeSources: { label: string; detail: string; available: boolean }[];
  privacyNote: string; generatedAt: string;
};

export function AISection() {
  const { data, loading, error, reload } = useAdminSection<AIData>("ai");
  if (loading && !data) return <><SectionHeader title="IA" description="Estado del asistente y fuentes de conocimiento disponibles." loading={loading} /><LoadingMessage /></>;
  if (error && !data) return <><SectionHeader title="IA" description="Estado del asistente y fuentes de conocimiento disponibles." /><ErrorMessage message={error} /></>;
  if (!data) return null;
  return <>
    <SectionHeader title="IA" description="Estado de configuración del asistente de DocenteTuc y fuentes de conocimiento disponibles." generatedAt={data.generatedAt} loading={loading} onRefresh={() => void reload()} />
    <Callout tone="info" title="Privacidad y alcance">{data.privacyNote}</Callout>
    <div className="dt-admin-metrics dt-admin-metrics-4">
      <Metric label="Asistente" value={data.available ? "Configurado" : "Sin configurar"} hint="Disponibilidad por configuración, no una prueba de conectividad" tone={data.available ? "ok" : "neutral"} />
      <Metric label="Consultas recientes" value={formatNumber(data.recentRequests)} hint={data.requestWindow} />
      <Metric label="Búsqueda web" value={data.webFallback === "Desactivado" ? "Desactivada" : "Configurada"} hint={data.webFallback === "Desactivado" ? "El asistente no consulta la web" : "Puede utilizarse como complemento"} />
      <Metric label="Errores recientes" value="Sin historial" hint="No se conserva un historial de errores de IA" />
    </div>
    <AdminCard title="Fuentes de conocimiento" description="Información disponible para responder consultas dentro de DocenteTuc.">
      <div className="dt-admin-status-list">
        {data.knowledgeSources.map((source) => <div key={source.label} className="dt-admin-status-row">
          <div><p className="dt-admin-status-title">{source.label}</p><p className="dt-admin-meta">{source.detail}</p></div>
          <StatusBadge tone={source.available ? "ok" : "neutral"}>{source.available ? "Disponible" : "No disponible"}</StatusBadge>
        </div>)}
      </div>
      <AdvancedDetails title="Configuración técnica del asistente">
        <dl className="dt-admin-dl">
          <div><dt>Proveedor</dt><dd>{data.provider}</dd></div>
          <div><dt>Modelo</dt><dd>{data.model}</dd></div>
          <div><dt>Búsqueda web</dt><dd>{data.webFallback}</dd></div>
          <div><dt>Errores recientes</dt><dd>{data.recentErrors}</dd></div>
        </dl>
      </AdvancedDetails>
    </AdminCard>
  </>;
}

type AndroidData = {
  packageId: string; versionName: string; versionCode: number; distribution: string; testingUrl: string; supportEmail: string;
  publicListingConfigured: boolean; publicListingUrl: string | null; features: string[]; exclusiveFeatures: string[];
  metrics: { installations: null; androidUsers: null; webUsers: null }; notes: string[]; generatedAt: string;
};

export function AndroidSection() {
  const { data, loading, error, reload } = useAdminSection<AndroidData>("android");
  if (loading && !data) return <><SectionHeader title="Android" description="Aplicación Android y su relación con la experiencia web." loading={loading} /><LoadingMessage /></>;
  if (error && !data) return <><SectionHeader title="Android" description="Aplicación Android y su relación con la experiencia web." /><ErrorMessage message={error} /></>;
  if (!data) return null;
  const testingUrl = safeHttpsUrl(data.testingUrl), listingUrl = safeHttpsUrl(data.publicListingUrl);
  return <>
    <SectionHeader title="Android" description="Estado de la aplicación Android de DocenteTuc, su distribución y sus diferencias con la experiencia web." generatedAt={data.generatedAt} loading={loading} onRefresh={() => void reload()} />
    <Callout tone="warning" title="Sin métricas nativas de Android">La aplicación no envía telemetría al panel. No se puede diferenciar con fiabilidad cuántas personas usan la web o Android, por lo que no se muestran cifras estimadas.</Callout>
    <div className="dt-admin-metrics dt-admin-metrics-4">
      <Metric label="Versión" value={data.versionName} hint={`Código de versión ${data.versionCode}`} />
      <Metric label="Distribución" value={data.distribution} hint="Acceso mediante invitación para testers" />
      <Metric label="Listado público" value={data.publicListingConfigured ? "Configurado" : "No configurado"} hint={data.publicListingConfigured ? "Enlace de tienda disponible" : "No hay enlace público de tienda"} tone="neutral" />
      <Metric label="Instalaciones" value="No disponible" hint="La app no envía telemetría de instalación" />
    </div>
    <div className="dt-admin-layout-2">
      <AdminCard title="Qué incluye la app" description="La app abre la misma experiencia web de DocenteTuc mediante Trusted Web Activity.">
        <ul className="dt-admin-plain-list">{data.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
        <Callout tone="info" title="Sin funcionalidades exclusivas">{data.exclusiveFeatures.length === 0 ? "Esta versión no tiene funciones exclusivas de Android." : data.exclusiveFeatures.join(" · ")}</Callout>
      </AdminCard>
      <AdminCard title="Acceso y soporte" description="Canales disponibles para personas testers.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Prueba cerrada</p><p className="dt-admin-meta">La invitación se gestiona con el correo de soporte.</p></div>
            {testingUrl && <a className="dt-admin-btn" href={testingUrl} target="_blank" rel="noreferrer">Abrir prueba<ExternalLink aria-hidden="true" /></a>}</div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Correo de soporte</p><p className="dt-admin-meta">{data.supportEmail}</p></div>
            <a className="dt-admin-btn" href={`mailto:${data.supportEmail}?subject=${encodeURIComponent("Consulta sobre la app Android de DocenteTuc")}`}>Escribir</a></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Tienda pública</p><p className="dt-admin-meta">{listingUrl ? "Listado disponible" : "La app todavía no tiene listado público configurado"}</p></div>
            {listingUrl && <a className="dt-admin-btn" href={listingUrl} target="_blank" rel="noreferrer">Ver en Play<ExternalLink aria-hidden="true" /></a>}</div>
        </div>
        <ul className="dt-admin-plain-list dt-admin-notes-list">{data.notes.map((note) => <li key={note}>{note}</li>)}</ul>
      </AdminCard>
    </div>
    <AdvancedDetails title="Datos técnicos de la aplicación">
      <dl className="dt-admin-dl">
        <div><dt>Paquete</dt><dd>{data.packageId}</dd></div>
        <div><dt>Versión</dt><dd>{data.versionName} · código {data.versionCode}</dd></div>
        <div><dt>URL de pruebas</dt><dd>{data.testingUrl}</dd></div>
        <div><dt>Listado público</dt><dd>{data.publicListingUrl || "No configurado"}</dd></div>
      </dl>
    </AdvancedDetails>
  </>;
}

type MonetizationData = {
  status: string; title: string; description: string; planned: { label: string; detail: string; active: boolean }[];
  activePlans: string[]; paymentsEnabled: boolean; generatedAt: string;
};

export function MonetizationSection() {
  const { data, loading, error, reload } = useAdminSection<MonetizationData>("monetization");
  if (loading && !data) return <><SectionHeader title="Monetización futura" description="Etapa futura de funcionalidades Plus y suscripciones." loading={loading} /><LoadingMessage /></>;
  if (error && !data) return <><SectionHeader title="Monetización futura" description="Etapa futura de funcionalidades Plus y suscripciones." /><ErrorMessage message={error} /></>;
  if (!data) return null;
  return <>
    <SectionHeader title={data.title} description={data.description} generatedAt={data.generatedAt} loading={loading} onRefresh={() => void reload()} />
    <Callout tone="info" title="Monetización no activada">No hay cobros, planes comerciales definitivos ni integraciones de pago activas. Esta sección es solo informativa y no tiene botones para activar cobros.</Callout>
    <div className="dt-admin-metrics dt-admin-metrics-3">
      <Metric label="Estado" value="No activada" hint="Pendiente de definición y autorización" />
      <Metric label="Planes activos" value={formatNumber(data.activePlans.length)} hint="No hay planes comerciales vigentes" />
      <Metric label="Pagos" value={data.paymentsEnabled ? "Habilitados" : "Deshabilitados"} hint="No se realizan cobros" tone={data.paymentsEnabled ? "warning" : "neutral"} />
    </div>
    <AdminCard title="Componentes previstos" description="Elementos que se evaluarán en una etapa futura. Ninguno está activo.">
      <div className="dt-admin-status-list">
        {data.planned.map((item) => <div key={item.label} className="dt-admin-status-row">
          <div><p className="dt-admin-status-title">{item.label}</p><p className="dt-admin-meta">{item.detail}</p></div>
          <StatusBadge tone={item.active ? "ok" : "neutral"}>{item.active ? "Activo" : "Pendiente"}</StatusBadge>
        </div>)}
      </div>
    </AdminCard>
  </>;
}

type InfrastructureData = {
  generatedAt: string; resources: ResourceUsage;
  backends: { publicCatalog: string; auth: string; news: string };
  worker: { name: string; runtime: string; version: string | null; note: string };
  dataVolume: { publicRecords: number; users: number; profiles: number; news: number };
  services: { sourcesOperational: number; sourcesDegraded: number; sourcesDisabled: number; sourcesUnknown: number; sourcesAttention: number; sourcesTotal: number };
  limits: { label: string; value: string; note: string }[];
};

export function InfrastructureSection({ onNavigate }: { onNavigate: Navigate }) {
  const { data, loading, error, reload } = useAdminSection<InfrastructureData>("infrastructure");
  if (loading && !data) return <><SectionHeader title="Infraestructura y consumo" description="Consumo verificado de Turso y estado de la infraestructura." loading={loading} /><LoadingMessage /></>;
  if (error && !data) return <><SectionHeader title="Infraestructura y consumo" description="Consumo verificado de Turso y estado de la infraestructura." /><ErrorMessage message={error} /></>;
  if (!data) return null;
  const resources = data.resources;
  return <>
    <SectionHeader title="Infraestructura y consumo" description="Consumo de recursos de Turso y estado general de la infraestructura, con fuente y fecha de consulta." generatedAt={data.generatedAt} loading={loading} onRefresh={() => void reload()}>
      <QuickDiagnosticButton onDone={() => void reload()} />
      <button type="button" className="dt-admin-btn" onClick={() => onNavigate("incidents")}>Centro de incidencias</button>
    </SectionHeader>
    <AdminCard title="Consumo de Turso" description={`Fuente: ${resources.source} · Consultado: ${formatDate(resources.checkedAt)}`}>
      {resources.available ? <>
        <div className="dt-admin-resource-meta">
          <StatusBadge tone="ok">Verificado</StatusBadge>
          <span className="dt-admin-meta">Plan: {resources.plan || "No informado"} · Plan gratuito: {resources.freeTier ? "sí" : "no verificado"} · Excesos habilitados: {resources.overages ? "sí" : "no"}</span>
        </div>
        <div className="dt-admin-resource-grid">
          {resources.metrics.map((metric) => <div key={metric.key} className="dt-admin-resource">
            <div className="dt-admin-resource-head"><span>{metric.label}</span><strong>{metric.percent.toLocaleString("es-AR", { maximumFractionDigits: 1 })} %</strong></div>
            <ProgressBar percent={metric.percent} />
            <p className="dt-admin-meta">{metric.key === "storage_bytes" || metric.key === "bytes_synced"
              ? `${formatBytes(metric.used)} de ${formatBytes(metric.limit)}`
              : `${formatNumber(metric.used)} de ${formatNumber(metric.limit)} ${metric.unit}`} · Restante: {metric.key === "storage_bytes" || metric.key === "bytes_synced" ? formatBytes(metric.remaining) : formatNumber(metric.remaining)}</p>
          </div>)}
        </div>
        <p className="dt-admin-meta">Los valores provienen de la API de organización de Turso y pueden ser estimaciones del proveedor. El panel no consulta la API de facturación de Cloudflare.</p>
      </> : <Callout tone="warning" title="Consumo no verificado">{resources.message} No se muestran cifras estimadas como si fueran reales.
        <AdvancedDetails title="Detalle técnico de la consulta"><p className="dt-admin-meta">Motivo: {resources.reason || "No informado"} · Fuente: {resources.source} · Consultado: {formatDate(resources.checkedAt)}</p></AdvancedDetails>
      </Callout>}
    </AdminCard>
    <div className="dt-admin-layout-2">
      <AdminCard title="Bases de datos y servicios" description="Autoridad de datos configurada para cada área.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Catálogo público</p><p className="dt-admin-meta">Publicaciones, fuentes y estado de sincronización</p></div><StatusBadge tone="info">{data.backends.publicCatalog}</StatusBadge></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Autenticación y datos privados</p><p className="dt-admin-meta">Cuentas, perfiles, Comunidad y avisos</p></div><StatusBadge tone="info">{data.backends.auth}</StatusBadge></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Noticias</p><p className="dt-admin-meta">Contenido editorial y auditoría</p></div><StatusBadge tone="info">{data.backends.news}</StatusBadge></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Fuentes oficiales</p><p className="dt-admin-meta">{formatNumber(data.services.sourcesOperational)} operativas · {formatNumber(data.services.sourcesDegraded)} degradadas · {formatNumber(data.services.sourcesDisabled)} deshabilitadas · {formatNumber(data.services.sourcesUnknown)} no verificadas · {formatNumber(data.services.sourcesTotal)} en total</p></div></div>
        </div>
      </AdminCard>
      <AdminCard title="Volumen de datos" description="Cantidades registradas; no se exponen identificadores ni contenidos privados.">
        <div className="dt-admin-metrics dt-admin-metrics-2">
          <Metric label="Registros públicos" value={formatNumber(data.dataVolume.publicRecords)} />
          <Metric label="Usuarios" value={formatNumber(data.dataVolume.users)} />
          <Metric label="Perfiles privados" value={formatNumber(data.dataVolume.profiles)} hint="Incluye perfiles automáticos e históricos" />
          <Metric label="Noticias" value={formatNumber(data.dataVolume.news)} />
        </div>
      </AdminCard>
    </div>
    <AdminCard title="Plataforma y límites" description="Información general de infraestructura y costos.">
      <div className="dt-admin-status-list">
        {data.limits.map((limit) => <div key={limit.label} className="dt-admin-status-row">
          <div><p className="dt-admin-status-title">{limit.label}</p><p className="dt-admin-meta">{limit.note}</p></div>
          <span className="dt-admin-meta">{limit.value}</span>
        </div>)}
        <div className="dt-admin-status-row">
          <div><p className="dt-admin-status-title">Worker</p><p className="dt-admin-meta">{data.worker.note}</p></div>
          <span className="dt-admin-meta">{data.worker.name} · {data.worker.runtime} · versión {data.worker.version ? data.worker.version : "no disponible"}</span>
        </div>
      </div>
    </AdminCard>
  </>;
}

type SecurityData = {
  generatedAt: string;
  admins: { name: string; email: string; role: string; addedAt: string | null }[];
  recent: Activity[];
  config: { databaseAvailable: boolean; pushMode: string; legacySyncPaused: boolean; note: string };
  controls: string[]; unavailable: string[];
};

export function SecuritySection() {
  const { data, loading, error, reload } = useAdminSection<SecurityData>("security");
  if (loading && !data) return <><SectionHeader title="Seguridad y configuración" description="Permisos administrativos, controles de seguridad y configuración de solo lectura." loading={loading} /><LoadingMessage /></>;
  if (error && !data) return <><SectionHeader title="Seguridad y configuración" description="Permisos administrativos, controles de seguridad y configuración de solo lectura." /><ErrorMessage message={error} /></>;
  if (!data) return null;
  return <>
    <SectionHeader title="Seguridad y configuración" description="Permisos administrativos, controles de seguridad y configuración operativa de solo lectura." generatedAt={data.generatedAt} loading={loading} onRefresh={() => void reload()} />
    <div className="dt-admin-layout-2">
      <AdminCard title="Cuentas con permisos administrativos" description="El acceso a Administración exige sesión válida y rol admin verificado en el servidor.">
        {data.admins.length === 0 ? <EmptyState>No se encontraron cuentas administrativas.</EmptyState> : <div className="dt-admin-list">
          {data.admins.map((admin, index) => <article key={`${admin.email}-${index}`} className="dt-admin-row-card dt-admin-row-compact">
            <div className="dt-admin-row-main">
              <div className="dt-admin-row-title-line"><h3>{admin.name}</h3><StatusBadge tone={admin.role === "admin" ? "info" : "neutral"}>{admin.role === "admin" ? "Administración" : "Moderación"}</StatusBadge></div>
              <p className="dt-admin-row-email">{admin.email || "Sin correo registrado"}</p>
              <p className="dt-admin-meta">Alta en el rol: {formatDate(admin.addedAt)}</p>
            </div>
          </article>)}
        </div>}
        <Callout tone="info" title="Permisos fuera del panel">No existe una API para asignarse roles, elevar privilegios ni cambiar permisos desde Administración. Los permisos se administran fuera del panel.</Callout>
      </AdminCard>
      <AdminCard title="Configuración operativa" description="Resumen de solo lectura.">
        <div className="dt-admin-status-list">
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Base de datos privada</p><p className="dt-admin-meta">Vinculación disponible para la sesión administrativa</p></div><StatusBadge tone={data.config.databaseAvailable ? "ok" : "warning"}>{data.config.databaseAvailable ? "Disponible" : "No disponible"}</StatusBadge></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Despacho de notificaciones</p><p className="dt-admin-meta">Modo configurado</p></div><StatusBadge tone="neutral">{MODE_LABELS[data.config.pushMode] || data.config.pushMode}</StatusBadge></div>
          <div className="dt-admin-status-row"><div><p className="dt-admin-status-title">Pausa de sincronización heredada</p><p className="dt-admin-meta">Indicador de configuración; no confirma si hay una tarea en curso</p></div><StatusBadge tone={data.config.legacySyncPaused ? "warning" : "neutral"}>{data.config.legacySyncPaused ? "Configurada" : "No configurada"}</StatusBadge></div>
        </div>
        <Callout tone="info">{data.config.note} No se exponen claves, tokens ni identificadores de bases.</Callout>
        <AdvancedDetails title="Diagnóstico de configuración">
          <dl className="dt-admin-dl">
            <div><dt>Vinculación de base privada</dt><dd>{data.config.databaseAvailable ? "databaseAvailable=true" : "databaseAvailable=false"}</dd></div>
            <div><dt>Modo push</dt><dd>{data.config.pushMode}</dd></div>
            <div><dt>Pausa legacy</dt><dd>{data.config.legacySyncPaused ? "LEGACY_SYNC_PAUSED=true" : "LEGACY_SYNC_PAUSED=false"}</dd></div>
          </dl>
        </AdvancedDetails>
      </AdminCard>
    </div>
    <div className="dt-admin-layout-2">
      <AdminCard title="Controles de seguridad vigentes" description="Protecciones aplicadas a las rutas administrativas.">
        <ul className="dt-admin-check-list">{data.controls.map((control) => <li key={control}><ShieldCheck aria-hidden="true" /><span>{control}</span></li>)}</ul>
      </AdminCard>
      <AdminCard title="Acciones no disponibles" description="Se informan explícitamente para evitar expectativas incorrectas.">
        <ul className="dt-admin-plain-list">{data.unavailable.map((item) => <li key={item}>{item}</li>)}</ul>
      </AdminCard>
    </div>
    <AdminCard title="Actividad administrativa reciente" description="Últimos movimientos auditados en Noticias, Avisos y Comunidad.">
      <ActivityList items={data.recent} />
    </AdminCard>
  </>;
}

export function useDocumentTitle(title: string) {
  useEffect(() => { document.title = `${title} · Administración · DocenteTuc`; }, [title]);
}
