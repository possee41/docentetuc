"use client";

import { useEffect, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import {
  ArrowRight, BadgeCheck, BookOpenCheck, CalendarClock, CalendarDays, Check,
  ChevronRight, CircleHelp, ClipboardCheck, Clock3, Compass, ExternalLink, FileText,
  Info, MapPin, Route, Search, ShieldCheck, Sparkles, Star, UserRound,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/docentetuc-ui";
import { officialMetadata, type OfficialFact } from "@/lib/official-publication";
import { publicationLifecycleForDisplay } from "@/lib/personalized-catalog";
import { hasOfficialTopic } from "@/lib/official-publication";
import { linkedActFor } from "@/lib/cargo-links";
import type { MatchResult } from "@/lib/matching";
import type { AppView } from "@/lib/app-navigation";
import type { DesignationTracking, Profile, Publication, Saved } from "@/lib/types";

type Props = {
  publications: Publication[];
  savedMap: Map<string, Saved>;
  designations: DesignationTracking[];
  profile?: Profile;
  matchResult: (item: Publication) => MatchResult;
  onOpen: (item: Publication) => void;
  onSave: (item: Publication, enabled: boolean) => void;
  onAgenda: (item: Publication, enabled: boolean) => void;
  onView: (view: AppView, term?: string) => void;
  loading: boolean;
};

type Track = "sime" | "llamado";
type BoardState = { items: Publication[]; lastUpdatedAt: string | null; error: string };

const TZ = "America/Argentina/Tucuman";
const SIME_PORTAL = "https://sime.educaciontuc.gov.ar/Login/Login";
const JUNTAS_PORTAL = "https://padrones.educaciontuc.gov.ar/";
const CHECKLIST = [
  { id: "read", label: "Leí la convocatoria oficial completa" },
  { id: "docs", label: "Reuní la documentación que indica la fuente" },
  { id: "applied", label: "Me inscribí o me presenté según corresponda" },
  { id: "confirmed", label: "Confirmé fecha, hora y lugar del acto" },
] as const;

const formatDate = (value?: string | null, withTime = false) => {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleDateString("es-AR", {
    day: "2-digit", month: "short", year: "numeric", timeZone: TZ,
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
};

const dayDistance = (value?: string | null, now = new Date()) => {
  if (!value) return null;
  const target = new Date(value);
  if (!Number.isFinite(target.getTime())) return null;
  const day = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  return Math.round((Date.parse(`${day(target)}T12:00:00Z`) - Date.parse(`${day(now)}T12:00:00Z`)) / 86_400_000);
};

const deadlineLabel = (value?: string | null) => {
  const days = dayDistance(value);
  if (days === null) return "Fecha no informada";
  if (days < 0) return "Vencida";
  if (days === 0) return "Vence hoy";
  if (days === 1) return "Vence mañana";
  return `Vence en ${days} días`;
};

const factValue = (fact?: OfficialFact | null) => fact?.value || "";
const factIsReported = (fact?: OfficialFact | null) => Boolean(fact && fact.status === "reported");

function closeDate(item: Publication) {
  const facts = officialMetadata(item)?.facts;
  return factValue(facts?.publicationEnd) || factValue(facts?.registrationEnd) || item.registration_close_at || item.ends_at || null;
}
function openDate(item: Publication) {
  const facts = officialMetadata(item)?.facts;
  return factValue(facts?.publicationStart) || factValue(facts?.registrationStart) || item.registration_open_at || item.starts_at || null;
}
function actDate(item: Publication) {
  return factValue(officialMetadata(item)?.facts.designation) || null;
}
function place(item: Publication) {
  const facts = officialMetadata(item)?.facts;
  return factValue(facts?.location) || item.location || "";
}
function instructions(item: Publication) {
  return factValue(officialMetadata(item)?.facts.instructions) || item.summary || "";
}
function isOpen(item: Publication, now: Date) {
  const close = closeDate(item);
  if (close && Date.parse(close) < now.getTime()) return false;
  const lifecycle = publicationLifecycleForDisplay(item, now);
  return lifecycle === "ACTIVE" || lifecycle === "UPCOMING" || lifecycle === "UNKNOWN";
}
function juntaLabel(item: Publication) {
  return item.junta || item.level || "Junta no informada";
}
function simeProcedureConfirmed(item: Publication) {
  return hasOfficialTopic(item, "INSCRIPCION_SIME");
}
function sameOpportunity(a: Publication, b: Publication) {
  return a.id === b.id || officialMetadata(a)?.codes.some(code => officialMetadata(b)?.codes.includes(code));
}
function readChecklist(): Record<string, string[]> {
  try {
    const parsed = JSON.parse(localStorage.getItem("docentetuc-cargo-checklist") || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch { return {}; }
}

export function ConseguirCargo({ publications, savedMap, designations, profile, matchResult, onOpen, onSave, onAgenda, onView, loading }: Props) {
  const now = useMemo(() => new Date(), []);
  const [track, setTrack] = useState<Track>("sime");
  const [profileOnly, setProfileOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, string[]>>({});
  const [boards, setBoards] = useState<{ llamados: BoardState; actos: BoardState; loading: boolean }>({
    llamados: { items: [], lastUpdatedAt: null, error: "" },
    actos: { items: [], lastUpdatedAt: null, error: "" },
    loading: true,
  });
  const [simeBoard, setSimeBoard] = useState<{ items: Publication[]; error: string }>({ items: [], error: "" });
  const [retry, setRetry] = useState(0);

  // Local-only personal checklist; it is intentionally loaded after mount to avoid a hydration mismatch.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setChecks(readChecklist()); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const read = async (view: "llamados" | "actos") => {
      const response = await fetch(`/api/boards?view=${view}&junta=todas&mode=current&cursor=`, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("BOARD_LOAD_FAILED");
      return response.json() as Promise<{ items?: Publication[]; lastUpdatedAt?: string | null }>;
    };
    const readSime = async () => {
      const response = await fetch("/api/sime?query=&junta=todas&character=todos&view=todas&cursor=", { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("SIME_LOAD_FAILED");
      return response.json() as Promise<{ items?: Publication[] }>;
    };
    Promise.allSettled([read("llamados"), read("actos"), readSime()]).then(([llamados, actos, sime]) => {
      if (controller.signal.aborted) return;
      const state = (result: PromiseSettledResult<{ items?: Publication[]; lastUpdatedAt?: string | null }>): BoardState => result.status === "fulfilled"
        ? { items: result.value.items || [], lastUpdatedAt: result.value.lastUpdatedAt || null, error: "" }
        : { items: [], lastUpdatedAt: null, error: "No pudimos consultar esta sección oficial." };
      setBoards({ llamados: state(llamados), actos: state(actos), loading: false });
      setSimeBoard(sime.status === "fulfilled" ? { items: sime.value.items || [], error: "" } : { items: [], error: "No pudimos consultar el catálogo SIME." });
    }).catch(() => { if (!controller.signal.aborted) setBoards(current => ({ ...current, loading: false })); });
    return () => controller.abort();
  }, [retry]);

  const sime = useMemo(() => {
    const merged = [...publications];
    for (const item of simeBoard.items) if (!merged.some(other => other.id === item.id)) merged.push(item);
    return merged
      .filter(item => item.kind === "vacante" && (hasOfficialTopic(item, "INSCRIPCION_SIME") || (item.source === "SIME" && hasOfficialTopic(item, "CLASIFICACION_PENDIENTE"))) && isOpen(item, now))
      .sort((a, b) => {
        const ar = matchResult(a), br = matchResult(b);
        const aScore = ar.status === "unconfigured" ? 0 : ar.score, bScore = br.status === "unconfigured" ? 0 : br.score;
        return bScore - aScore || (Date.parse(closeDate(a) || "") || Number.MAX_SAFE_INTEGER) - (Date.parse(closeDate(b) || "") || Number.MAX_SAFE_INTEGER);
      });
  }, [publications, simeBoard.items, now, matchResult]);

  const localCalls = useMemo(() => [...publications, ...simeBoard.items]
    .filter(item => item.kind === "vacante" && hasOfficialTopic(item, "LLAMADO_ABIERTO") && isOpen(item, now))
    .sort((a, b) => (Date.parse(closeDate(a) || "") || Number.MAX_SAFE_INTEGER) - (Date.parse(closeDate(b) || "") || Number.MAX_SAFE_INTEGER)), [publications, simeBoard.items, now]);

  const calls = useMemo(() => {
    const merged = [...boards.llamados.items];
    for (const item of localCalls) if (!merged.some(other => sameOpportunity(item, other))) merged.push(item);
    return merged.sort((a, b) => (Date.parse(closeDate(a) || "") || Number.MAX_SAFE_INTEGER) - (Date.parse(closeDate(b) || "") || Number.MAX_SAFE_INTEGER));
  }, [boards.llamados.items, localCalls]);

  const relevant = (item: Publication) => {
    const result = matchResult(item);
    return result.status !== "unconfigured" && result.score >= Math.max(0, profile?.personal_match_threshold ?? 60);
  };
  const visibleSime = profileOnly ? sime.filter(relevant) : sime;
  const visibleCalls = profileOnly ? calls.filter(relevant) : calls;
  const opportunities = track === "sime" ? visibleSime : visibleCalls;
  const allOpportunities = track === "sime" ? sime : calls;
  const selected = allOpportunities.find(item => item.id === selectedId) || allOpportunities[0] || null;
  const selectedAct = selected ? linkedActFor(selected, boards.actos.items) : null;
  const selectedChecks = selected ? checks[selected.id] || [] : [];
  const tracking = selected ? designations.find(item => item.publication_id === selected.id) : undefined;

  const lastUpdatedAt = useMemo(() => {
    const values = [boards.llamados.lastUpdatedAt, boards.actos.lastUpdatedAt].filter((value): value is string => Boolean(value));
    return values.sort((a, b) => Date.parse(b) - Date.parse(a))[0] || null;
  }, [boards]);

  const toggleCheck = (id: string) => {
    if (!selected) return;
    const current = checks[selected.id] || [];
    const next = current.includes(id) ? current.filter(value => value !== id) : [...current, id];
    const updated = { ...checks, [selected.id]: next };
    setChecks(updated);
    try { localStorage.setItem("docentetuc-cargo-checklist", JSON.stringify(updated)); } catch { /* local preference only */ }
  };

  const milestones = useMemo(() => {
    const rows: { id: string; title: string; date: string; kind: "cierre" | "acto"; item: Publication }[] = [];
    for (const item of [...sime, ...calls]) {
      const close = closeDate(item);
      if (close && Date.parse(close) >= now.getTime()) rows.push({ id: `${item.id}:close`, title: item.title, date: close, kind: "cierre", item });
      const act = actDate(item);
      if (act && Date.parse(act) >= now.getTime()) rows.push({ id: `${item.id}:act`, title: `Acto · ${item.title}`, date: act, kind: "acto", item });
    }
    for (const act of boards.actos.items) {
      if (act.starts_at && Date.parse(act.starts_at) >= now.getTime()) rows.push({ id: act.id, title: act.title, date: act.starts_at, kind: "acto", item: act });
    }
    const seen = new Set<string>();
    return rows.filter(row => !seen.has(row.id) && seen.add(row.id)).sort((a, b) => Date.parse(a.date) - Date.parse(b.date)).slice(0, 6);
  }, [sime, calls, boards.actos.items, now]);

  const closeSoon = [...sime, ...calls].filter(item => {
    const days = dayDistance(closeDate(item));
    return days !== null && days >= 0 && days <= 7;
  }).length;

  const progress = selectedChecks.length;
  const officialAct = Boolean(selectedAct);
  const stepState = [
    { label: "Oportunidad elegida", detail: selected ? selected.title : "Elegí una oportunidad para empezar", done: Boolean(selected), official: false },
    { label: "Requisitos revisados", detail: selected ? "Checklist personal; la fuente oficial manda" : "Se habilita al elegir una oportunidad", done: selectedChecks.includes("read") && selectedChecks.includes("docs"), official: false },
    { label: "Inscripción o postulación", detail: tracking ? `Estado declarado: ${tracking.status}` : "Todavía no registraste este paso", done: Boolean(tracking && ["INSCRIPTO", "PRESENTARME", "FINALIZADO", "OBTENIDO"].includes(tracking.status)) || selectedChecks.includes("applied"), official: false },
    { label: "Acto de designación", detail: selectedAct ? formatDate(actDate(selectedAct) || selectedAct.starts_at, true) : "Sin acto vinculado de forma verificable", done: officialAct, official: true },
    { label: "Toma de posesión", detail: tracking?.status === "OBTENIDO" ? "Marcado por vos como obtenido" : "Se confirma con la fuente oficial", done: tracking?.status === "OBTENIDO", official: false },
  ];

  const opportunityCard = (item: Publication, index: number) => {
    const close = closeDate(item), open = openDate(item), act = linkedActFor(item, boards.actos.items);
    const result = matchResult(item), matched = result.status !== "unconfigured";
    const isSaved = savedMap.has(item.id), inAgenda = Boolean(savedMap.get(item.id)?.in_agenda);
    const selectedNow = selected?.id === item.id;
    return <article key={item.id} className={`dt13-opportunity ${selectedNow ? "is-selected" : ""}`}>
      <button type="button" onClick={() => setSelectedId(item.id)} className="dt13-opportunity-main" aria-pressed={selectedNow}>
        <span className="dt13-opportunity-index">{String(index + 1).padStart(2, "0")}</span>
        <span className="min-w-0 flex-1 text-left">
          <span className="dt13-opportunity-top">
            <Badge className="dt13-source-badge">{track === "sime" ? "SIME" : "Llamado abierto"}</Badge>
            {track === "sime" && !simeProcedureConfirmed(item) && <Badge className="dt13-pending-badge">Modalidad a confirmar</Badge>}
            {matched && <Badge className="dt13-match-badge">{result.score}% compatible</Badge>}
            {close && dayDistance(close) !== null && (dayDistance(close) as number) >= 0 && (dayDistance(close) as number) <= 3 && <Badge className="dt13-urgent-badge">{deadlineLabel(close)}</Badge>}
          </span>
          <strong className="dt13-opportunity-title">{item.title}</strong>
          <span className="dt13-opportunity-meta">
            <span>{juntaLabel(item)}</span>
            {item.character && <span>{item.character}</span>}
            {place(item) && <span><MapPin className="size-3" />{place(item)}</span>}
          </span>
          <span className="dt13-opportunity-dates">
            {open ? <span><CalendarClock className="size-3.5" />Abre {formatDate(open)}</span> : <span className="is-pending"><CircleHelp className="size-3.5" />Apertura no informada</span>}
            {close ? <span><Clock3 className="size-3.5" />{deadlineLabel(close)} · {formatDate(close)}</span> : <span className="is-pending"><CircleHelp className="size-3.5" />Cierre no informado</span>}
            {act ? <span className="is-confirmed"><BadgeCheck className="size-3.5" />Acto vinculado</span> : <span className="is-pending"><CircleHelp className="size-3.5" />Sin acto verificable</span>}
          </span>
        </span>
        <ChevronRight className={`size-5 shrink-0 transition ${selectedNow ? "rotate-90 text-[var(--accent-text)]" : "text-[var(--text-muted)]"}`} />
      </button>
      <div className="dt13-opportunity-actions">
        <button type="button" onClick={() => onOpen(item)} className="dt13-action-primary">Ver detalle <ArrowRight className="size-4" /></button>
        <button type="button" aria-pressed={isSaved} onClick={() => onSave(item, !isSaved)} className={`dt13-action-soft ${isSaved ? "is-on" : ""}`}><Star className={`size-4 ${isSaved ? "fill-current" : ""}`} />{isSaved ? "Guardada" : "Guardar"}</button>
        <button type="button" aria-pressed={inAgenda} onClick={() => onAgenda(item, !inAgenda)} className={`dt13-action-soft ${inAgenda ? "is-on" : ""}`}><CalendarDays className="size-4" />{inAgenda ? "En agenda" : "Agenda"}</button>
        <a href={item.official_url} target="_blank" rel="noreferrer" className="dt13-action-ghost">Fuente <ExternalLink className="size-4" /></a>
      </div>
    </article>;
  };

  return <div className="dt13-cargo">
    <section className="dt13-hero">
      <div className="dt13-hero-copy">
        <p className="dt13-eyebrow"><Compass className="size-4" /> Conseguir cargo</p>
        <h1>Tu próximo cargo, <span>paso a paso</span>.</h1>
        <p className="dt13-hero-lead">Un recorrido claro desde la oportunidad hasta la toma de posesión. Vas a ver qué está confirmado por la fuente oficial y qué falta publicar.</p>
        <div className="dt13-hero-actions">
          <button type="button" className="dt13-hero-cta" onClick={() => document.getElementById("dt13-oportunidades")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Ver oportunidades <ArrowRight className="size-4" /></button>
          <button type="button" className="dt13-hero-secondary" onClick={() => onView("perfil")}><UserRound className="size-4" />Ajustar mi perfil</button>
        </div>
        <div className="dt13-hero-stats" aria-label="Resumen de oportunidades">
          <span><strong>{sime.length}</strong> inscripciones SIME</span>
          <span><strong>{calls.length}</strong> llamados abiertos</span>
          <span><strong>{boards.actos.items.length}</strong> actos próximos</span>
          {closeSoon > 0 && <span className="is-warning"><strong>{closeSoon}</strong> cierran esta semana</span>}
        </div>
      </div>
      <div className="dt13-hero-art" aria-hidden="true">
        <span className="dt13-hero-orbit dt13-hero-orbit-a" />
        <span className="dt13-hero-orbit dt13-hero-orbit-b" />
        <span className="dt13-hero-node dt13-hero-node-a"><FileText className="size-5" /></span>
        <span className="dt13-hero-node dt13-hero-node-b"><ClipboardCheck className="size-5" /></span>
        <span className="dt13-hero-node dt13-hero-node-c"><BadgeCheck className="size-5" /></span>
        <span className="dt13-hero-card"><small>PRÓXIMO PASO</small><strong>{selected ? (selectedAct ? "Preparar el acto" : "Revisar requisitos") : "Elegir una oportunidad"}</strong><span>{selected ? formatDate(closeDate(selected)) || "Fecha a confirmar" : "Hay dos caminos posibles"}</span></span>
      </div>
    </section>

    <section className="dt13-tracks" aria-labelledby="dt13-tracks-title">
      <div className="dt13-section-heading"><div><p className="dt13-kicker">DOS CAMINOS, UN MISMO OBJETIVO</p><h2 id="dt13-tracks-title">¿Cómo se accede a un cargo?</h2></div><p>Elegí el recorrido que corresponde a la oportunidad. DocenteTuc no mezcla inscripciones con llamados.</p></div>
      <div className="dt13-track-grid">
        <button type="button" className={`dt13-track-card ${track === "sime" ? "is-active" : ""}`} onClick={() => setTrack("sime")} aria-pressed={track === "sime"}>
          <span className="dt13-track-icon"><BookOpenCheck className="size-6" /></span>
          <span className="dt13-track-copy"><span className="dt13-track-label">RECORRIDO A</span><strong>Inscripción por SIME</strong><small>Te inscribís en el período publicado. Después la Junta o SIME informa el acto de designación.</small></span>
          <span className="dt13-track-flow"><span>Inscripción</span><ChevronRight className="size-3" /><span>Acto</span><ChevronRight className="size-3" /><span>Posesión</span></span>
          <span className="dt13-track-count">{sime.length} disponibles <ArrowRight className="size-4" /></span>
        </button>
        <button type="button" className={`dt13-track-card ${track === "llamado" ? "is-active" : ""}`} onClick={() => setTrack("llamado")} aria-pressed={track === "llamado"}>
          <span className="dt13-track-icon is-mint"><Route className="size-6" /></span>
          <span className="dt13-track-copy"><span className="dt13-track-label">RECORRIDO B</span><strong>Llamado abierto</strong><small>La Junta publica una convocatoria con requisitos y fecha. Seguí la indicación oficial para presentarte o postularte.</small></span>
          <span className="dt13-track-flow"><span>Convocatoria</span><ChevronRight className="size-3" /><span>Acto</span><ChevronRight className="size-3" /><span>Posesión</span></span>
          <span className="dt13-track-count">{calls.length} vigentes <ArrowRight className="size-4" /></span>
        </button>
      </div>
      <p className="dt13-track-note"><Info className="size-4" />El campo «abierto» de una publicación no prueba por sí solo la modalidad de inscripción. Cuando la fuente no lo confirma, lo indicamos como pendiente.</p>
    </section>

    <div className="dt13-layout">
      <div className="dt13-main">
        <section id="dt13-oportunidades" className="dt13-panel" aria-labelledby="dt13-opportunities-title">
          <div className="dt13-panel-head">
            <div><p className="dt13-kicker">{track === "sime" ? "INSCRIPCIONES SIME" : "LLAMADOS ABIERTOS"}</p><h2 id="dt13-opportunities-title">{track === "sime" ? "Oportunidades para inscribirte" : "Convocatorias para presentarte"}</h2><p className="dt13-panel-sub">{loading ? "Cargando oportunidades…" : `${allOpportunities.length} oportunidades con información disponible. Ordenadas por compatibilidad y cierre.`}</p></div>
            {profile && <div className="dt13-toggle" role="group" aria-label="Filtrar oportunidades"><button type="button" aria-pressed={!profileOnly} onClick={() => setProfileOnly(false)}>Todas</button><button type="button" aria-pressed={profileOnly} onClick={() => setProfileOnly(true)}><Sparkles className="size-3.5" />Para mí</button></div>}
          </div>
          {track === "sime" && simeBoard.error ? <p className="dt13-alert" role="alert">{simeBoard.error} <button type="button" onClick={() => { setBoards(current => ({ ...current, loading: true })); setRetry(value => value + 1); }}>Reintentar</button></p> : null}
          {boards.loading && track === "llamado" ? <div className="dt13-loading" role="status"><span /><span /><span /></div>
            : opportunities.length ? <div className="dt13-opportunity-list">{opportunities.slice(0, 6).map(opportunityCard)}</div>
            : <EmptyState icon={track === "sime" ? Compass : Search} title={profileOnly ? "No hay coincidencias con tu perfil" : track === "sime" ? "No hay inscripciones SIME abiertas en esta copia" : "No hay llamados abiertos vigentes"} text={profileOnly ? "Probá ver todas las oportunidades o completá tu perfil para afinar la búsqueda." : track === "sime" ? "La fuente puede tener un período cerrado o no haber publicado fechas verificables. Consultá SIME y volvé a revisar." : "No mostramos documentos sin vigencia confirmada como llamados activos. Podés revisar los documentos de Juntas para consultar."} />}
          <div className="dt13-panel-foot">
            <button type="button" className="dt13-link" onClick={() => onView(track === "sime" ? "vacantes" : "llamados")}>Ver catálogo completo <ArrowRight className="size-4" /></button>
            <button type="button" className="dt13-link" onClick={() => onView(track === "sime" ? "vacantes" : "llamados")}>Ver fechas y actos <CalendarDays className="size-4" /></button>
            {lastUpdatedAt && <span className="dt13-updated">Última actualización oficial: {formatDate(lastUpdatedAt, true)}</span>}
          </div>
        </section>

        <section className="dt13-panel" aria-labelledby="dt13-milestones-title">
          <div className="dt13-panel-head"><div><p className="dt13-kicker">AGENDA DEL PROCESO</p><h2 id="dt13-milestones-title">Próximos hitos</h2><p className="dt13-panel-sub">Cierres y actos con fecha informada. Agregalos a tu agenda para no perderlos.</p></div></div>
          {milestones.length ? <ol className="dt13-timeline">{milestones.map((row) => <li key={row.id} className={`dt13-timeline-item is-${row.kind}`}>
            <span className="dt13-timeline-dot" />
            <span className="dt13-timeline-date"><strong>{new Date(row.date).toLocaleDateString("es-AR", { day: "2-digit", timeZone: TZ })}</strong><small>{new Date(row.date).toLocaleDateString("es-AR", { month: "short", timeZone: TZ })}</small></span>
            <button type="button" className="dt13-timeline-copy" onClick={() => onOpen(row.item)}><span className="dt13-timeline-kind">{row.kind === "cierre" ? "Cierre de inscripción" : "Acto de designación"}</span><strong>{row.title}</strong><small>{formatDate(row.date, true)} · {juntaLabel(row.item)}</small></button>
            <button type="button" aria-label={`Agregar ${row.title} a la agenda`} onClick={() => onAgenda(row.item, true)} className="dt13-timeline-action"><CalendarDays className="size-4" /></button>
          </li>)}</ol> : <p className="dt13-empty-line">No hay cierres ni actos con fecha futura verificada en esta copia. Revisá las fuentes oficiales.</p>}
        </section>

        <section className="dt13-panel" aria-labelledby="dt13-actos-title">
          <div className="dt13-panel-head"><div><p className="dt13-kicker">DESPUÉS DE LA INSCRIPCIÓN</p><h2 id="dt13-actos-title">Actos de designación próximos</h2><p className="dt13-panel-sub">Fechas informadas por SIME y las Juntas. Verificá siempre horario y modalidad en la fuente.</p></div><button type="button" className="dt13-link" onClick={() => onView("actos")}>Ver todos <ArrowRight className="size-4" /></button></div>
          {boards.actos.error ? <p className="dt13-alert" role="alert">{boards.actos.error} <button type="button" onClick={() => { setBoards(current => ({ ...current, loading: true })); setRetry(value => value + 1); }}>Reintentar</button></p>
            : boards.actos.items.length ? <div className="dt13-act-grid">{boards.actos.items.slice(0, 4).map((act) => <article key={act.id} className="dt13-act-card">
              <span className="dt13-act-date"><strong>{act.starts_at ? new Date(act.starts_at).toLocaleDateString("es-AR", { day: "2-digit", timeZone: TZ }) : "--"}</strong><small>{act.starts_at ? new Date(act.starts_at).toLocaleDateString("es-AR", { month: "short", timeZone: TZ }) : "s/f"}</small></span>
              <div className="min-w-0 flex-1"><span className="dt13-act-junta">{juntaLabel(act)}</span><h3>{act.title.replace(/^Acto de designación · /, "")}</h3><p>{formatDate(act.starts_at, true) || "Fecha no informada"}{place(act) ? ` · ${place(act)}` : ""}</p></div>
              <div className="dt13-act-actions"><button type="button" onClick={() => onOpen(act)}>Ver</button><a href={act.official_url} target="_blank" rel="noreferrer" aria-label="Abrir fuente oficial"><ExternalLink className="size-4" /></a></div>
            </article>)}</div>
            : <p className="dt13-empty-line">No hay actos de designación próximos con fecha verificada en esta copia.</p>}
        </section>
      </div>

      <aside className="dt13-side" aria-label="Tu recorrido y detalle de la oportunidad">
        <section className="dt13-journey">
          <div className="dt13-journey-head"><div><p className="dt13-kicker">TU RECORRIDO</p><h2>De la oportunidad al cargo</h2></div><span className="dt13-progress-ring" style={{ "--dt-progress": `${Math.round(progress / CHECKLIST.length * 100)}%` } as CSSProperties}><strong>{Math.round(progress / CHECKLIST.length * 100)}%</strong></span></div>
          <p className="dt13-journey-note">Progreso personal. No es un estado oficial de inscripción.</p>
          <ol className="dt13-steps">{stepState.map((step, index) => <li key={step.label} className={`${step.done ? "is-done" : ""} ${step.official ? "is-official" : ""}`}>
            <span className="dt13-step-marker">{step.done ? <Check className="size-4" /> : index + 1}</span>
            <span className="dt13-step-copy"><strong>{step.label}</strong><small>{step.detail}</small></span>
            {step.official && <span className="dt13-step-tag"><ShieldCheck className="size-3" />Oficial</span>}
          </li>)}</ol>
          {selected && <div className="dt13-journey-actions"><button type="button" className="dt13-action-primary" onClick={() => onOpen(selected)}>Abrir oportunidad <ArrowRight className="size-4" /></button><button type="button" className="dt13-action-soft" onClick={() => onView("agenda")}><CalendarDays className="size-4" />Mi agenda</button></div>}
        </section>

        {selected ? <section className="dt13-detail">
          <div className="dt13-detail-head"><div><p className="dt13-kicker">OPORTUNIDAD SELECCIONADA</p><h2>{selected.title}</h2><p>{juntaLabel(selected)}{selected.character ? ` · ${selected.character}` : ""}</p></div><Badge className="dt13-source-badge">{track === "sime" ? "SIME" : "Llamado"}</Badge>
            {track === "sime" && !simeProcedureConfirmed(selected) && <Badge className="dt13-pending-badge">Modalidad a confirmar</Badge>}</div>
          <div className="dt13-facts">
            <div><span>Apertura</span><strong>{formatDate(openDate(selected)) || "No informada"}</strong><small>{openDate(selected) ? "Dato de la fuente" : "Pendiente de publicación"}</small></div>
            <div><span>Cierre</span><strong>{formatDate(closeDate(selected)) || "No informado"}</strong><small>{closeDate(selected) ? deadlineLabel(closeDate(selected)) : "Pendiente de publicación"}</small></div>
            <div><span>Modalidad</span><strong>{factValue(officialMetadata(selected)?.facts.modality) || (track === "sime" ? "Inscripción SIME" : "Según la convocatoria")}</strong><small>{factIsReported(officialMetadata(selected)?.facts.modality) ? "Confirmada por la fuente" : "Revisá la fuente oficial"}</small></div>
            <div><span>Lugar</span><strong>{place(selected) || "No informado"}</strong><small>{place(selected) ? "Dato de la fuente" : "Pendiente de publicación"}</small></div>
          </div>
          {track === "sime" && !simeProcedureConfirmed(selected) && <p className="dt13-manual-note"><Info className="size-4" />La fuente no confirma si la inscripción es online. El campo «abierto» por sí solo no prueba la modalidad: revisá la publicación oficial antes de actuar.</p>}
          <div className={`dt13-act-link ${selectedAct ? "is-linked" : ""}`}>
            <span className="dt13-act-link-icon">{selectedAct ? <BadgeCheck className="size-5" /> : <CircleHelp className="size-5" />}</span>
            <div><strong>{selectedAct ? "Acto vinculado de forma verificable" : "Sin acto vinculado todavía"}</strong><p>{selectedAct ? `${formatDate(actDate(selectedAct) || selectedAct.starts_at, true)}${place(selectedAct) ? ` · ${place(selectedAct)}` : ""}` : "No inventamos una relación. Cuando la fuente publique el acto, aparecerá acá."}</p></div>
            {selectedAct && <button type="button" onClick={() => onOpen(selectedAct)}>Ver acto</button>}
          </div>
          <div className="dt13-checklist">
            <div className="dt13-checklist-head"><div><h3>Antes de avanzar</h3><p>Checklist personal. No reemplaza los requisitos oficiales.</p></div><span>{progress}/{CHECKLIST.length}</span></div>
            {CHECKLIST.map((item) => <button key={item.id} type="button" aria-pressed={selectedChecks.includes(item.id)} onClick={() => toggleCheck(item.id)} className={selectedChecks.includes(item.id) ? "is-checked" : ""}><span className="dt13-check">{selectedChecks.includes(item.id) && <Check className="size-3.5" />}</span><span>{item.label}</span></button>)}
          </div>
          <details className="dt13-instructions">
            <summary><FileText className="size-4" />Qué dice la fuente oficial <ChevronRight className="size-4" /></summary>
            <p>{instructions(selected) || "La fuente no detalla requisitos ni instrucciones en esta copia. Abrí la publicación oficial antes de actuar."}</p>
            <div className="dt13-instructions-links"><a href={selected.official_url} target="_blank" rel="noreferrer">Abrir publicación oficial <ExternalLink className="size-4" /></a>{selectedAct && <a href={selectedAct.official_url} target="_blank" rel="noreferrer">Abrir acto <ExternalLink className="size-4" /></a>}</div>
          </details>
          {tracking && <p className="dt13-manual-note"><Info className="size-4" />Tu seguimiento «{tracking.status}» es un dato declarado por vos, no un estado confirmado por SIME o la Junta.</p>}
        </section> : <section className="dt13-detail dt13-detail-empty"><EmptyState icon={Compass} title="Elegí una oportunidad" text="Al seleccionar una tarjeta vas a ver fechas, requisitos, acto vinculado y tu checklist personal." /></section>}

        <section className="dt13-help">
          <p className="dt13-kicker">FUENTES OFICIALES</p>
          <h2>Antes de inscribirte</h2>
          <p>DocenteTuc ordena la información, pero la fuente oficial siempre prevalece. Confirmá período, requisitos, horario y lugar.</p>
          <div className="dt13-help-links"><a href={SIME_PORTAL} target="_blank" rel="noreferrer"><span><strong>SIME</strong><small>Inscripciones y designaciones</small></span><ExternalLink className="size-4" /></a><a href={JUNTAS_PORTAL} target="_blank" rel="noreferrer"><span><strong>Juntas de Clasificación</strong><small>Padrones, comunicados y llamados</small></span><ExternalLink className="size-4" /></a></div>
        </section>
      </aside>
    </div>

    <footer className="dt13-footer"><ShieldCheck className="size-5" /><p><strong>Información verificable, sin inventar vinculaciones.</strong> Las relaciones entre oportunidad y acto solo se muestran cuando la fuente comparte un identificador oficial. Los estados personales se identifican como declarados por vos.</p></footer>
  </div>;
}
