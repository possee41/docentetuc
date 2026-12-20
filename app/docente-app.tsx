"use client";

import { PadronesSection } from "@/components/padrones-section";
import { JuntaRevisions } from "@/components/juntas-revisions";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { Bell, BookOpen, BriefcaseBusiness, CalendarDays, ChevronRight, CircleUserRound, Clock3, Compass, Download, ExternalLink, GraduationCap, Home, Mail, MapPin, MessagesSquare, Moon, Newspaper, Phone, RefreshCw, Search, SlidersHorizontal, Sparkles, Star, Sun, SunMoon, WifiOff, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Toaster } from "@/components/ui/sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AIWidget, AppBackground } from "@/components/app-chrome";
import type { AIContext } from "@/components/app-chrome";
import { DocenteTucAIChatPanel } from "@/components/docentetuc-ai-panel";
import type { AIAssistantAction } from "@/components/docentetuc-ai-panel";
import { toast } from "sonner";
import { designationRoleFromTitle, isEligibleForPersonalizedHome, isEligibleMatchResult, profileMatch } from "@/lib/matching";
import { isGeneralNotice } from "@/lib/notice-classification";
import type { MatchResult } from "@/lib/matching";
import { safeDate } from "@/lib/safe-date";
import { canScheduleTrainingReminder, fdciCatalogSummary, isClosingSoon, isFdciUpcomingOpening, isUrgentOpening, openingCountdown, parseTrainingMetadata, removeRedundantCourseFallbacks, summaryText, trainingReminderKey } from "@/lib/training";
import { calendarDayDistance, compareHomePriority, homePriority, homeTrainingEnrollmentRank, registrationState } from "@/lib/home-dashboard";
import { DESIGNATION_STATUSES, designationFacts } from "@/lib/designations";
import { TUCUMAN_CIRCUITS } from "@/lib/circuits";
import { OFFICIAL_CHARACTERS, OFFICIAL_JUNTAS, matchesCharacter, matchesJunta, normalizeJunta, normalizeSearchText } from "@/lib/juntas";
import type { DesignationTracking } from "@/lib/types";
import type { AppData, ManualEvent, Notice, Profile, Publication, Saved, SyncStatus, TrainingReminder } from "@/lib/types";
import { combineAppData } from "@/lib/app-data";
import type { PrivateAppData } from "@/lib/app-data";
import { usefulMetadata } from "@/lib/useful-information";
import { licenseForms } from "@/lib/license-forms";
import { canRecommendCurrentPublication, publicationLifecycle } from "@/lib/publication-lifecycle";
import { designationEmptyState, hasDesignationProfilePreferences } from "@/lib/designation-state";
import { AppHeader, BottomNavigation, Card, CompatibilityBadge, EmptyState, FilterChip, StatusBadge } from "@/components/docentetuc-ui";
import { privateAccessState } from "@/lib/private-access-state";
import { privateLoadFailure } from "@/lib/private-load-failure";
import type { InstallationSecurity, PrivateAccessStatus } from "@/lib/private-access-state";
import { Agenda, ManualEventDialog } from "@/components/teacher-agenda";
import { HomeNewsCarousel } from "@/components/home-banner-context";
import { HomeFdciOpenings } from "@/components/home-fdci-openings";
import { InstallExperienceProvider, InstallInvitation, InstallNavButton } from "@/components/install-experience";
import { PublicProfileSection } from "@/components/public-profile-section";
import { AccountSignInSection } from "@/components/account-sign-in-section";
import { GoogleAccountPhoto } from "@/components/google-account-photo";
import { GlobalPublicationSearch } from "@/components/global-publication-search";
import { ConseguirCargo } from "@/components/conseguir-cargo";
import { usePersonalizedCatalog } from "@/components/use-personalized-catalog";
import { useTrainingCatalog } from "@/components/use-training-catalog";
import { publicationCircuitMatch, publicationMatchesQuery, publicationSearchText, trainingPlatform, type PersonalFilters } from "@/lib/personalized-filters";
import { useSimeCatalog } from "@/components/use-sime-catalog";
import { enrollmentForDisplay, isFinishedTrainingForDisplay, matchProfileFromUser, publicationForMatch, publicationLifecycleForDisplay } from "@/lib/personalized-catalog";
import type { PublicationSearchKind } from "@/lib/publication-search";
import { HomeLatestNews, PublicNewsSection } from "@/components/public-news";
import { AppSidebar, AppSidebarEdge, AppSidebarTrigger, navigation, useAppSidebarState } from "@/components/app-sidebar";
import { PrimaryNavigation, TopbarBrand, TopbarContext, TopbarSearch } from "@/components/app-topbar";
import type { AppView as View } from "@/components/app-sidebar";
import { deviceRequestHeaders } from "@/lib/device-user";
import { filterForNavigation, sectionUrl, shouldRevalidateAccount, viewFromSection } from "@/lib/app-navigation";
import { isSimeRegistrationAction, simeVacancyActionUrl, SIME_VACANCY_INSCRIPTION_URL } from "@/lib/sime-vacancy-links";
import { boardItems } from "@/lib/board-view";
import { useFdciCatalogPilot, FdciCatalogPilotBanner, isFdciCatalogOnly } from "@/components/fdci-catalog-pilot";
import { sourceHealth } from "@/lib/source-health";
import type { BoardView } from "@/lib/board-view";
import { padronAccess } from "@/lib/padron-documents";
import { eventDate as officialEventDate, hasOfficialTopic, officialDestination, officialMetadata, officialPositionsLabel, readMetadata } from "@/lib/official-publication";
import { officialSavedLookup, resolveOfficialAlias } from "@/lib/official-reconciliation";
import { isRecentComunicado, tucumanCalendarDay } from "@/lib/recent-comunicados";
import { OfficialPublicationDetails, OfficialPublicationSummary } from "@/components/official-publication-details";
import type { AdminNotice } from "@/lib/admin-notices";
import { nextThemeChange, parseThemePreference, resolveTheme, THEME_STORAGE_KEY, type ResolvedTheme, type ThemePreference } from "@/lib/theme";

const viewTitles: Record<View, [string, string]> = {
  inicio: ["Inicio", "Lo más relevante según tus preferencias"], cargo: ["Conseguir cargo", "El recorrido completo, desde la oportunidad hasta la toma de posesión"], busqueda: ["Buscar", "Publicaciones públicas de DocenteTuc"], noticias: ["Noticias", "Actualidad docente revisada"], vacantes: ["Inscripciones SIME", "Pedidos de cobertura publicados en SIME"],
  capacitaciones: ["Capacitaciones", "Formación docente"], junta: ["Consultas oficiales", "Padrones, comunicados y fuentes de las Juntas"],
  padrones: ["Padrones", "Listados y puntajes oficiales por Junta"], comunicados: ["Últimas novedades de Comunicados", "Documentos y avisos oficiales de las Juntas"],
  actos: ["Actos de designación", "Fechas informadas por SIME y las Juntas; verificar horario y modalidad"], llamados: ["Llamados abiertos", "Convocatorias oficiales según el procedimiento; verificar requisitos y vigencia"],
  informacion: ["Información útil", "Organismos, trámites y servicios oficiales organizados por necesidad"],
  agenda: ["Agenda docente", "Fechas y vencimientos de las publicaciones"], alertas: ["Alertas", "Novedades detectadas sin duplicados"],
  guardados: ["Mis guardados", "Publicaciones que elegiste conservar"], perfil: ["Tu perfil docente", "Preferencias usadas para ordenar la información"], cuentas: ["Cuentas y accesos", "Gestioná la identidad DocenteTuc y los servicios externos"],
  comunidad: ["Comunidad Docente", "Preguntá, compartí y ayudá a otros docentes"],
};
const SIME_LOGIN = "https://sime.educaciontuc.gov.ar/Login/Login";
const FDCI_LOGIN = "https://capacitaciondocente.educaciontuc.gov.ar/docentes";
const INFOD_LOGIN = "https://aulastic.infd.edu.ar/";
const EDUCATION_LEVELS = ["Inicial", "Primario", "Secundario", "Superior"];

const normalize = (value = "") => value.toLocaleLowerCase("es").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
function useTucumanDay() {
  const [day, setDay] = useState(() => tucumanCalendarDay());
  useEffect(() => {
    const refresh = () => setDay(tucumanCalendarDay());
    let first = Date.now(), last = first + 27 * 60 * 60 * 1000;
    while (first + 1 < last) {
      const middle = Math.floor((first + last) / 2);
      if (tucumanCalendarDay(new Date(middle)) === day) first = middle;
      else last = middle;
    }
    const timer = window.setTimeout(refresh, Math.max(100, last - Date.now() + 100));
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", refresh); window.removeEventListener("focus", refresh); };
  }, [day]);
  return day;
}
const publicationLabel = (item: Publication) => hasOfficialTopic(item, "CLASIFICACION_PENDIENTE") ? "PROCEDIMIENTO PENDIENTE DE VERIFICAR" : officialMetadata(item)?.entity === "event" ? "ACTO DE DESIGNACIÓN" : hasOfficialTopic(item, "LLAMADO_ABIERTO") ? "LLAMADO ABIERTO" : hasOfficialTopic(item, "INSCRIPCION_SIME") ? "INSCRIPCIÓN SIME" : item.kind === "capacitacion" ? "CAPACITACIÓN" : item.category.toUpperCase();
const isSimeVacancyAction = (item: Publication) => item.kind === "vacante" || officialMetadata(item)?.entity === "event" || hasOfficialTopic(item, "ACTO_DESIGNACION");
const simeActionLabel = (item: Publication, unverified = false) => {
  const lifecycle = publicationLifecycleForUI(item);
  const finalizada = item.status === "finalizada" || lifecycle === "CLOSED" || lifecycle === "EXPIRED" || lifecycle === "REMOVED_FROM_SOURCE";
  if (officialMetadata(item)?.entity === "event" || hasOfficialTopic(item, "ACTO_DESIGNACION")) return "Consultar designación";
  if (hasOfficialTopic(item, "LLAMADO_ABIERTO")) return "Consultar llamado oficial";
  if (hasOfficialTopic(item, "INSCRIPCION_SIME")) return finalizada ? "Ver detalle oficial" : !unverified && lifecycle === "ACTIVE" ? "Inscribirme en SIME" : "Consultar vacante en SIME";
  if (hasOfficialTopic(item, "CLASIFICACION_PENDIENTE")) return "Consultar vacante en SIME";
  return finalizada ? "Ver detalle oficial" : "Consultar vacante en SIME";
};
const simeCodeForPublication = (item?: Pick<Publication, "metadata"> | null) => {
  if (!item?.metadata) return "";
  try { const parsed = JSON.parse(item.metadata) as { simeCode?: unknown }; return typeof parsed.simeCode === "string" ? parsed.simeCode.trim() : ""; } catch { return ""; }
};
const apiHeaders = (json = false) => {
  return deviceRequestHeaders(localStorage.getItem("docentetuc-device-id"), json);
};
const dateLabel = (value: string | null, withTime = false) => { const dateOnly = Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value)), date = safeDate(dateOnly ? `${value}T12:00:00-03:00` : value); return date ? new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Tucuman", day: "2-digit", month: "short", ...(withTime && !dateOnly ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}) }).format(date) : "Sin fecha informada"; };
const tucumanDay = (value: Date | string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Tucuman" }).format(typeof value === "string" ? new Date(value) : value);
const opensToday = (item: Publication) => { const opens = parseTrainingMetadata(item.metadata)?.registrationOpensAt; return Boolean(opens && tucumanDay(opens) === tucumanDay(new Date())); };
const healthNameForPublication = (item: Publication) => item.source === "Padrones y Comunicados" ? officialMetadata(item)?.sourceCategory || item.category : item.source;
const healthForPublication = (item: Publication, sync: SyncStatus[]) => sync.find((source) => source.source === healthNameForPublication(item));
const publicationLifecycleForUI = publicationLifecycleForDisplay;
const enrollmentForUI = enrollmentForDisplay;
const enrollmentLabel = (item: Publication, now = new Date()) => {
  if (isFinishedTrainingForDisplay(item, now)) return "Capacitación finalizada";
  const state = enrollmentForUI(item, now), tentative = parseTrainingMetadata(item.metadata)?.dateStatus === "tentative";
  return state === "PROXIMAMENTE" ? tentative ? "Preinscripción prevista · fecha tentativa" : "Próximamente"
    : state === "ABRE_HOY" ? tentative ? "Apertura prevista hoy · confirmar en fuente" : "Abre hoy"
    : state === "ABIERTA" ? "Inscripción abierta" : state === "SIN_CUPO" ? "Sin cupos disponibles" : state === "CERRADA" ? item.status === "en curso" ? "En cursado — inscripción cerrada" : item.status === "finalizada" ? "Finalizado — inscripción cerrada" : "Inscripción cerrada" : "Fecha de inscripción no confirmada";
};
const lifecycleLabel = (status: ReturnType<typeof publicationLifecycle>) => ({ ACTIVE: "Vigente", UPCOMING: "Próxima apertura", CLOSED: "Cerrada", EXPIRED: "Vencida", REMOVED_FROM_SOURCE: "Ya no aparece en la fuente", UNKNOWN: "Estado sin confirmar" })[status];

export default function DocenteApp({ initialSection }: { initialSection?: string }) {
  const router = useRouter();
  const sidebar = useAppSidebarState(false);
  const [, refreshTime] = useState(0);
  useEffect(() => {
    const tick = () => refreshTime((value) => value + 1);
    const timer = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  const [data, setData] = useState<AppData | null>(null);
  const publicData = useRef<AppData | null>(null);
  const privateData = useRef<PrivateAppData | null>(null);
  const publicLoadSequence = useRef(0);
  const privateLoadSequence = useRef(0);
  const publicLoadProblem = useRef("");
  const privateLoadProblem = useRef("");
  const [privateAccess, setPrivateAccess] = useState<PrivateAccessStatus>("checking");
  const privateReady = privateAccess === "ready";
  const [accountPhoto, setAccountPhoto] = useState<{ authenticated: boolean; image: string | null }>({ authenticated: false, image: null });
  const [installationSecurity, setInstallationSecurity] = useState<InstallationSecurity>("unavailable");
  const [installationBootstrapComplete, setInstallationBootstrapComplete] = useState(false);
  const [view, setViewState] = useState<View>(() => viewFromSection(initialSection));
  const viewRef = useRef(view);
  useEffect(() => { viewRef.current = view; }, [view]);
  const [query, setQuery] = useState("");
  const [searchKind, setSearchKind] = useState<PublicationSearchKind>("all");
  const [designationQuery, setDesignationQuery] = useState("");
  const [filter, setFilter] = useState(() => ["capacitaciones", "vacantes"].includes(viewFromSection(initialSection)) ? "todas" : "para-mi");
  const trainingFilterRef = useRef("todas");
  useEffect(() => { if (view === "capacitaciones") trainingFilterRef.current = filter; }, [view, filter]);
  const [juntaFilter, setJuntaFilter] = useState<(typeof OFFICIAL_JUNTAS)[number]["id"] | "todas">("todas");
  const [designationCircuit, setDesignationCircuit] = useState("todos");
  const [character, setCharacter] = useState("todos");
  const [trainingDate, setTrainingDate] = useState("");
  const [trainingCircuit, setTrainingCircuit] = useState("todos");
  const [trainingSource, setTrainingSource] = useState("todas");
  const [trainingCompatibility, setTrainingCompatibility] = useState("todas");
  const [trainingSort, setTrainingSort] = useState("recommended");
  const [selected, setSelected] = useState<Publication | null>(null);
  const [reminderPublication, setReminderPublication] = useState<Publication | null>(null);
  const [reminderAdvances, setReminderAdvances] = useState<number[]>([10080, 4320, 1440, 60, 0]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [offline, setOffline] = useState(false);
  const installationBootstrapStarted = useRef(false);
  const [theme, setTheme] = useState<ThemePreference>("auto");
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>("light");
  const [aiMode, setAIMode] = useState<"closed" | "minimized" | "expanded">("closed");
  const [aiContext, setAIContext] = useState<AIContext>({ type: "inicio", title: viewTitles.inicio[0] });
  const [returnPublication, setReturnPublication] = useState<Publication | null>(null);
  const [trackingPublication, setTrackingPublication] = useState<Publication | null>(null);
  const [agendaPublication, setAgendaPublication] = useState<Publication | null>(null);
  const [agendaAt, setAgendaAt] = useState("");
  const [agendaNotes, setAgendaNotes] = useState("");
  const [agendaReminder, setAgendaReminder] = useState("one_day");
  const [manualEvent, setManualEvent] = useState<ManualEvent | null | "new">(null);
  const [manualEventDate, setManualEventDate] = useState("");
  const [agendaFocusAt, setAgendaFocusAt] = useState("");
  const loadRef = useRef<(showLoading?: boolean) => Promise<void>>(async () => {});
  const previousAccountView = useRef<View | null>(null);
  const accountRevalidationInFlight = useRef(false);
  const [navigationRestored, setNavigationRestored] = useState(false);
  const setView = useCallback((target: View) => {
    if (target === "comunidad") { router.push("/comunidad"); return; }
    const url = sectionUrl(target);
    if (`${location.pathname}${location.search}${location.hash}` !== url) {
      history.pushState({ ...history.state, docentetuc: undefined, publicationId: undefined, usefulCategory: undefined }, "", url);
    }
    setViewState(target);
  }, [router]);
  const restoreNavigation = useCallback((section: View) => {
    const saved = history.state?.docentetuc as Record<string, unknown> | undefined;
    const text = (value: unknown, fallback = "") => typeof value === "string" ? value.slice(0, 200) : fallback;
    if (saved?.section !== section) return;
    setQuery(text(saved.query));
    setDesignationQuery(text(saved.designationQuery));
    setFilter(text(saved.filter, ["capacitaciones", "vacantes", "informacion", "junta", "padrones", "comunicados", "actos", "llamados"].includes(section) ? "todas" : "para-mi"));
    setJuntaFilter(text(saved.juntaFilter, "todas") as typeof juntaFilter);
    setDesignationCircuit(text(saved.designationCircuit, "todos"));
    setCharacter(text(saved.character, "todos"));
    setTrainingDate(text(saved.trainingDate));
    setTrainingCircuit(text(saved.trainingCircuit, "todos"));
    setTrainingSource(text(saved.trainingSource, "todas"));
    setTrainingCompatibility(text(saved.trainingCompatibility, "todas"));
    setTrainingSort(text(saved.trainingSort, "recommended"));
  }, []);
  useEffect(() => {
    queueMicrotask(() => { const section = viewFromSection(new URLSearchParams(location.search).get("section") || undefined); setViewState(section); restoreNavigation(section); setNavigationRestored(true); });
  }, [restoreNavigation]);
  useEffect(() => {
    if (!navigationRestored) return;
    history.replaceState({ ...history.state, docentetuc: { section: view, query, designationQuery, filter, juntaFilter, designationCircuit, character, trainingDate, trainingCircuit, trainingSource, trainingCompatibility, trainingSort } }, "", location.href);
  }, [navigationRestored, view, query, designationQuery, filter, juntaFilter, designationCircuit, character, trainingDate, trainingCircuit, trainingSource, trainingCompatibility, trainingSort]);
  const refreshAccountPhoto = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/status", { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error("No se pudo consultar el estado de la cuenta.");
      const status = await response.json() as { authenticated?: unknown; image?: unknown };
      setAccountPhoto({ authenticated: Boolean(status.authenticated), image: typeof status.image === "string" ? status.image : null });
    } catch {
      // A transient auth/D1 outage must not visually sign the user out.
    }
  }, []);
  useEffect(() => { const openProfile = () => setView("perfil"); window.addEventListener("docentetuc:open-profile", openProfile); return () => window.removeEventListener("docentetuc:open-profile", openProfile); }, [setView]);
  useEffect(() => {
    queueMicrotask(() => { void refreshAccountPhoto(); });
    window.addEventListener("docentetuc:refresh-auth-status", refreshAccountPhoto);
    return () => window.removeEventListener("docentetuc:refresh-auth-status", refreshAccountPhoto);
  }, [refreshAccountPhoto]);
  const openPublication = (publication: Publication) => { const canonical = resolveOfficialAlias(publication, data?.publications || []); setData(current => !isFdciCatalogOnly(publication) && current && !current.publications.some(item => item.id === canonical.id) ? { ...current, publications: [...current.publications, canonical] } : current); setSelected(canonical); history.pushState({ ...history.state, publicationId: canonical.id }, "", `#publicacion-${encodeURIComponent(canonical.id)}`); };
  const closePublication = () => { if (history.state?.publicationId) history.back(); else setSelected(null); };

  const resolveDeepLink = useCallback((publications: Publication[]) => {
    const deepLinkId = new URLSearchParams(location.search).get("publication");
    if (!deepLinkId) return;
    const show = (item: Publication) => {
      const canonical = resolveOfficialAlias(item, publications);
      const destination = canonical.kind === "capacitacion" ? "capacitaciones" : canonical.kind === "informacion" ? "informacion" : officialDestination(canonical);
      setData(current => current && !current.publications.some(row => row.id === canonical.id) ? { ...current, publications: [...current.publications, canonical] } : current);
      setSelected(canonical);
      setViewState(destination);
      history.replaceState({ ...history.state, docentetuc: undefined }, "", sectionUrl(destination));
    };
    const loaded = publications.find((item) => item.id === deepLinkId);
    if (loaded) { show(loaded); return; }
    void fetch(`/api/search?id=${encodeURIComponent(deepLinkId)}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) })
      .then(response => response.ok ? response.json() as Promise<{ items: Publication[] }> : null)
      .then(result => { if (result?.items[0]) show(result.items[0]); })
      .catch(() => {});
  }, []);

  const refreshLoadError = useCallback(() => setLoadError(privateLoadProblem.current || publicLoadProblem.current), []);

  const loadPublic = useCallback(async () => {
    const requestId = ++publicLoadSequence.current;
    try {
      const response = await fetch("/api/public-app", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error("Public source unavailable");
      const result = await response.json() as AppData;
      if (requestId !== publicLoadSequence.current) return false;
      publicData.current = result;
      publicLoadProblem.current = "";
      setData(combineAppData(result, privateData.current));
      refreshLoadError();
      resolveDeepLink(result.publications);
      try { localStorage.setItem("docentetuc-public-data-v1", JSON.stringify(result)); } catch { /* The live public response remains usable without offline storage. */ }
      return true;
    } catch {
      if (requestId !== publicLoadSequence.current) return false;
      if (publicData.current) {
        publicLoadProblem.current = "No pudimos actualizar las fuentes. Mostramos la última copia pública disponible.";
        refreshLoadError();
        return false;
      }
      const cached = localStorage.getItem("docentetuc-public-data-v1");
      if (cached) {
        try {
          const stored = JSON.parse(cached) as AppData;
          publicData.current = stored;
          publicLoadProblem.current = "No pudimos actualizar las fuentes. Mostramos la última copia pública disponible.";
          setData(combineAppData(stored, privateData.current));
          resolveDeepLink(stored.publications);
          refreshLoadError();
          return false;
        } catch { /* Ignore an invalid public cache. */ }
      }
      publicLoadProblem.current = "No pudimos cargar la información pública. Intentá nuevamente.";
      refreshLoadError();
      return false;
    } finally { if (requestId === publicLoadSequence.current) setLoading(false); }
  }, [refreshLoadError, resolveDeepLink]);
  useEffect(() => { queueMicrotask(() => { void loadPublic(); }); }, [loadPublic]);

  const load = useCallback(async (showLoading = true) => {
    const requestId = ++privateLoadSequence.current;
    setPrivateAccess(current => current === "ready" ? "ready" : "checking");
    privateLoadProblem.current = "";
    refreshLoadError();
    if (showLoading) setLoading(true);
    try {
      const response = await fetch("/api/app", { cache: "no-store", headers: apiHeaders(), signal: AbortSignal.timeout(15000) });
      if (requestId !== privateLoadSequence.current) return;
      if (response.status === 401) { privateData.current = null; privateLoadProblem.current = import.meta.env.DEV ? "No se pudo verificar esta instalación en la D1 local. Si pertenece a otra base de prueba, podés iniciar una nueva desde Cuentas y accesos; sus datos no se borran." : "No se pudo verificar esta instalación o su cuenta. Sus datos privados se conservaron; iniciá sesión con la cuenta vinculada o contactá a soporte."; setPrivateAccess("unauthorized"); setData(publicData.current); refreshLoadError(); return; }
      if (response.status === 503) {
        const retained = privateLoadFailure(privateData.current);
        privateData.current = retained.data;
        privateLoadProblem.current = "El servicio de datos privados no responde temporalmente. Tu sesión y tus datos siguen conservados; reintentá en unos minutos.";
        setPrivateAccess(retained.access);
        setData(combineAppData(publicData.current, retained.data));
        refreshLoadError();
        return;
      }
      if (!response.ok) throw new Error("No se pudo cargar la información");
      const result = await response.json() as PrivateAppData;
      if (requestId !== privateLoadSequence.current) return;
      result.designations ||= []; result.manualEvents ||= []; result.personalPublications ||= []; if (result.profile) result.profile.roles ||= [];
      privateData.current = result;
      privateLoadProblem.current = "";
      setPrivateAccess("ready");
      setData(combineAppData(publicData.current, result));
      refreshLoadError();
    } catch { if (requestId === privateLoadSequence.current) { const retained = privateLoadFailure(privateData.current); privateData.current = retained.data; privateLoadProblem.current = "No pudimos cargar los datos privados en este momento. Tu sesión y los datos ya cargados se conservaron; intentá nuevamente."; setPrivateAccess(retained.access); setData(combineAppData(publicData.current, retained.data)); refreshLoadError(); } }
    finally { if (requestId === privateLoadSequence.current) setLoading(false); }
  }, [refreshLoadError]);

  const refreshSources = useCallback(async () => {
    setSyncing(true);
    try {
      const refreshed = await loadPublic();
      await loadRef.current(false);
      if (refreshed) toast.success("Información pública recargada");
    } finally { setSyncing(false); }
  }, [loadPublic]);

  useEffect(() => { loadRef.current = load; }, [load]);

  useEffect(() => {
    const previous = previousAccountView.current;
    previousAccountView.current = view;
    if (!shouldRevalidateAccount(previous, view, Boolean(privateLoadProblem.current), accountRevalidationInFlight.current)) return;
    accountRevalidationInFlight.current = true;
    void load(false).finally(() => { accountRevalidationInFlight.current = false; });
  }, [view, loadError, load]);

  useEffect(() => {
    document.querySelector(".app-background")?.scrollTo(0, 0);
  }, [view]);

  useEffect(() => {
    const preferred = parseThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
    queueMicrotask(() => setTheme(preferred));
    if (!installationBootstrapStarted.current) {
      installationBootstrapStarted.current = true;
      queueMicrotask(() => {
        void (async () => {
          try {
            const deviceId = localStorage.getItem("docentetuc-device-id");
            const headers = deviceId ? { "X-DocenteTuc-Device": deviceId } : undefined;
            const response = await fetch("/api/installations/credential", { method: "POST", credentials: "same-origin", headers, signal: AbortSignal.timeout(15000) });
            const result = await response.json().catch(() => ({})) as { status?: string; deviceId?: string };
            if ((result.status === "created" || result.status === "ready") && typeof result.deviceId === "string") {
              localStorage.setItem("docentetuc-device-id", result.deviceId);
              setInstallationSecurity("protected");
            } else if (result.status === "linked") {
              if (typeof result.deviceId === "string") localStorage.setItem("docentetuc-device-id", result.deviceId);
              setInstallationSecurity("linked");
            } else if (result.status === "recovery_required") {
              setInstallationSecurity("recovery_required");
            } else setInstallationSecurity("unavailable");
          } catch { setInstallationSecurity("unavailable"); }
          finally { setInstallationBootstrapComplete(true); }
          await loadRef.current(false);
        })();
      });
    }
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js");
    const updateNetwork = () => setOffline(!navigator.onLine); queueMicrotask(updateNetwork);
    window.addEventListener("online", updateNetwork); window.addEventListener("offline", updateNetwork);
    return () => { window.removeEventListener("online", updateNetwork); window.removeEventListener("offline", updateNetwork); };
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setSelected(null);
      const section = viewFromSection(new URLSearchParams(location.search).get("section") || undefined);
      setViewState(section);
      restoreNavigation(section);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [restoreNavigation]);

  useEffect(() => {
    if (!data) return;
    const checkReturn = () => { const id = localStorage.getItem("docentetuc-pending-designation"); if (id) setReturnPublication(data.publications.find((item) => item.id === id) || null); };
    checkReturn(); window.addEventListener("focus", checkReturn); return () => window.removeEventListener("focus", checkReturn);
  }, [data]);

  useEffect(() => {
    const context = document.modelContext;
    if (!context?.registerTool) return;
    const controller = new AbortController();
    void Promise.resolve(context.registerTool({ name: "search_publications", title: "Buscar publicaciones", description: "Busca publicaciones públicas de todas las secciones integradas en DocenteTuc.", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false }, annotations: { readOnlyHint: true, untrustedContentHint: true }, async execute(input: unknown) { const term = typeof input === "object" && input && "query" in input ? String((input as { query: unknown }).query).trim() : ""; if (!term) return { query: term, resultCount: 0, openedModule: null, results: [] }; const response = await fetch(`/api/search?q=${encodeURIComponent(term)}`, { cache: "no-store" }); if (!response.ok) throw new Error("No pudimos buscar publicaciones."); const page = await response.json() as { items: Publication[] }; setView("busqueda"); setQuery(term); return { query: term, resultCount: page.items.length, openedModule: "busqueda", results: page.items.map(({ id, title, kind, source }) => ({ id, title, kind, source })) }; } }, { signal: controller.signal })).catch(() => undefined);
    void Promise.resolve(context.registerTool({ name: "open_teacher_profile", title: "Abrir perfil docente", description: "Abre el formulario de preferencias del perfil docente.", inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, untrustedContentHint: false }, execute() { setView("perfil"); return { opened: true }; } }, { signal: controller.signal })).catch(() => undefined);
    return () => controller.abort();
  }, [setView]);

  const day = useTucumanDay();
  const displayedData = useMemo(() => data && { ...data, publications: data.publications.filter((item) => isRecentComunicado(item, new Date(`${day}T12:00:00-03:00`))) }, [data, day]);
  const savedMap = useMemo(() => officialSavedLookup(data?.saved || [], data?.publications || []), [data]);
  const reminderMap = useMemo(() => new Map((data?.reminders || []).map((item) => [item.training_id, item])), [data]);
  const profile = data?.profile ?? undefined;
  const trainingCatalog = useTrainingCatalog(view === "capacitaciones");
  const trainingPublications = useMemo(() => {
    const current = data?.publications || [];
    if (view !== "capacitaciones" || !trainingCatalog.items.length) return current;
    const ids = new Set(current.map(item => item.id));
    return [...current, ...trainingCatalog.items.filter(item => !ids.has(item.id))];
  }, [data, view, trainingCatalog.items]);
  const trainingPilot = useFdciCatalogPilot(trainingPublications, view === "capacitaciones");
  const designationAvailability = data ? designationEmptyState({
    filter, profileConfigured: hasDesignationProfilePreferences(profile),
    availableCount: data.publications.filter((item) => item.kind === "vacante").length,
    sourceStatus: data.sync.find((source) => source.source === "SIME")?.sync_status,
  }) : { profileRequired: false, sourceUnavailable: false, sourceVerifiedEmpty: false };
  const matchProfile = profile ? matchProfileFromUser(profile) : null;
  const personalFilters: PersonalFilters = { query: view === "vacantes" ? designationQuery : query,
    junta: view === "vacantes" ? juntaFilter : "todas", circuit: view === "vacantes" ? "todos" : trainingCircuit,
    character, source: view === "capacitaciones" ? trainingSource : "todas", compatibility: trainingCompatibility, date: trainingDate };
  const personalized = usePersonalizedCatalog(filter === "para-mi" && (view === "vacantes" || view === "capacitaciones") ? view === "vacantes" ? "vacante" : "capacitacion" : null, profile ? `${profile.user_id}:${profile.updated_at || ""}` : "", JSON.stringify(personalFilters));
  const simeCatalog = useSimeCatalog({ query: designationQuery, junta: juntaFilter, character, view: filter === "finalizadas" ? "finalizadas" : "todas" }, view === "vacantes" && filter !== "para-mi");
  const simeSyncStatus = data?.sync.find((source) => source.source === "SIME");
  const matchResult = (publication: Publication) => isGeneralNotice(publication) ? { status: "unconfigured", outcome: "UNKNOWN", score: 0, compatibility: 0, compatibilityScore: 0, confidence: 0, matchConfidence: 0, matched: 0, total: 0, reasons: ["Información general"], criteria: [{ key: "general", label: "Información general", expected: "", matched: false, available: false, outcome: "UNKNOWN", required: false }] } as MatchResult : matchProfile ? profileMatch(publicationForMatch(publication), matchProfile) : { status: "unconfigured", outcome: "UNKNOWN", score: 0, compatibility: 0, compatibilityScore: 0, confidence: 0, matchConfidence: 0, matched: 0, total: 0, reasons: [], criteria: [] } as MatchResult;
  const matches = (publication: Publication) => Boolean(matchProfile && !isGeneralNotice(publication) && isEligibleForPersonalizedHome(publicationForMatch(publication), matchProfile));
  const relevantTraining = (publication: Publication) => publication.kind === "capacitacion" && matchProfile ? isEligibleForPersonalizedHome(publicationForMatch(publication), matchProfile) : false;

  function filteredPublications(search = query) {
    const now = new Date();
    const trainingCompare = (a: Publication, b: Publication) => {
      const opening = (item: Publication) => Date.parse(parseTrainingMetadata(item.metadata)?.registrationOpensAt || "") || Number.MAX_SAFE_INTEGER;
      const rank = (item: Publication) => isFinishedTrainingForDisplay(item)
        ? 6 : ({ ABRE_HOY: 0, ABIERTA: 1, PROXIMAMENTE: 2, SIN_CUPO: 3, SIN_FECHA_CONFIRMADA: 4, CERRADA: 5 })[enrollmentForUI(item)];
      if (trainingSort === "opening") return rank(a) - rank(b) || opening(a) - opening(b);
      if (trainingSort === "open") return Number(enrollmentForUI(b) === "ABIERTA") - Number(enrollmentForUI(a) === "ABIERTA") || opening(a) - opening(b);
      if (trainingSort === "recent") return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
      if (trainingSource === "platform:fdci" && ["ABRE_HOY", "PROXIMAMENTE"].includes(enrollmentForUI(a)) && ["ABRE_HOY", "PROXIMAMENTE"].includes(enrollmentForUI(b))) return opening(a) - opening(b);
      return rank(a) - rank(b) || Number(relevantTraining(b)) - Number(relevantTraining(a)) || matchResult(b).score - matchResult(a).score || opening(a) - opening(b);
    };
    if (filter === "para-mi" && (view === "vacantes" || view === "capacitaciones" && !trainingPilot.enabled)) {
      const current = personalized.items.filter((item) => view === "vacantes"
        ? ["ACTIVE", "UPCOMING"].includes(publicationLifecycleForUI(item, now))
        : !isFinishedTrainingForDisplay(item, now) && ["ABRE_HOY", "PROXIMAMENTE", "ABIERTA"].includes(enrollmentForUI(item, now)));
      return view === "capacitaciones" ? current.sort(trainingCompare) : current;
    }
    let items = (view === "vacantes" ? simeCatalog.items : view === "capacitaciones" ? trainingPilot.publications : displayedData?.publications || []).filter(item => !officialMetadata(item)?.canonicalId || resolveOfficialAlias(item, data?.publications || []).id === item.id);
    if (view === "vacantes") items = items.filter((item) => hasOfficialTopic(item, "INSCRIPCION_SIME") || item.source === "SIME" && hasOfficialTopic(item, "CLASIFICACION_PENDIENTE"));
    if (view === "capacitaciones") items = removeRedundantCourseFallbacks(items.filter((item) => item.kind === "capacitacion"));
    // FDCI is manual: the public catalogue only shows verified future pre-registration openings.
    // Historical and finished records stay in the database for administrative use.
    if (view === "capacitaciones") items = items.filter((item) => trainingPlatform(item.source) !== "fdci" || isFdciUpcomingOpening(item, now));
    if (view === "junta") items = items.filter((item) => item.kind === "junta");
    if (view === "informacion") items = items.filter((item) => item.kind === "informacion");
    if (view === "guardados") items = items.filter((item) => savedMap.has(item.id));
    if (filter === "para-mi" && view !== "informacion" && view !== "vacantes") items = items.filter(view === "capacitaciones" ? (item) => relevantTraining(item) && !isFinishedTrainingForDisplay(item) && ["ABRE_HOY", "PROXIMAMENTE", "ABIERTA"].includes(enrollmentForUI(item)) : matches);
    if (filter === "abiertas") items = items.filter((item) => view === "capacitaciones" ? !isFinishedTrainingForDisplay(item) && enrollmentForUI(item) === "ABIERTA" : item.status === "inscripción abierta");
    if (filter === "proximamente") items = items.filter((item) => view === "capacitaciones" ? !isFinishedTrainingForDisplay(item) && ["ABRE_HOY", "PROXIMAMENTE"].includes(enrollmentForUI(item)) : item.status === "próximamente");
    if (filter === "sin-fecha" && view === "capacitaciones") items = items.filter((item) => enrollmentForUI(item) === "SIN_FECHA_CONFIRMADA");
    if (filter === "hoy") items = items.filter((item) => view === "capacitaciones" ? enrollmentForUI(item) === "ABRE_HOY" || (enrollmentForUI(item) === "ABIERTA" && opensToday(item)) : opensToday(item));
    if (filter === "finalizadas" && view === "capacitaciones") items = items.filter((item) => isFinishedTrainingForDisplay(item));
    else if (filter === "finalizadas" && view !== "vacantes") items = items.filter((item) => ["finalizada", "cerrada", "vencida"].includes(normalize(item.status)));
    if (filter === "guardadas") items = items.filter((item) => savedMap.has(item.id));
    if (filter === "llamados") items = items.filter((item) => normalize(item.category).includes("llamado"));
    if (filter === "padrones") items = items.filter((item) => normalize(item.category).includes("padron"));
    if (filter === "comunicados") items = items.filter((item) => normalize(item.category).includes("comunicado"));
    if (filter === "nuevas") items = items.filter((item) => Date.now() - new Date(`${item.first_seen_at}Z`).getTime() < 7 * 864e5);
    if (filter === "por-vencer") items = items.filter((item) => item.ends_at && new Date(item.ends_at).getTime() > Date.now() && new Date(item.ends_at).getTime() - Date.now() < 3 * 864e5);
    if (view === "vacantes") {
      const historical = (item: Publication) => ["CLOSED", "EXPIRED", "REMOVED_FROM_SOURCE"].includes(publicationLifecycleForUI(item));
      items = filter === "finalizadas" ? items.filter(historical) : items.filter((item) => !historical(item));
      if (filter === "para-mi") items = items.filter((item) => publicationLifecycleForUI(item) === "ACTIVE" && matches(item));
    }
    if (view === "vacantes" && juntaFilter !== "todas") items = items.filter((item) => matchesJunta(item, juntaFilter));
    // Circuito territorial eliminado de Inscripciones SIME: la fuente no informa circuito de forma confiable y el filtro excluía oportunidades compatibles.
    if (view === "vacantes" && character !== "todos") items = items.filter((item) => matchesCharacter(item.character, character as (typeof OFFICIAL_CHARACTERS)[number]));
    if (view === "capacitaciones" && character !== "todos") {
      const modality = normalizeSearchText(character);
      items = items.filter((item) => { const value = normalizeSearchText(item.character); return modality === "virtual" ? /virtual|online|distancia|autoasistida/.test(value) : modality === "presencial" ? /presencial/.test(value) && !/semipresencial|mixta/.test(value) : /semipresencial|mixta|hibrida/.test(value); });
    }
    if (view === "capacitaciones" && trainingSource.startsWith("platform:")) items = items.filter((item) => trainingPlatform(item.source) === trainingSource.slice("platform:".length));
    else if (view === "capacitaciones" && trainingSource !== "todas") items = items.filter((item) => item.source === trainingSource);
    if (view === "capacitaciones" && trainingCompatibility !== "todas") items = items.filter((item) => { const score = matchResult(item).score, confidence = matchResult(item).confidence; if (trainingCompatibility === "high") return score >= 85 && confidence >= 70; if (trainingCompatibility === "good") return score >= 70 && score < 85 && confidence >= 70; if (trainingCompatibility === "partial") return score >= 50 && score < 70 && confidence >= 50; if (trainingCompatibility === "low") return score < 50 && confidence >= 50; return confidence < 50; });
    if (view === "capacitaciones" && trainingDate) items = items.filter((item) => {
      const opensAt = parseTrainingMetadata(item.metadata)?.registrationOpensAt;
      if (!opensAt) return false;
      const difference = new Date(opensAt).getTime() - Date.now();
      return difference >= 0 && difference <= (trainingDate === "week" ? 7 : 30) * 86_400_000;
    });
    if (view === "capacitaciones" && trainingSource === "platform:fdci" && trainingCircuit !== "todos") items = items.filter((item) => publicationCircuitMatch(item, trainingCircuit));
    const activeSearch = view === "vacantes" ? designationQuery : search;
    if (activeSearch.trim()) items = items.filter((item) => publicationMatchesQuery(item, activeSearch));
    if (view === "capacitaciones") items = [...items].sort(trainingCompare);
    return items;
  }

  const mutateSaved = async (action: "save" | "agenda" | "follow", publication: Publication, enabled: boolean, agenda?: { at?: string; notes?: string; reminderAt?: string }) => {
    if (isFdciCatalogOnly(publication)) { toast.info("Capacitación ficticia de consulta: acción privada no disponible."); return; }
    const storedId = savedMap.get(publication.id)?.publication_id || publication.id;
    setData((current) => {
      if (!current) return current;
      const existing = current.saved.find((item) => item.publication_id === storedId);
      let saved = current.saved.filter((item) => item.publication_id !== storedId);
      if (action !== "save" || enabled) saved = [...saved, { publication_id: storedId, in_agenda: action === "agenda" ? enabled : existing?.in_agenda || false, followed: action === "follow" ? enabled : existing?.followed || false, agenda_at: action === "agenda" ? (agenda?.at ? new Date(agenda.at).toISOString() : null) : existing?.agenda_at, agenda_notes: action === "agenda" ? agenda?.notes || "" : existing?.agenda_notes, agenda_reminder_at: action === "agenda" ? agenda?.reminderAt || null : existing?.agenda_reminder_at, agenda_reminder_notified: false, saved_at: existing?.saved_at || new Date().toISOString() }];
      return { ...current, saved };
    });
    const response = await fetch("/api/app", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({ action, publicationId: storedId, enabled, agendaAt: agenda?.at ? new Date(agenda.at).toISOString() : undefined, agendaNotes: agenda?.notes, agendaReminderAt: agenda?.reminderAt }) });
    if (!response.ok) { toast.error("No se pudo guardar el cambio"); await load(false); } else toast.success(action === "save" ? (enabled ? "Guardado" : "Quitado de guardados") : action === "agenda" ? "Agenda actualizada" : "Seguimiento actualizado");
  };

  const saveReminder = async () => {
    if (!reminderPublication) return;
    const response = await fetch("/api/app", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({ action: "set_training_reminder", publicationId: reminderPublication.id, advanceMinutes: reminderAdvances }) });
    const result = await response.json() as { error?: string };
    if (!response.ok) return toast.error(result.error || "No se pudo crear el recordatorio");
    toast.success("Recordatorio activado"); setReminderPublication(null); await load(false);
  };

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const apply = () => {
      const next = resolveTheme(theme);
      setResolvedTheme(next);
      document.documentElement.dataset.theme = next;
      document.documentElement.style.colorScheme = next;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", next === "dark" ? "#120c21" : "#fbf7ff");
      const delay = Math.max(1_000, Math.min(nextThemeChange().getTime() - Date.now() + 500, 3_600_000));
      timer = setTimeout(apply, delay);
    };
    apply();
    const onVisibility = () => { if (document.visibilityState === "visible") apply(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", onVisibility); };
  }, [theme]);

  const changeTheme = (next: ThemePreference) => {
    setTheme(next);
    localStorage.setItem(THEME_STORAGE_KEY, next);
  };
  const openAI = (context: AIContext) => { setAIContext(context); setSelected(null); setAIMode("minimized"); };
  const runAIAction = async (action: AIAssistantAction, context: AIContext) => {
    const publication = data?.publications.find((item) => item.id === context.id);
    if (!publication) throw new Error("Publicación no encontrada");
    if (action === "remind") { if (publication.kind === "vacante") setTrackingPublication(publication); else setReminderPublication(publication); return; }
    await mutateSaved(action, publication, true);
  };
  const alertPublicationMap = new Map((displayedData?.publications || []).map((item) => [item.id, item]));
  const followedPublicationIds = new Set([...(data?.saved || []).map((item) => item.publication_id), ...(data?.reminders || []).map((item) => item.publication_id), ...(data?.designations || []).map((item) => item.publication_id)]);
  const unread = new Set((data?.notifications || []).filter((notice) => !Boolean(notice.read)).filter((notice) => {
    const item = alertPublicationMap.get(notice.publication_id);
    if (!item) return false;
    const lifecycle = publicationLifecycleForUI(item);
    if (lifecycle === "REMOVED_FROM_SOURCE") return false;
    return followedPublicationIds.has(item.id) || isGeneralNotice(item) || (["ACTIVE", "UPCOMING"].includes(lifecycle) && Boolean(matchProfile && isEligibleForPersonalizedHome(publicationForMatch(item), matchProfile)));
  }).map((notice) => notice.publication_id)).size;
  const items = view === "inicio" ? [] : filteredPublications();
  const hasTrainingTerritoryData = trainingPublications.some((item) => item.kind === "capacitacion" && trainingPlatform(item.source) === "fdci" && item.circuit && item.circuit !== "UNKNOWN");
  const fdciCatalog = fdciCatalogSummary(trainingPublications, new Date());
  const trainingCatalogHasFdci = fdciCatalog.total > 0;
  const designationMap = officialSavedLookup(data?.designations || [], data?.publications || []);
  const roleOptions = [...new Set((data?.publications || []).filter((item) => item.kind === "vacante").map((item) => designationFacts(item).role).filter(Boolean))].slice(0, 80);
  const navigateToView = (target: View, term = "", archiveKind: PublicationSearchKind = "all") => {
    if (target === "comunidad") { router.push("/comunidad"); return; }
    if (target === "busqueda") setSearchKind(archiveKind);
    setView(target); setQuery(term); setDesignationQuery(""); setFilter(filterForNavigation(target, trainingFilterRef.current));
  };
  const openDesignationOfficial = (item: Publication) => { if (hasOfficialTopic(item, "INSCRIPCION_SIME")) localStorage.setItem("docentetuc-pending-designation", item.id); window.open(item.official_url, "_blank", "noopener,noreferrer"); };
  const accessState = privateAccessState(installationBootstrapComplete, installationSecurity, privateAccess);
  const privateView = ["agenda", "alertas", "guardados", "perfil"].includes(view);
  return (
    <InstallExperienceProvider>
    <SidebarProvider open={sidebar.open} onOpenChange={sidebar.onOpenChange} data-sidebar-pinned={sidebar.pinned} className="dt-app-shell" style={{ "--sidebar-width": "17rem" } as CSSProperties}>
      <AppSidebarEdge pinned={sidebar.pinned} onEnter={sidebar.enter} onLeave={sidebar.leave} />
      <AppSidebar view={view} onNavigate={navigateToView} pinned={sidebar.pinned} onTogglePin={sidebar.togglePin} onHoverEnter={sidebar.enter} onHoverLeave={sidebar.leave} />

      <SidebarInset className="min-w-0 bg-[#f4f7f5] text-[var(--foreground)]">
        <AppBackground>
        <a href="#contenido-principal" className="dt-skip-link">Saltar al contenido principal</a>
        <AppHeader className="app-topbar topbar-shell">
          <div className="topbar-main">
            <AppSidebarTrigger pinned={sidebar.pinned} open={sidebar.open} onTogglePin={sidebar.togglePin} />
            <TopbarBrand onHome={() => navigateToView("inicio")} />
            <div className="topbar-actions">
              <TopbarContext />
              <InstallNavButton />
              <Button onClick={() => setView("cuentas")} size="icon" variant="outline" aria-label="Cuenta y accesos" className="topbar-icon-button">
                {accountPhoto.authenticated ? <GoogleAccountPhoto src={accountPhoto.image} /> : <CircleUserRound className="size-5" />}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="icon" variant="outline" className="topbar-icon-button dt-theme-trigger" aria-label={`Tema: ${theme === "auto" ? "automático" : theme === "dark" ? "oscuro" : "claro"}`}>
                    {theme === "auto" ? <SunMoon className="size-5" /> : resolvedTheme === "dark" ? <Moon className="size-5" /> : <Sun className="size-5" />}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="dt-theme-menu min-w-48 rounded-xl">
                  <DropdownMenuLabel>Tema de DocenteTuc</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={theme} onValueChange={(value) => changeTheme(parseThemePreference(value))}>
                    <DropdownMenuRadioItem value="auto"><SunMoon className="mr-2 size-4" />Automático <span className="ml-auto text-[10px] font-semibold text-[var(--text-muted)]">hora local</span></DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="light"><Sun className="mr-2 size-4" />Claro</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="dark"><Moon className="mr-2 size-4" />Oscuro</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <Button onClick={() => { setView("alertas"); setQuery(""); }} size="icon" variant="outline" className="topbar-icon-button relative">
                <Bell className="size-5" />{unread > 0 && <span className="topbar-unread">{unread > 9 ? "9+" : unread}</span>}<span className="sr-only">Alertas relevantes no leídas</span>
              </Button>
            </div>
          </div>
          <div className="topbar-subbar">
            <PrimaryNavigation active={view} onNavigate={navigateToView} />
            {!["inicio", "cargo", "busqueda", "noticias", "vacantes", "perfil", "cuentas", "padrones"].includes(view)
              ? <div className="topbar-section-search"><Search className="size-4" aria-hidden="true" /><Input value={query} onChange={(event) => setQuery(event.target.value)} aria-label={view === "capacitaciones" ? "Buscar capacitaciones" : "Buscar en esta sección"} placeholder={view === "capacitaciones" ? "Buscar capacitaciones..." : "Buscar en esta sección..."} />{query && <button aria-label="Limpiar búsqueda" onClick={() => setQuery("")}><X className="size-4" /></button>}</div>
              : <TopbarSearch onOpen={() => setView("busqueda")} />}
          </div>
        </AppHeader>

        {offline && <div className="flex items-center justify-center gap-2 bg-[#fff3dd] px-4 py-2 text-sm font-semibold text-[#7d541b]"><WifiOff className="size-4" />Sin conexión. Podés consultar la última información cargada.</div>}

        <main key={view} id="contenido-principal" tabIndex={-1} className="mobile-content dt-view-enter mx-auto w-full max-w-7xl p-4 md:p-8">
      {loadError && data && view !== "noticias" && <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-950"><span>{loadError}</span><Button variant="outline" onClick={() => { void loadPublic(); void load(false); }} className="min-h-10 rounded-xl"><RefreshCw className="size-4" />Reintentar</Button></div>}
      
      {privateView && !privateReady ? accessState === "checking" ? <section role="status" aria-live="polite" className="grid min-h-52 place-items-center rounded-3xl border border-[var(--border)] bg-[var(--surface-primary)] p-6 text-center"><div><RefreshCw aria-hidden="true" className="mx-auto mb-3 size-6 animate-spin text-[var(--accent-text)] motion-reduce:animate-none" /><h1 className="font-bold text-[var(--text-primary)]">Comprobando sesión y acceso a tus datos…</h1><p className="mt-2 text-sm text-[var(--text-secondary)]">Estamos preparando tu sección.</p></div></section>
        : accessState === "recovery_required" ? <RecoveryRequiredNotice onOpenAccount={() => setView("cuentas")} />
        : <section role="alert" className="grid min-h-52 place-items-center rounded-3xl border border-[var(--border)] bg-[var(--surface-primary)] p-6 text-center"><div><h1 className="font-black text-[var(--text-primary)]">{accessState === "error" ? "No pudimos comprobar el acceso en este momento" : "No podemos mostrar tus datos privados todavía"}</h1><p className="mt-2 text-sm text-[var(--text-secondary)]">{accessState === "error" ? "Hubo un problema de conexión o del servicio. Tus datos permanecen conservados; intentá nuevamente." : "Verificá esta instalación o iniciá sesión con la cuenta vinculada. Tus datos permanecen conservados."}</p><Button onClick={() => void load(false)} className="mt-4 min-h-10 rounded-xl"><RefreshCw className="size-4" />Reintentar</Button></div></section>
        : loadError && !data && !["inicio", "cuentas", "busqueda", "noticias"].includes(view) ? <section role="alert" className="grid min-h-52 place-items-center rounded-3xl border border-[var(--border)] bg-[var(--surface-primary)] p-6 text-center"><div><WifiOff className="mx-auto mb-3 size-8 text-[var(--accent-text)]" /><h1 className="font-black text-[var(--text-primary)]">No pudimos cargar esta sección</h1><p className="mt-2 text-sm text-[var(--text-secondary)]">{loadError}</p><Button onClick={() => { void loadPublic(); void load(false); }} className="mt-4 min-h-10 rounded-xl"><RefreshCw className="size-4" />Reintentar</Button></div></section>
        : view === "inicio" ? <Dashboard data={displayedData} profile={profile} savedMap={savedMap} reminderMap={reminderMap} matches={matches} matchResult={matchResult} onOpen={openPublication} onRemind={setReminderPublication} onView={navigateToView} loading={loading} error={loadError} />
        : view === "cargo" ? <ConseguirCargo publications={displayedData?.publications || []} savedMap={savedMap} designations={data?.designations || []} profile={profile} matchResult={matchResult} onOpen={openPublication} onSave={(item, enabled) => void mutateSaved("save", item, enabled)} onAgenda={(item, enabled) => void mutateSaved("agenda", item, enabled)} onView={navigateToView} loading={loading} />
        : view === "busqueda" ? <GlobalPublicationSearch query={query} onQuery={setQuery} kind={searchKind} onKind={setSearchKind} onOpen={openPublication} />
        : view === "noticias" ? <PublicNewsSection />
        : view === "perfil" ? <>
          <ProfileForm key={profile?.updated_at || "profile"} profile={profile} roleOptions={roleOptions} onSaved={() => void load(false)} />
          <PublicProfileSection profile={data?.publicProfile ?? null} headers={() => apiHeaders(true)} onSaved={() => void load(false)} />
        </>
        : view === "cuentas" ? <>
          <section className="mb-5 rounded-3xl border border-[var(--border)] bg-[var(--surface-secondary)] p-4 sm:p-5" aria-labelledby="accounts-access-title">
            <div className="mb-4">
              <h2 id="accounts-access-title" className="text-xl font-black text-[var(--text-primary)]">Mis cuentas y accesos</h2>
              <p className="mt-1 text-sm text-[var(--text-secondary)]">Google autentica tu cuenta de DocenteTuc. Los accesos externos usan sus propias credenciales y no se comparten con DocenteTuc.</p>
            </div>
            <AccountSignInSection headers={apiHeaders} installationSecurity={installationSecurity} onLinked={() => void load(false)} onSignedOut={() => { ++privateLoadSequence.current; privateData.current = null; privateLoadProblem.current = ""; setPrivateAccess("unauthorized"); setData(publicData.current); refreshLoadError(); }} />
          </section>
          <PlatformAccessSection />
          <DataDeletionSection profile={profile ?? null} />
        </>
        : view === "alertas" ? <><PushSettings key={`push:${profile?.updated_at || "profile"}`} profile={profile ?? null} /><Alerts data={displayedData} onOpen={openPublication} onOpenManual={setManualEvent} onRead={async (id) => { await fetch("/api/app", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({ action: "read_notification", id }) }); await load(false); }} /></>
          : view === "agenda" ? <Agenda focusAt={agendaFocusAt} publications={data?.publications || []} savedMap={savedMap} manualEvents={data?.manualEvents || []} onOpen={openPublication} onNewEvent={(date) => { setManualEventDate(date || ""); setManualEvent("new"); }} onEditEvent={setManualEvent} />
        : view === "informacion" ? <InformationHub items={items} query={query} onQuery={setQuery} onBrowse={() => navigateToView("busqueda", "", "informacion")} savedMap={savedMap} onOpen={openPublication} onSave={(item, enabled) => void mutateSaved("save", item, enabled)} onAskAI={() => openAI({ type: "informacion", title: viewTitles.informacion[0] })} />
        : view === "junta" ? <OfficialConsultations onView={navigateToView} />
        : view === "padrones" ? <PadronesSection />
         : view === "comunicados" ? <ComunicadosSection query={query} junta={juntaFilter} setJunta={setJuntaFilter} onOpen={openPublication} sync={data?.sync || []} /> : ["actos", "llamados"].includes(view) ? <OfficialBoardSection key={`${view}:${query}`} view={view as BoardView} publications={displayedData?.publications || []} query={query} junta={juntaFilter} setJunta={setJuntaFilter} onOpen={openPublication} /> : <>
             {view === "capacitaciones" && <FdciCatalogPilotBanner pilot={trainingPilot} />}
             {view === "capacitaciones" && trainingCatalog.loaded && !trainingCatalog.loading && !trainingCatalog.error && trainingCatalogHasFdci && fdciCatalog.upcoming === 0 && <div role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
               <strong>FDCI: sin próximas aperturas confirmadas</strong>
               <p className="mt-1">El catálogo oficial conserva {fdciCatalog.total} registros FDCI, pero ninguno tiene una apertura futura de inscripción confirmada por la fuente. FDCI se actualiza manualmente: los cursos finalizados y las inscripciones vencidas no se muestran como oferta vigente.</p>
             </div>}
             {view === "capacitaciones" && trainingCatalog.error && <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"><span>No pudimos cargar el catálogo de capacitaciones. Las publicaciones existentes se conservaron.</span><Button type="button" variant="outline" onClick={trainingCatalog.retry} className="min-h-10 rounded-xl">Reintentar</Button></div>}
             <PageHeader view={view} count={items.length} filter={filter} query={query} syncing={syncing} onSync={() => void refreshSources()} onAskAI={() => openAI({ type: view, title: viewTitles[view][0] })} />
            <Filters filter={filter} setFilter={setFilter} junta={juntaFilter} setJunta={setJuntaFilter} character={character} setCharacter={setCharacter} query={designationQuery} setQuery={setDesignationQuery} kind={view} date={trainingDate} setDate={setTrainingDate} source={trainingSource} setSource={setTrainingSource} compatibility={trainingCompatibility} setCompatibility={setTrainingCompatibility} sort={trainingSort} setSort={setTrainingSort} hasTrainingTerritoryData={hasTrainingTerritoryData} circuit={view === "vacantes" ? designationCircuit : trainingCircuit} setCircuit={view === "vacantes" ? setDesignationCircuit : setTrainingCircuit} />
            {view === "vacantes" && items.some(item => hasOfficialTopic(item, "CLASIFICACION_PENDIENTE")) && <p role="note" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">Los registros con «Procedimiento pendiente de verificar» no están confirmados como inscripciones online. Consultá el detalle oficial antes de actuar.</p>}
             {view === "vacantes" && filter !== "para-mi" && !loading && !simeCatalog.loading && !simeCatalog.nextCursor && !simeCatalog.error && simeCatalog.scanned === 0 && !designationQuery.trim() && juntaFilter === "todas" && character === "todos" && items.length === 0 && (designationAvailability.sourceUnavailable || designationAvailability.sourceVerifiedEmpty)
               ? <DesignationEmptyState {...designationAvailability} onCompleteProfile={() => setView("perfil")} />
               : filter === "para-mi" && (view === "vacantes" || view === "capacitaciones") && !items.length && (personalized.loading || personalized.nextCursor || personalized.totalMatches > 0 || personalized.error || !profile || personalized.profileRequired) ? null
               : view === "vacantes" && filter !== "para-mi" && !items.length && (simeCatalog.nextCursor || simeCatalog.error) ? null
                : view === "vacantes" && filter !== "para-mi" && !items.length && (simeCatalog.nextCursor || simeCatalog.error) ? null
                : <PublicationList items={items} sync={data?.sync || []} loading={loading || view === "capacitaciones" && trainingCatalog.loading || personalized.loading && filter === "para-mi" && !items.length || simeCatalog.loading && view === "vacantes" && filter !== "para-mi" && !items.length} savedMap={savedMap} reminderMap={reminderMap} matchResult={matchResult} onOpen={openPublication} onRemind={setReminderPublication} onSave={(item, enabled) => void mutateSaved("save", item, enabled)} emptyContext={view === "capacitaciones" ? trainingSource === "platform:fdci" ? "FDCI" : trainingSource === "platform:infod" ? "INFoD" : trainingSource === "platform:cenet" ? "CeNET / INET" : "las plataformas seleccionadas" : "esta búsqueda"} onClearFilters={() => { setTrainingSource("todas"); setTrainingDate(""); setTrainingCircuit("todos"); setTrainingCompatibility("todas"); setJuntaFilter("todas"); setCharacter("todos"); setFilter("todas"); setDesignationQuery(""); setQuery(""); }} />}
            {view === "vacantes" && filter !== "para-mi" && <div role="status" className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-primary)] p-4 text-sm text-[var(--text-secondary)]">
              {simeCatalog.loading ? "Consultando publicaciones oficiales de SIME…" : simeCatalog.error || (simeCatalog.nextCursor ? `Revisados ${simeCatalog.scanned} registros de SIME. Hay más publicaciones por examinar.` : `Catálogo SIME recorrido: ${simeCatalog.scanned} registros examinados.`)}
              <p className="mt-2">{simeSyncStatus?.last_successful_sync_at ? <>Último éxito registrado: <time dateTime={simeSyncStatus.last_successful_sync_at}>{new Date(simeSyncStatus.last_successful_sync_at).toLocaleString("es-AR", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" })}</time>{simeSyncStatus.sync_status && simeSyncStatus.sync_status !== "OK" ? " · La actualización más reciente está incompleta; se conservan los datos anteriores." : ""}</> : "No hay una sincronización exitosa completa registrada; se conservan los registros disponibles."}</p>
              {simeCatalog.error ? <Button type="button" variant="outline" onClick={simeCatalog.retry} className="mt-3 min-h-11 rounded-xl">Reintentar</Button> : simeCatalog.nextCursor && <Button type="button" variant="outline" disabled={simeCatalog.loading} onClick={() => void simeCatalog.loadMore()} className="mt-3 min-h-11 rounded-xl">Cargar más inscripciones</Button>}
            </div>}
            {filter === "para-mi" && (view === "vacantes" || view === "capacitaciones") && <div role="status" className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-primary)] p-4 text-sm text-[var(--text-secondary)]">
              {personalized.loading ? "Buscando coincidencias en el catálogo…" : personalized.error || (!profile || personalized.profileRequired ? "Completá tu perfil para buscar coincidencias." : personalized.nextCursor ? `Revisados ${personalized.scanned} registros; ${personalized.totalMatches} coincidencias encontradas. Todavía quedan páginas por examinar.` : `Búsqueda completa: ${personalized.scanned} registros examinados; ${personalized.totalMatches} coincidencias encontradas.`)}
              {personalized.error ? <Button type="button" variant="outline" onClick={personalized.retry} className="mt-3 min-h-11 rounded-xl">Reintentar</Button> : personalized.nextCursor && <Button type="button" variant="outline" disabled={personalized.loading} onClick={() => void personalized.loadMore()} className="mt-3 min-h-11 rounded-xl">Buscar más coincidencias</Button>}
              {personalized.page > 1 && <Button type="button" variant="ghost" onClick={personalized.retry} className="mt-3 min-h-11 rounded-xl">Volver al inicio</Button>}
            </div>}
            {view === "capacitaciones" && <div className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface-primary)] p-4 text-sm text-[var(--text-secondary)]">
              {filter === "para-mi" ? "Estas coincidencias se consultan por páginas sobre el catálogo completo. El orden visible se aplica a la página actual." : "Esta vista muestra una selección reciente. El catálogo completo, incluidos registros anteriores y resultados fuera de esta selección, se puede recorrer por páginas."}
              <Button type="button" variant="outline" onClick={() => navigateToView("busqueda", "", "capacitacion")} className="mt-3 min-h-11 rounded-xl">Ver catálogo completo</Button>
            </div>}
          </>}
        </main>

        {aiMode === "closed" && !reminderPublication && <AIWidget onOpen={() => openAI({ type: view === "cuentas" ? "perfil" : view, title: viewTitles[view][0] })} />}
        <BottomNavigation items={navigation.filter(([id]) => ["inicio", "busqueda", "cargo", "agenda", "perfil"].includes(id)).map(([id, label, icon]) => ({ id, label: id === "busqueda" ? "Buscar" : id === "perfil" ? "Perfil" : id === "cargo" ? "Cargo" : label, icon }))} active={view} onNavigate={(id) => navigateToView(id as View)} />
        </AppBackground>
      </SidebarInset>
      <PublicationSheet publication={selected} sync={data?.sync || []} saved={selected ? savedMap.get(selected.id) : undefined} tracking={selected ? designationMap.get(selected.id) : undefined} match={selected ? matchResult(selected) : null} onClose={closePublication} onAskAI={(item) => openAI({ type: item.kind === "vacante" ? "designaciones" : item.kind, id: item.id, title: item.title })} onSave={(item, enabled) => void mutateSaved("save", item, enabled)} onAgenda={(item, enabled) => void mutateSaved("agenda", item, enabled)} onSchedule={(item) => { const stored = savedMap.get(item.id); setAgendaPublication(item); setAgendaAt(stored?.agenda_at ? new Date(stored.agenda_at).toISOString().slice(0, 16) : ""); setAgendaNotes(stored?.agenda_notes || ""); }} onFollow={(item, enabled) => void mutateSaved("follow", item, enabled)} onExternal={openDesignationOfficial} onEditDesignation={setTrackingPublication} />
      <InformationAgendaAction publication={selected?.kind === "informacion" ? selected : null} saved={selected ? savedMap.get(selected.id) : undefined} onSchedule={(item) => { const stored = savedMap.get(item.id); setAgendaPublication(item); setAgendaAt(stored?.agenda_at ? new Date(stored.agenda_at).toISOString().slice(0, 16) : ""); setAgendaNotes(stored?.agenda_notes || ""); }} onRemove={(item) => void mutateSaved("agenda", item, false)} />
      <ReminderDialog publication={reminderPublication} advances={reminderAdvances} onAdvances={setReminderAdvances} onClose={() => setReminderPublication(null)} onSave={() => void saveReminder()} />
      <AgendaDialog publication={agendaPublication} at={agendaAt} notes={agendaNotes} reminder={agendaReminder} onAt={setAgendaAt} onNotes={setAgendaNotes} onReminder={setAgendaReminder} onClose={() => setAgendaPublication(null)} onSave={() => { if (!agendaPublication || !agendaAt) return; const minutes = agendaReminder === "one_day" ? 1440 : agendaReminder === "one_hour" ? 60 : 0, reminderAt = agendaReminder === "none" ? undefined : new Date(new Date(agendaAt).getTime() - minutes * 60_000).toISOString(); void mutateSaved("agenda", agendaPublication, true, { at: agendaAt, notes: agendaNotes, reminderAt }).then(() => setAgendaPublication(null)); }} />
      {manualEvent && <ManualEventDialog key={manualEvent === "new" ? `new:${manualEventDate}` : manualEvent.id} event={manualEvent === "new" ? null : manualEvent} initialDate={manualEventDate} headers={() => apiHeaders(true)} onClose={() => setManualEvent(null)} onSaved={async (startsAt) => { if (startsAt) setAgendaFocusAt(startsAt); setManualEvent(null); await load(false); }} />}
      <DesignationReturnDialog publication={returnPublication} onNo={() => { localStorage.removeItem("docentetuc-pending-designation"); setReturnPublication(null); }} onYes={() => { if (returnPublication) setTrackingPublication(returnPublication); localStorage.removeItem("docentetuc-pending-designation"); setReturnPublication(null); }} />
      <DesignationForm publication={trackingPublication} existing={trackingPublication ? designationMap.get(trackingPublication.id) : undefined} onClose={() => setTrackingPublication(null)} onSaved={async () => { setTrackingPublication(null); await load(false); }} />
      <DocenteTucAIChatPanel mode={aiMode} onClose={() => setAIMode("closed")} onMinimize={() => setAIMode("minimized")} onExpand={() => setAIMode("expanded")} context={aiContext} profileAvailable={Boolean(profile)} identityReady={accountPhoto.authenticated || (installationBootstrapComplete && installationSecurity === "protected")} identityMessage={!installationBootstrapComplete ? "Preparando la identidad de esta instalación…" : installationSecurity === "linked" ? "Esta instalación requiere la cuenta que la vinculó para acceder a sus datos." : installationSecurity === "recovery_required" ? "Iniciá sesión con la cuenta vinculada o contactá a soporte si tenés datos legacy sin vincular." : "No se pudo comprobar la identidad de esta instalación. Recargá e intentá nuevamente."} headers={() => apiHeaders(true)} onAction={runAIAction} />
      <Toaster richColors position="top-center" />
    </SidebarProvider>
    </InstallExperienceProvider>
  );
}

const usefulCategoryIcons: Record<string, string> = { "Sueldo y haberes": "💰", "Juntas": "🏛️", "Trámites": "📄", "Personal docente": "👤", "Títulos y certificados": "🎓", "Capacitación y FDCI": "📚", "CIIDEPT": "🏢", "Licencias y salud laboral": "🩺", "Jubilaciones": "👴", "Expedientes": "📋", "Gestión escolar": "🏫", "Normativa y documentación": "⚖️" };

function RecoveryRequiredNotice({ onOpenAccount }: { onOpenAccount: () => void }) {
  return <section role="alert" className="mx-auto max-w-xl rounded-3xl border border-amber-200 bg-white p-6 shadow-sm sm:p-8">
    <h1 className="text-xl font-black text-[var(--text-primary)]">Esta instalación necesita recuperación</h1>
    <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">Tu información anterior permanece conservada, pero para acceder necesitamos verificar que te pertenece. El identificador de este dispositivo por sí solo no permite hacerlo.</p>
    <p className="mt-3 text-sm leading-relaxed text-[var(--text-secondary)]">Si vinculaste esta instalación a tu cuenta, iniciá sesión desde Cuenta. Si no, escribí a <a href="mailto:soporte.docentetuc@gmail.com" className="font-semibold text-[#075f9b] underline">soporte.docentetuc@gmail.com</a> para solicitar ayuda con la verificación. No se vinculará ni se recuperará ningún dato automáticamente.</p>
    <Button onClick={onOpenAccount} className="mt-5 min-h-11 rounded-xl bg-[#0878be] text-white"><CircleUserRound className="size-4" />Ir a Cuenta</Button>
  </section>;
}

function InformationHub({ items, query, onQuery, onBrowse, savedMap, onOpen, onSave, onAskAI }: { items: Publication[]; query: string; onQuery: (value: string) => void; onBrowse: () => void; savedMap: Map<string, Saved>; onOpen: (item: Publication) => void; onSave: (item: Publication, enabled: boolean) => void; onAskAI: () => void }) {
  const allCategories = [...new Set(items.map((item) => item.category))], [category, setCategory] = useState<string | null>(null);
  const visible = (category ? items.filter((item) => item.category === category) : query ? items : []).filter((item) => !query || normalize(publicationSearchText(item)).includes(normalize(query)));
  const favorites = items.filter((item) => savedMap.has(item.id));
  const openCategory = (name: string) => { setCategory(name); history.pushState({ ...history.state, usefulCategory: name }, "", `#util-${encodeURIComponent(name)}`); };
  useEffect(() => { queueMicrotask(() => setCategory((history.state?.usefulCategory as string | undefined) || null)); const onPopState = () => setCategory((history.state?.usefulCategory as string | undefined) || null); window.addEventListener("popstate", onPopState); return () => window.removeEventListener("popstate", onPopState); }, []);
  const usefulCard = (item: Publication) => { const metadata = usefulMetadata(item.metadata); return <article key={item.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface-primary)] p-3 backdrop-blur-xl"><div className="flex items-center gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[var(--accent-soft)] text-lg">{usefulCategoryIcons[item.category] || "ℹ️"}</span><button onClick={() => onOpen(item)} className="min-w-0 flex-1 text-left"><span className="text-[10px] font-black uppercase tracking-wide text-[var(--accent-text)]">{metadata?.recordType === "procedure" ? "TRÁMITE" : metadata?.recordType === "system" ? "SISTEMA" : "ORGANISMO"}</span><h2 className="font-black leading-tight text-[var(--text-primary)]">{item.title}</h2><p className="mt-0.5 line-clamp-2 text-sm text-[var(--text-muted)]">{item.summary}</p></button><button aria-label={savedMap.has(item.id) ? "Quitar de contactos" : "Guardar contacto"} onClick={() => onSave(item, !savedMap.has(item.id))} className="p-2 text-[var(--accent-text)]"><Star className={`size-5 ${savedMap.has(item.id) ? "fill-[#f4b942] text-[#9a6810]" : ""}`} /></button><ChevronRight className="size-4 shrink-0 text-[var(--text-muted)]" /></div></article>; };
  return <section className="space-y-4 pb-16 md:pb-0">
    <VisualSectionBanner kind="informacion" title={category || "Información útil"} description="Organismos, trámites y servicios docentes en un solo lugar." />
    <header className="info-search-header">{category && <button aria-label="Volver a Información útil" onClick={() => { setCategory(null); history.back(); }} className="grid size-10 shrink-0 place-items-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)]"><ChevronRight className="size-5 rotate-180" /></button>}<div className="relative min-w-0 flex-1"><Search className="absolute left-4 top-1/2 size-4 -translate-y-1/2 text-[var(--text-muted)]" /><Input value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Buscar: recibo, junta, certificado..." className="h-11 rounded-xl bg-[var(--input-background)] pl-11" /></div></header>
    <Button type="button" variant="outline" onClick={onBrowse} className="min-h-11 rounded-xl">Ver toda la información útil</Button>
    <a href="/privacidad" className="flex min-h-11 items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--surface-primary)] px-4 text-sm font-bold text-[var(--accent-text)]">Política de Privacidad de DocenteTuc <ChevronRight className="size-4" aria-hidden="true" /></a>
    {!category && !query && <div className="space-y-1.5">{allCategories.map((name) => <button key={name} onClick={() => openCategory(name)} className="flex min-h-12 w-full items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-primary)] px-3 text-left text-sm font-black text-[var(--text-primary)]"><span className="text-lg">{usefulCategoryIcons[name] || "ℹ️"}</span><span className="flex-1">{name}</span><ChevronRight className="size-4 text-[var(--text-muted)]" /></button>)}</div>}
    {!category && !query && favorites.length > 0 && <div><h2 className="mb-1.5 text-xs font-black uppercase tracking-wide text-[var(--accent-text)]">Mis contactos</h2><div className="grid gap-1.5">{favorites.map((item) => <button key={item.id} onClick={() => onOpen(item)} className="flex min-h-11 items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-primary)] px-3 text-left"><Star className="size-4 fill-[#f4b942] text-[#9a6810]" /><span className="truncate font-bold text-[var(--text-primary)]">{item.title}</span><ChevronRight className="ml-auto size-4" /></button>)}</div></div>}
    {(category || query) && <div className="flex items-center justify-between gap-3"><div><p className="text-xs font-black uppercase tracking-wide text-[var(--accent-text)]">{query ? "Resultados" : category}</p><p className="text-sm text-[var(--text-muted)]">{visible.length} fichas oficiales</p></div><Button variant="outline" onClick={onAskAI} className="rounded-xl bg-[var(--surface-primary)]"><Sparkles className="size-4" />Preguntar</Button></div>}
    {(category || query) && <div className="grid gap-2 md:grid-cols-2">{visible.map(usefulCard)}</div>}
    {(normalize(category || "") === "tramites" || (!category && /ddjj|declaracion jurada|declaración jurada/i.test(query))) && <div className="space-y-2"><h2 className="text-base font-black text-[var(--text-primary)]">Formularios de Declaración Jurada</h2><div className="grid gap-2 md:grid-cols-2"><article className="rounded-2xl border border-[var(--border)] bg-[var(--surface-primary)] p-4"><span className="text-xs font-black text-[var(--accent-text)]">PDF</span><h3 className="mt-1 font-bold text-[var(--text-primary)]">Declaración Jurada de Cargos y Actividades</h3><p className="mt-1 text-sm text-[var(--text-secondary)]">Formulario original en blanco de dos páginas para completar e imprimir.</p><div className="mt-3 flex flex-wrap gap-2"><a href="/documents/Nueva_DDJJ_2026_en_blanco.pdf" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-2 text-sm font-bold text-[var(--accent-text)]">Ver PDF <ExternalLink className="size-4" /></a><a href="/documents/Nueva_DDJJ_2026_en_blanco.pdf" download className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[var(--accent-soft)] px-3 py-2 text-sm font-bold text-[var(--accent-text)]">Descargar PDF <Download className="size-4" /></a></div></article><article className="rounded-2xl border border-[var(--border)] bg-[var(--surface-primary)] p-4"><span className="text-xs font-black text-[var(--accent-text)]">DOCX</span><h3 className="mt-1 font-bold text-[var(--text-primary)]">Declaración Jurada de Cargos y Actividades</h3><p className="mt-1 text-sm text-[var(--text-secondary)]">Versión editable para completar los datos, cargos y horarios desde la computadora.</p><div className="mt-3 flex flex-wrap gap-2"><a href="/documents/Nueva_DDJJ_2026_en_blanco.docx" download className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[var(--accent-soft)] px-3 py-2 text-sm font-bold text-[var(--accent-text)]">Descargar DOCX <Download className="size-4" /></a></div></article></div></div>}
    {(category === "Licencias y salud laboral" || (!category && /licencia/i.test(query))) && <div className="space-y-2"><h2 className="text-base font-black text-[var(--text-primary)]">Formularios de licencias</h2><div className="grid gap-2 md:grid-cols-2">{licenseForms.map((form) => <article key={form.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface-primary)] p-4"><span className="text-xs font-black text-[var(--accent-text)]">{form.format}</span><h3 className="mt-1 font-bold text-[var(--text-primary)]">{form.title}</h3><p className="mt-1 text-sm text-[var(--text-secondary)]">{form.description}</p><div className="mt-3 flex flex-wrap gap-2">{form.format === "PDF" && <a href={form.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-2 text-sm font-bold text-[var(--accent-text)]">Ver PDF <ExternalLink className="size-4" /></a>}<a href={form.href} download className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[var(--accent-soft)] px-3 py-2 text-sm font-bold text-[var(--accent-text)]">Descargar {form.format} <Download className="size-4" /></a></div></article>)}</div></div>}
    {(category || query) && !visible.length && <Empty title="No encontramos información" text="Probá con sueldo, legajo, jubilación, certificado, título, licencia o expediente." />}
  </section>;
}

function OfficialConsultations({ onView }: { onView: (view: View) => void }) {
  return <section className="space-y-4"><VisualSectionBanner kind="padrones" title="Consultas oficiales" description="Cada tipo de documento tiene su propia sección." />
    <div className="grid gap-3 sm:grid-cols-2">{([[
      "padrones", "Padrones", "Listados, puntajes y orden por Junta."], ["comunicados", "Comunicados", "Avisos y documentación oficial."],
      ["actos", "Actos de designación", "Fechas presenciales verificadas."], ["llamados", "Llamados abiertos", "Convocatorias cuya vigencia está confirmada."],
    ] as [View, string, string][]).map(([target, title, description]) => <Card key={target} className="rounded-2xl p-4"><button onClick={() => onView(target)} className="w-full text-left"><h2 className="font-bold text-[var(--text-primary)]">{title}</h2><p className="mt-1 text-sm text-[var(--text-secondary)]">{description}</p><span className="mt-3 inline-flex items-center gap-1 text-sm font-bold text-[var(--accent-text)]">Abrir <ChevronRight className="size-4" /></span></button></Card>)}</div>
  </section>;
}

function PadronSourceLink({ item, label = "Fuente oficial" }: { item: Publication; label?: string }) {
  const access = padronAccess(item);
  const style = "inline-flex min-h-10 items-center gap-1 rounded-xl bg-[#0878be] px-3 text-sm font-bold text-white";
  return <div>
    {access.unavailable && <p className="mb-2 text-sm text-[var(--text-secondary)]">El documento original no está disponible mediante su enlace.</p>}
    {access.directUrl ? <a href={access.directUrl} target="_blank" rel="noreferrer" className={style}>{label} <ExternalLink className="size-4" /></a>
      : access.folderUrl && <a href={access.folderUrl} target="_blank" rel="noreferrer" className={style}>Carpeta oficial — no es enlace directo al PDF <ExternalLink className="size-4" /></a>}
  </div>;
}

function ComunicadosSection({ query, junta, setJunta, onOpen, sync }: { query: string; junta: (typeof OFFICIAL_JUNTAS)[number]["id"] | "todas"; setJunta: (value: (typeof OFFICIAL_JUNTAS)[number]["id"] | "todas") => void; onOpen: (item: Publication) => void; sync: SyncStatus[] }) {
  const [rows, setRows] = useState<Publication[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [range, setRange] = useState<"7" | "30" | "all">("all");
  const filterKey = `${range}|${junta}|${query.trim()}`;
  const [pageState, setPageState] = useState<{ filterKey: string; cursor: string; history: string[] }>({ filterKey: "", cursor: "", history: [] });
  const cursor = pageState.filterKey === filterKey ? pageState.cursor : "";
  const cursorHistory = pageState.filterKey === filterKey ? pageState.history : [];
  const [nextPage, setNextPage] = useState<{ filterKey: string; cursor: string | null }>({ filterKey: "", cursor: null });
  const nextCursor = nextPage.filterKey === filterKey ? nextPage.cursor : null;
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      setLoading(true); setError("");
      try {
        const params = new URLSearchParams();
        if (cursor) params.set("cursor", cursor);
        params.set("range", range);
        params.set("junta", junta);
        if (query.trim()) params.set("q", query.trim());
        const response = await fetch(`/api/boards/comunicados?${params.toString()}`, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
        if (!response.ok) throw new Error("No pudimos consultar los comunicados.");
        const result = await response.json() as { items: Publication[]; nextCursor: string | null };
        if (!Array.isArray(result.items)) throw new Error("La consulta de comunicados devolvió una página inválida.");
        if (!controller.signal.aborted) {
          setRows(result.items);
          setNextPage({ filterKey, cursor: result.nextCursor });
        }
      } catch {
        if (!controller.signal.aborted) setError("No pudimos consultar los comunicados en este momento.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [cursor, filterKey, range, junta, query, retry]);
  const matchesBoard = (item: Publication) => junta === "todas" || matchesJunta(item, junta) || (readMetadata(item.metadata).portalPlacements as { junta: string }[] | undefined)?.some((placement) => matchesJunta({ junta: placement.junta, level: "" }, junta));
  const entries = boardItems(rows, "comunicados", new Date(), { allComunicados: true });
  const visibleEntries = entries;
  const sources = rows.filter((item) => item.id.startsWith("padrones:") && item.category === "Comunicados" && matchesBoard(item));
  const syncStatus = sync.find((item) => item.source === "Comunicados");
  const incomplete = !syncStatus || (syncStatus.sync_status && syncStatus.sync_status !== "OK") || !syncStatus.last_successful_sync_at;
  const emptyMessage = incomplete
    ? "No pudimos confirmar comunicados en este momento. La sincronización de Comunicados está incompleta o pendiente; consultá el portal oficial."
    : range !== "all" && entries.length > 0
      ? `No hay comunicados en los últimos ${range === "7" ? "7" : "30"} días. Probá con ${range === "7" ? "30 días o Todos" : "Todos"}.`
      : "No hay comunicados indexados para esta selección.";
  return <section className="space-y-4 pb-16 md:pb-0">
    <VisualSectionBanner kind="novedades" title="Comunicados" description="Novedades y avisos oficiales de las Juntas, con prioridad a lo más reciente." />
    <div className="flex flex-wrap gap-2" role="group" aria-label="Período de comunicados">
      {([["7", "Últimos 7 días"], ["30", "Últimos 30 días"], ["all", "Todos"]] as const).map(([key, label]) =>
        <Button key={key} variant={range === key ? "default" : "outline"} onClick={() => setRange(key)} className="min-h-10 rounded-xl" aria-pressed={range === key}>{label}</Button>)}
    </div>
    <div className="max-w-lg"><Label htmlFor="comunicados-junta">Junta</Label><Select value={junta} onValueChange={(value) => setJunta((value || "todas") as typeof junta)}><SelectTrigger id="comunicados-junta" className="mt-1 h-11 rounded-xl border-[#c8e1f1] bg-white"><SelectValue placeholder="Todas las juntas" /></SelectTrigger><SelectContent><SelectItem value="todas">Todas las juntas</SelectItem>{OFFICIAL_JUNTAS.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent></Select></div>
    {query.trim() && <p className="text-sm text-[var(--text-secondary)]">Filtrando por búsqueda: {query}</p>}
    {loading ? <p role="status" className="rounded-xl bg-white p-4">Consultando comunicados publicados…</p> : error ? <div role="alert" className="rounded-xl border border-amber-200 bg-white p-4"><p>{error}</p><Button variant="outline" onClick={() => setRetry((value) => value + 1)} className="mt-3 min-h-10 rounded-xl">Reintentar</Button></div>
      : visibleEntries.length ? <div className="grid gap-3 md:grid-cols-2">{visibleEntries.map((item) => <Card as="article" key={item.id} className="rounded-2xl p-4"><p className="text-xs font-bold text-[var(--accent-text)]">{item.junta || "Junta no informada"}{item.source_published_at ? ` · ${item.source_published_at}` : ""}</p><h2 className="mt-1 font-bold text-[var(--text-primary)]">{item.title}</h2><OfficialPublicationSummary item={item} />{!officialMetadata(item) && <p className="mt-1 text-sm text-[var(--text-secondary)]">{dateLabel(item.starts_at, true)}{item.location ? ` · ${item.location}` : ""}</p>}<div className="mt-3 flex flex-wrap gap-2"><Button variant="outline" onClick={() => onOpen(item)} className="min-h-10 rounded-xl">Ver detalle</Button><a href={item.official_url} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 rounded-xl bg-[#0878be] px-3 text-sm font-bold text-white">Fuente oficial <ExternalLink className="size-4" /></a></div></Card>)}</div>
      : <div role="status" className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface-primary)] p-5"><h2 className="font-bold text-[var(--text-primary)]">{emptyMessage}</h2><p className="mt-1 text-sm text-[var(--text-secondary)]">{incomplete ? "La última sincronización de Comunicados no fue exitosa; se conservaron los datos anteriores cuando estaban disponibles." : "Esto no significa que la Junta no haya publicado novedades. Consultá las fuentes originales mientras se completa la clasificación."}</p></div>}
    {!loading && !error && (cursorHistory.length > 0 || nextCursor) && <div className="flex items-center justify-center gap-2" role="navigation" aria-label="Paginación de comunicados">
      <Button variant="outline" onClick={() => { if (cursorHistory.length) { const previous = cursorHistory[cursorHistory.length - 1]; setPageState({ filterKey, history: cursorHistory.slice(0, -1), cursor: previous }); } }} disabled={!cursorHistory.length} className="min-h-10 rounded-xl">Anterior</Button>
      <span className="text-sm font-semibold text-[var(--text-secondary)]">{cursorHistory.length + 1}</span>
      <Button variant="outline" onClick={() => { if (nextCursor) { setPageState({ filterKey, history: [...cursorHistory, cursor], cursor: nextCursor }); } }} disabled={!nextCursor} className="min-h-10 rounded-xl">Siguiente</Button>
    </div>}
    {sources.length > 0 && <div><h2 className="mb-2 font-bold text-[var(--text-primary)]">Documentos originales para verificar</h2><div className="flex flex-wrap gap-2">{sources.filter((item) => junta === "todas" || matchesJunta(item, junta)).map((item) => <a key={item.id} href={item.official_url} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-[#c8e1f1] bg-white px-3 text-sm font-semibold text-[#075f9b]">{item.junta} <ExternalLink className="size-4" /></a>)}</div></div>}
    {!entries.length && !sources.length && !loading && !error && <a href="https://padrones.educaciontuc.gov.ar/" target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-[#075f9b] underline">Consultar portal oficial de Juntas <ExternalLink className="size-4" /></a>}
  </section>;
}

function OfficialBoardSection({ view, publications, query, junta, setJunta, onOpen }: { view: BoardView; publications: Publication[]; query: string; junta: (typeof OFFICIAL_JUNTAS)[number]["id"] | "todas"; setJunta: (value: (typeof OFFICIAL_JUNTAS)[number]["id"] | "todas") => void; onOpen: (item: Publication) => void }) {
  const day = useTucumanDay();
  const [title, description] = viewTitles[view];
  const [rows, setRows] = useState<Publication[]>([]);
  const [cursor, setCursor] = useState<string | null>("");
  const [loading, setLoading] = useState(true);
  const [boardError, setBoardError] = useState("");
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [references, setReferences] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const remote = view === "comunicados" || view === "llamados" || view === "actos";
  useEffect(() => {
    if (!remote) return;
    const current = ++generation.current;
    const controller = new AbortController();
    const params = new URLSearchParams({ view, junta, mode: references && view === "llamados" ? "references" : "current", cursor: "", q: query.trim() });
    fetch(`/api/boards?${params}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => { if (!response.ok) throw new Error("BOARD_LOAD_FAILED"); return response.json() as Promise<{ items: Publication[]; nextCursor: string | null; lastUpdatedAt?: string | null }>; })
      .then((result) => { if (!controller.signal.aborted && generation.current === current) { setRows(result.items); setCursor(result.nextCursor); setLastUpdatedAt(result.lastUpdatedAt || null); } })
      .catch(() => { if (!controller.signal.aborted && generation.current === current) setBoardError("No pudimos consultar los documentos de Juntas."); })
      .finally(() => { if (!controller.signal.aborted && generation.current === current) setLoading(false); });
    return () => controller.abort();
  }, [remote, view, junta, query, references, retry, day]);
  const loadMore = async () => {
    if (!cursor || loading) return;
    const current = generation.current;
    setLoading(true); setBoardError("");
    const params = new URLSearchParams({ view, junta, mode: references && view === "llamados" ? "references" : "current", cursor, q: query.trim() });
    try {
      const response = await fetch(`/api/boards?${params}`, { cache: "no-store" });
      if (!response.ok) throw new Error("BOARD_LOAD_FAILED");
      const result = await response.json() as { items: Publication[]; nextCursor: string | null; lastUpdatedAt?: string | null };
      if (generation.current === current) { setRows((previous) => view === "comunicados" ? [...new Map([...previous, ...result.items].map(item => [item.id, item])).values()] : [...previous, ...result.items]); setCursor(result.nextCursor); setLastUpdatedAt(result.lastUpdatedAt || lastUpdatedAt); }
    } catch { if (generation.current === current) setBoardError("No pudimos consultar los documentos de Juntas."); }
    finally { if (generation.current === current) setLoading(false); }
  };
  const restart = (nextReferences = references) => {
    generation.current++;
    setRows([]); setCursor(""); setBoardError(""); setLastUpdatedAt(null); setLoading(true);
    setReferences(nextReferences); setRetry((value) => value + 1);
  };
  const matchesBoard = (item: Publication) => junta === "todas" || matchesJunta(item, junta) || (readMetadata(item.metadata).portalPlacements as { junta: string }[] | undefined)?.some(p => matchesJunta({ junta: p.junta, level: "" }, junta));
  const entries = (remote ? rows : boardItems(publications, view).filter((item) => matchesBoard(item) && (!query.trim() || normalizeSearchText(publicationSearchText(item)).includes(normalizeSearchText(query))))).filter((item) => view !== "comunicados" || isRecentComunicado(item));
  const sources = view === "comunicados" ? [] : publications.filter((item) => item.id.startsWith("padrones:") && (view === "actos" ? item.category === "Comunicados" : view === "llamados" ? item.category === "Llamados abiertos" : false) && matchesBoard(item));
  return <section className="space-y-4 pb-16 md:pb-0">
    <VisualSectionBanner kind={view === "padrones" || view === "llamados" ? "padrones" : "novedades"} title={title} description={description} />
    <div className="max-w-lg"><Label htmlFor="board-junta">Junta</Label><Select value={junta} onValueChange={(value) => { restart(); setJunta((value || "todas") as typeof junta); }}><SelectTrigger id="board-junta" className="mt-1 h-11 rounded-xl border-[#c8e1f1] bg-white"><SelectValue placeholder="Todas las juntas" /></SelectTrigger><SelectContent><SelectItem value="todas">Todas las juntas</SelectItem>{OFFICIAL_JUNTAS.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent></Select></div>
    {view === "llamados" && <div className="flex flex-wrap gap-2"><Button variant={!references ? "default" : "outline"} onClick={() => { if (references) restart(false); }}>Vigentes verificados</Button><Button variant={references ? "default" : "outline"} onClick={() => { if (!references) restart(true); }}>Documentos para consultar</Button></div>}
    {view === "llamados" && references && <p className="rounded-xl border border-amber-200 bg-[var(--surface-primary)] p-3 text-sm text-[var(--text-secondary)]">Estos documentos están en carpetas de Llamados. Su ubicación no confirma una inscripción abierta ni su vigencia. Revisá fecha y requisitos en la fuente oficial.</p>}
    {view === "llamados" && entries.some((item) => hasOfficialTopic(item, "CLASIFICACION_PENDIENTE")) && <p role="note" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">Los procedimientos pendientes se muestran para consulta y no están confirmados como llamados vigentes.</p>}
    {(view === "comunicados" || view === "padrones") && <p className="rounded-xl border border-[#c8e1f1] bg-white p-3 text-sm text-[#315d7a]">Estos son documentos oficiales. Una carpeta o un documento completo no equivale a un llamado vigente; comprobá siempre la fecha y los requisitos en la fuente.</p>}
    {entries.length ? <div className="grid gap-3 md:grid-cols-2">{entries.map((item) => <Card as="article" key={item.id} className="rounded-2xl p-4"><p className="text-xs font-bold text-[var(--accent-text)]">{item.junta || "Junta no informada"}</p>{view === "comunicados" && <p className="mt-1 text-xs text-[var(--text-secondary)]">{item.source_published_at ? `Publicado ${dateLabel(item.source_published_at)}` : "Fecha de publicación no informada"}</p>}<h2 className="mt-1 font-bold text-[var(--text-primary)]">{item.title}</h2><OfficialPublicationSummary item={item} />{!officialMetadata(item) && (view === "actos" || view === "llamados") && !references && <p className="mt-1 text-sm text-[var(--text-secondary)]">{dateLabel(item.starts_at, true)}{item.location ? ` · ${item.location}` : ""}</p>}<div className="mt-3 flex flex-wrap gap-2"><Button variant="outline" onClick={() => onOpen(item)} className="min-h-10 rounded-xl">Ver detalle</Button><a href={item.official_url} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 rounded-xl bg-[#0878be] px-3 text-sm font-bold text-white">Fuente oficial <ExternalLink className="size-4" /></a></div>{view === "comunicados" && <JuntaRevisions publicationId={item.id} />}</Card>)}</div>
      : (!remote || !loading && !boardError) && <div role="status" className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface-primary)] p-5"><h2 className="font-bold text-[var(--text-primary)]">{view === "comunicados" ? "No hay comunicados oficiales publicados hoy ni ayer" : references ? "No hay documentos de Llamados en esta selección" : view === "actos" ? "No hay actos de designación próximos" : view === "llamados" ? "No hay llamados abiertos vigentes" : "No hay documentos indexados en esta vista"}</h2><p className="mt-1 text-sm text-[var(--text-secondary)]">{view === "actos" || view === "llamados" ? `No hay registros individuales con fecha y vigencia verificadas en esta copia.${lastUpdatedAt ? ` Última actualización: ${dateLabel(lastUpdatedAt, true)}.` : ""}` : "Esto no significa que la Junta no haya publicado novedades. Consultá las fuentes originales mientras se completa la clasificación."}</p></div>}
    {sources.length > 0 && <div><h2 className="mb-2 font-bold text-[var(--text-primary)]">Documentos originales para verificar</h2><div className="flex flex-wrap gap-2">{sources.filter((item) => junta === "todas" || matchesJunta(item, junta)).map((item) => <a key={item.id} href={item.official_url} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-[#c8e1f1] bg-white px-3 text-sm font-semibold text-[#075f9b]">{item.junta} <ExternalLink className="size-4" /></a>)}</div></div>}
    {remote && loading && <p role="status" className="text-sm text-[var(--text-secondary)]">Consultando documentos…</p>}
    {remote && boardError && <div role="alert"><p>{boardError}</p><Button variant="outline" onClick={() => cursor && rows.length ? void loadMore() : restart()}>Reintentar</Button></div>}
    {remote && cursor && !loading && !boardError && <Button variant="outline" onClick={() => void loadMore()}>Cargar más documentos</Button>}
    {!entries.length && !sources.length && <a href="https://padrones.educaciontuc.gov.ar/" target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 text-sm font-semibold text-[#075f9b] underline">Consultar portal oficial de Juntas <ExternalLink className="size-4" /></a>}
  </section>;
}

type DashboardProps = { data: AppData | null; profile?: Profile; savedMap: Map<string, Saved>; reminderMap: Map<string, TrainingReminder>; matches: (item: Publication) => boolean; matchResult: (item: Publication) => MatchResult; isEligible?: (item: Publication) => boolean; onOpen: (item: Publication) => void; onRemind: (item: Publication) => void; onView: (view: View, query?: string) => void; loading: boolean; error: string };

const homeShortcuts: { label: string; caption: string; icon: typeof Home; view: View; image: string; query?: string }[] = [
  { label: "Conseguir cargo", caption: "El recorrido completo", icon: Compass, view: "cargo", image: "designaciones" },
  { label: "Noticias", caption: "Actualidad revisada", icon: Newspaper, view: "noticias", image: "novedades" },
  { label: "Agenda", caption: "Tus fechas y recordatorios", icon: CalendarDays, view: "agenda", image: "agenda" },
  { label: "Padrones", caption: "Listados y puntajes", icon: BookOpen, view: "padrones", image: "padrones" },
  { label: "Comunidad", caption: "Preguntá y compartí", icon: MessagesSquare, view: "comunidad", image: "comunidad" },
];

function Dashboard({ data, profile, savedMap, reminderMap, matches, matchResult, isEligible, onOpen, onRemind, onView, loading, error }: DashboardProps) {
  const now = new Date();
  const publications = data?.publications || [];
  const sync = data?.sync || [];
  const visibleHomeShortcuts = homeShortcuts.filter(({ view }) =>
    view !== "actos" && view !== "llamados" || boardItems(publications, view, now).some((item) => sourceHealth(healthForPublication(item, sync), now) === "current"));
  const publicationMap = new Map(publications.map((item) => [item.id, item]));
  const currentForHome = (item: Publication) => canRecommendCurrentPublication({ lifecycle: publicationLifecycleForUI(item, now), health: healthForPublication(item, sync), now }) &&
    (item.kind !== "capacitacion" || parseTrainingMetadata(item.metadata)?.dateStatus === "confirmed" &&
      ["ABRE_HOY", "PROXIMAMENTE", "ABIERTA"].includes(enrollmentForUI(item, now)));
  const eventDate = (item: Publication) => savedMap.get(item.id)?.agenda_at || officialEventDate(item) || parseTrainingMetadata(item.metadata)?.registrationOpensAt || item.ends_at || item.starts_at;
  const relevant = isEligible || matches;
  const agenda = publications.filter((item) => {
    const date = safeDate(eventDate(item));
    return Boolean(savedMap.get(item.id)?.in_agenda) && Boolean(date && date.getTime() >= now.getTime());
  }).sort((a, b) => safeDate(eventDate(a))!.getTime() - safeDate(eventDate(b))!.getTime());
  const manualEvents = data?.manualEvents || [];
  const upcomingManualAgenda = manualEvents.flatMap((item) => { const startsAt = safeDate(item.starts_at); return startsAt && startsAt.getTime() >= now.getTime() ? [{ title: item.title, startsAt: item.starts_at }] : []; });
  const nextAgendaEntry = [...agenda.map((item) => ({ title: item.title, startsAt: eventDate(item) || "" })), ...upcomingManualAgenda].filter((item) => Boolean(safeDate(item.startsAt))).sort((a, b) => (safeDate(a.startsAt)?.getTime() ?? Number.MAX_SAFE_INTEGER) - (safeDate(b.startsAt)?.getTime() ?? Number.MAX_SAFE_INTEGER))[0];
  const todayEvents = agenda.filter((item) => calendarDayDistance(eventDate(item), now) === 0).length + manualEvents.filter((item) => calendarDayDistance(item.starts_at, now) === 0).length;
  const vacancies = publications.filter((item) => hasOfficialTopic(item, "INSCRIPCION_SIME") && publicationLifecycleForUI(item, now) === "ACTIVE" && currentForHome(item) && relevant(item)).sort((a, b) => matchResult(b).score - matchResult(a).score);
  const candidate = (item: Publication) => { const metadata = parseTrainingMetadata(item.metadata), result = matchResult(item); return { kind: item.kind === "informacion" ? "junta" as const : item.kind, registrationOpensAt: metadata?.registrationOpensAt, registrationClosesAt: metadata?.registrationClosesAt, eventAt: eventDate(item), matched: matches(item), inAgenda: Boolean(savedMap.get(item.id)?.in_agenda), updatedAt: item.updated_at, matchScore: result.status === "unconfigured" ? undefined : result.score }; };
  const compare = (a: Publication, b: Publication) => compareHomePriority(candidate(a), candidate(b), now);
  const profileReady = Boolean(profile && (profile.levels.length || profile.boards.length) && (profile.areas.length || profile.subjects.length || profile.roles.length || profile.circuits.length || profile.training_interests.length));
  const upcoming = publications.filter((item) => {
    const metadata = parseTrainingMetadata(item.metadata);
    return item.kind === "capacitacion" && metadata?.dateStatus === "confirmed"
      && currentForHome(item) && enrollmentForUI(item, now) !== "SIN_CUPO" && ["today", "tomorrow", "two-three", "four-seven", "eight-fourteen", "open"].includes(registrationState(metadata?.registrationOpensAt, metadata?.registrationClosesAt, now));
  }).sort((a, b) => {
    const aDates = parseTrainingMetadata(a.metadata), bDates = parseTrainingMetadata(b.metadata);
    const aRank = homeTrainingEnrollmentRank(aDates?.registrationOpensAt, aDates?.registrationClosesAt, now);
    const bRank = homeTrainingEnrollmentRank(bDates?.registrationOpensAt, bDates?.registrationClosesAt, now);
    if (aRank !== bRank) return aRank - bRank;
    const aOpen = Date.parse(aDates?.registrationOpensAt || ""), bOpen = Date.parse(bDates?.registrationOpensAt || "");
    const aFuture = Number.isFinite(aOpen) && aOpen > now.getTime(), bFuture = Number.isFinite(bOpen) && bOpen > now.getTime();
    if (aFuture && bFuture && a.source === "Capacitación Docente" && b.source === "Capacitación Docente") return aOpen - bOpen;
    return Number(relevant(b)) - Number(relevant(a)) || compare(a, b);
  });
  const eligibleUpcoming = upcoming.filter((item) => relevant(item));
  const nextTraining = profileReady ? eligibleUpcoming[0] : undefined, nextMetadata = nextTraining ? parseTrainingMetadata(nextTraining.metadata) : null, nextMatch = nextTraining ? matchResult(nextTraining) : null;
  const forYou = publications.filter((item) => currentForHome(item) && (item.kind !== "capacitacion" || enrollmentForUI(item, now) !== "SIN_CUPO") && (item.kind !== "vacante" || publicationLifecycleForUI(item, now) === "ACTIVE") && relevant(item) && !isGeneralNotice(item) && item.id !== nextTraining?.id && item.id !== vacancies[0]?.id).sort(compare).slice(0, 2);
  const unreadByPublication = new Map<string, Notice>();
  for (const notice of data?.notifications || []) {
    if (Boolean(notice.read) || unreadByPublication.has(notice.publication_id)) continue;
    const item = publicationMap.get(notice.publication_id);
    if (item && publicationLifecycleForUI(item, now) !== "REMOVED_FROM_SOURCE" && (relevant(item) || isGeneralNotice(item) || savedMap.has(item.id))) unreadByPublication.set(notice.publication_id, notice);
  }
  const unread = [...unreadByPublication.values()];
  const alreadySurfaced = new Set([nextTraining?.id, ...forYou.map((item) => item.id), vacancies[0]?.id].filter(Boolean));
  const importantNotice = unread.map((notice) => ({ notice, publication: publicationMap.get(notice.publication_id) })).find(({ publication }) => publication && (isGeneralNotice(publication) || (relevant(publication) && !alreadySurfaced.has(publication.id))));
  const primaryHomeIds = new Set([nextTraining?.id, ...forYou.map((item) => item.id), vacancies[0]?.id, importantNotice?.publication?.id].filter(Boolean));
  const latest = [...publications].filter((item) => currentForHome(item) && (item.kind !== "capacitacion" || enrollmentForUI(item, now) !== "SIN_CUPO") && !primaryHomeIds.has(item.id) && (relevant(item) || isGeneralNotice(item))).sort((a, b) => new Date(b.last_changed_at || b.updated_at).getTime() - new Date(a.last_changed_at || a.updated_at).getTime()).slice(0, 3);
  const profileNeedsDetail = !profileReady || !publications.some((item) => matchResult(item).confidence >= 70);
  const priorityLabel = (item: Publication) => {
    if (item.kind === "capacitacion") {
      const state = enrollmentForUI(item, now);
      if (state === "ABRE_HOY") return "🔥 ABRE HOY";
      if (state === "ABIERTA") return isClosingSoon(parseTrainingMetadata(item.metadata)) ? "🟢 INSCRIPCIÓN ABIERTA ⏰" : "🟢 INSCRIPCIÓN ABIERTA";
    }
    const itemCandidate = candidate(item), rank = homePriority(itemCandidate, now), days = calendarDayDistance(itemCandidate.registrationOpensAt, now);
    return rank === 0 ? "🔥 ABRE HOY" : rank === 1 ? "🔥 ABRE MAÑANA" : rank <= 4 ? `🔥 ABRE EN ${days} DÍAS` : rank === 5 ? "🟢 INSCRIPCIÓN ABIERTA" : rank === 6 ? "🎯 DESIGNACIÓN PARA VOS" : rank === 7 ? "📅 PRÓXIMO EN AGENDA" : "NOVEDAD PARA VOS";
  };

  if (error && !data) return <section className="grid min-h-[65vh] place-items-center"><div className="max-w-lg rounded-3xl border border-[#ead6b8] bg-white p-8 text-center shadow-sm"><WifiOff className="mx-auto size-10 text-[#b57828]" /><h1 className="mt-4 text-2xl font-black">No pudimos cargar tu panel</h1><p className="mt-2 text-[#61766f]">{error}</p><Button onClick={() => window.location.reload()} className="mt-6 h-11 rounded-xl bg-[#17362d] px-6 text-white"><RefreshCw className="size-4" />Reintentar</Button></div></section>;

  return <div className="daily-home">
    <header className="home-hero">
      <div className="home-hero-top"><h1 className="sr-only">DocenteTuc · Tu información educativa en un solo lugar</h1></div>
      <HomeNewsCarousel excludedOriginIds={[...primaryHomeIds].filter((id): id is string => typeof id === "string")} />
    </header>
    <div className="home-wave" aria-hidden="true"><svg viewBox="0 0 1440 90" preserveAspectRatio="none"><path d="M0 50 C240 92 470 10 720 40 C970 70 1200 8 1440 38 L1440 90 L0 90 Z" /></svg></div>
    <section id="home-accesos" className="home-shortcuts" aria-labelledby="home-shortcuts-title"><div className="home-section-title"><div><p>ACCESOS PRINCIPALES</p><h2 id="home-shortcuts-title">Explorá la plataforma</h2></div></div><div className="home-shortcut-grid">{visibleHomeShortcuts.map(({ label, caption, icon: Icon, view, image, query }) => <button key={label} type="button" className={`home-shortcut home-shortcut-${image}`} onClick={() => onView(view, query)}><span className="home-shortcut-icon"><Icon className="size-6" aria-hidden="true" /></span><span className="home-shortcut-copy"><strong>{label}</strong><small>{caption}</small></span><ChevronRight className="home-shortcut-arrow size-4" aria-hidden="true" /></button>)}</div></section>

    <div className="home-feature-grid">
      <section className="home-resources" aria-labelledby="home-resources-title">
        <span className="home-resources-art" aria-hidden="true"><BookOpen className="size-10" /><i /><i /><i /></span>
        <div><p className="home-kicker">RECURSOS</p><h2 id="home-resources-title">Recursos para tu tarea docente</h2><p>Capacitaciones, materiales y orientaciones para acompañar tu práctica todos los días.</p><div className="home-resources-actions"><button type="button" onClick={() => onView("capacitaciones")}>Capacitaciones <ChevronRight className="size-4" /></button><button type="button" onClick={() => onView("informacion")}>Información útil <ChevronRight className="size-4" /></button></div></div>
      </section>
      <HomeFdciOpenings items={publications} onOpen={onOpen} onView={onView} loading={loading} />
    </div>

    <InstallInvitation />

    <section className="home-section home-for-you"><div className="home-section-title"><div><p>IMPORTANTE PARA VOS</p><h2>Oportunidades a tu medida</h2></div><button onClick={() => onView("capacitaciones")}>Ver oportunidades <ChevronRight className="size-4" /></button></div>
      {loading ? <HomeSkeleton /> : <>
        {nextTraining && nextMetadata && <div className="home-next-registration"><button className="home-next-main" onClick={() => onOpen(nextTraining)}><span className="home-next-eyebrow">{priorityLabel(nextTraining)}</span><strong>{nextTraining.title}</strong><small>{nextTraining.source}</small><span className="home-next-dates">📅 Abre: {dateLabel(nextMetadata.registrationOpensAt || null, Boolean(nextMetadata.registrationHasTime))}{nextMetadata.registrationClosesAt ? ` · Cierra: ${dateLabel(nextMetadata.registrationClosesAt, true)}` : ""}</span>{nextMatch?.status !== "unconfigured" && nextMatch?.score != null && <span className="home-match">{nextMatch.score}% compatible con tu perfil</span>}</button><div className="home-next-actions"><button onClick={() => onOpen(nextTraining)}>{enrollmentForUI(nextTraining, now) === "ABIERTA" ? "Inscribirme" : "Ver curso"}</button>{canScheduleTrainingReminder(nextMetadata, nextTraining.status, nextTraining.normalized_status, now) && <button onClick={() => onRemind(nextTraining)}><Bell className="size-4" />{reminderMap.has(trainingReminderKey(nextMetadata)) ? "Avisos activos" : "Avisarme"}</button>}</div>{upcoming.length > 1 && <button className="home-next-more" onClick={() => onView("capacitaciones")}>{upcoming.length - 1} {upcoming.length === 2 ? "inscripción más próxima en Inicio" : "inscripciones más próximas en Inicio"} <ChevronRight className="size-4" /></button>}</div>}
        {forYou.length ? <div className="home-priority-list">{forYou.map((item) => { const result = matchResult(item), metadata = parseTrainingMetadata(item.metadata), reminded = metadata ? reminderMap.has(trainingReminderKey(metadata)) : false; return <article key={item.id}><button className="home-priority-main" onClick={() => onOpen(item)}><span className="home-priority-badge">{priorityLabel(item)}</span><strong>{item.title}</strong><small>{[item.level || item.junta || item.category, item.character].filter(Boolean).join(" · ")} · confianza {result.confidence}% · {item.source}</small>{result.status !== "unconfigured" && <span className="home-match">{result.score}% compatible</span>}</button><div className="home-priority-actions"><button onClick={() => onOpen(item)}>Ver</button>{item.kind === "capacitacion" && canScheduleTrainingReminder(metadata, item.status, item.normalized_status, now) && <button onClick={() => onRemind(item)}><Bell className="size-4" />{reminded ? "Aviso activo" : "Avisarme"}</button>}</div></article>; })}</div> : !nextTraining && <p className="home-empty-line">No encontramos coincidencias en la selección de Inicio. Abrí «Para mí» para revisar todo el catálogo.</p>}
        {profileNeedsDetail && <button className="home-profile-nudge" onClick={() => onView("perfil")}><span><strong>{profileReady ? "Sumá detalles a tu perfil" : "Completá tu perfil"}</strong><small>{profileReady ? "Podés completar tus preferencias para afinar las recomendaciones de Inicio." : "Recibí oportunidades más precisas."}</small></span><ChevronRight className="size-5" /></button>}
      </>}
    </section>

    <button type="button" onClick={() => onView("comunidad")} className="home-section flex w-full items-center gap-4 rounded-2xl p-4 text-left transition hover:border-[var(--dt-lilac)] hover:shadow-sm sm:p-5">
      <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)]"><MessagesSquare className="size-6" aria-hidden="true" /></span>
      <span className="min-w-0 flex-1"><span className="block text-xs font-black uppercase tracking-[.14em] text-[var(--accent-text)]">Comunidad Docente</span><span className="mt-1 block font-extrabold text-[var(--text-primary)]">Preguntá, compartí y ayudá a otros docentes</span><span className="mt-1 block text-sm text-[var(--text-muted)]">Conversaciones y respuestas sobre docencia.</span></span><ChevronRight className="size-5 shrink-0 text-[var(--accent-text)]" aria-hidden="true" />
    </button>

    <section className="home-section home-today"><div className="home-section-title"><div><p>RESUMEN DEL DÍA</p><h2>Hoy en tu actividad docente</h2></div></div><div className="home-summary"><button onClick={() => onView("agenda")}><CalendarDays className="size-5" /><span><strong>{todayEvents}</strong> {todayEvents === 1 ? "evento" : "eventos"}</span><ChevronRight className="size-4" /></button><button onClick={() => onView("vacantes")}><BriefcaseBusiness className="size-5" /><span><strong>{vacancies.length}</strong> oportunidades compatibles en Inicio</span><ChevronRight className="size-4" /></button><button onClick={() => onView("alertas")}><Bell className="size-5" /><span><strong>{unread.length}</strong> {unread.length === 1 ? "alerta relevante" : "alertas relevantes"}</span><ChevronRight className="size-4" /></button></div></section>

    <section className="home-split"><button onClick={() => onView("agenda")}><span className="home-kicker">PRÓXIMO · AGENDA</span>{nextAgendaEntry ? <><strong>{nextAgendaEntry.title}</strong><small>{dateLabel(nextAgendaEntry.startsAt, true)}</small></> : <><strong>Agenda al día</strong><small>Creá un evento personal cuando lo necesites.</small></>}<span>Ver agenda <ChevronRight className="size-4" /></span></button><button onClick={() => onView("vacantes")}><span className="home-kicker">DESIGNACIONES PARA VOS</span>{vacancies[0] ? <><strong>{vacancies[0].title}</strong><small>{vacancies.length} coincidencias en Inicio · mejor {matchResult(vacancies[0]).score}%</small></> : <><strong>Sin coincidencias en Inicio</strong><small>Abrí «Para mí» para consultar todo el catálogo.</small></>}<span>Ver designaciones <ChevronRight className="size-4" /></span></button></section>

    <section className="home-section"><div className="home-section-title"><div><p>TRÁMITES</p><h2>Información para resolver gestiones</h2></div><button onClick={() => onView("informacion")}>Ver trámites <ChevronRight className="size-4" /></button></div><button className="home-profile-nudge" onClick={() => onView("informacion")}><span><strong>Sueldo, legajo, licencias y certificados</strong><small>Consultá organismos, requisitos publicados y accesos oficiales.</small></span><ChevronRight className="size-5" /></button></section>

    <section className="home-section home-latest"><div className="home-section-title"><div><p>NOVEDADES RELEVANTES</p><h2>Información para tu actividad</h2></div><button onClick={() => onView("comunicados")}>Ver comunicados <ChevronRight className="size-4" /></button></div><HomeAdminNotices />{importantNotice && <button className="home-alert" onClick={() => onOpen(importantNotice.publication!)}><span>📣</span><span><strong>{isGeneralNotice(importantNotice.publication!) ? "INFORMACIÓN GENERAL" : "NOVEDAD PARA VOS"}</strong><small>{importantNotice.notice.title}</small></span><ChevronRight className="size-5" /></button>}{latest.length ? <div>{latest.map((item) => <CompactItem key={item.id} item={item} saved={savedMap.has(item.id)} onOpen={() => onOpen(item)} />)}</div> : !importantNotice && <p className="home-empty-line">No hay novedades relevantes nuevas.</p>}</section>
    <HomeLatestNews />
  </div>;
}

function HomeAdminNotices() {
  const [notices, setNotices] = useState<AdminNotice[]>([]);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch("/api/notices", { cache: "no-store" });
        if (!response.ok) return;
        const rows = await response.json() as AdminNotice[];
        if (active) setNotices(Array.isArray(rows) ? rows : []);
      } catch { /* Official publications remain visible if notices are unavailable. */ }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  return <div className="space-y-2">{notices.map((notice) => <article key={notice.id} className="rounded-xl border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3 text-[var(--text-primary)]">
    <strong className="block text-xs uppercase tracking-wide text-[var(--warning-text)]">{notice.priority === "urgente" ? "Aviso urgente" : notice.priority === "importante" ? "Aviso importante" : "Aviso de DocenteTuc"}</strong>
    <h3 className="mt-1 font-black">{notice.title}</h3><p className="mt-1 whitespace-pre-wrap break-words text-sm">{notice.body}</p>
    {notice.url && <a href={notice.url} target="_blank" rel="noreferrer" className="mt-2 inline-flex min-h-10 items-center text-sm font-bold underline">Más información ↗</a>}
  </article>)}</div>;
}

function HomeSkeleton() { return <div className="home-skeleton" aria-label="Cargando oportunidades"><span /><span /><span /></div>; }

function ReminderDialog({ publication, advances, onAdvances, onClose, onSave }: { publication: Publication | null; advances: number[]; onAdvances: (value: number[]) => void; onClose: () => void; onSave: () => void }) {
  const metadata = publication ? parseTrainingMetadata(publication.metadata) : null;
  const options: [number, string][] = [[10080, "7 días antes"], [4320, "3 días antes"], [1440, "1 día antes"], [60, "1 hora antes"], [0, "Cuando abra"]];
  return <Dialog open={Boolean(publication)} onOpenChange={(open) => !open && onClose()}><DialogContent><DialogHeader><DialogTitle className="flex items-center gap-2 text-[#062b55]"><Bell className="size-5 text-[#0878be]" />Avisarme cuando abra</DialogTitle><DialogDescription>{publication?.title}</DialogDescription></DialogHeader>{metadata?.registrationOpensAt && <div className="rounded-2xl bg-[#edf6fc] p-4 text-sm text-[#335f7d]"><strong className="block">Apertura: {dateLabel(metadata.registrationOpensAt, Boolean(metadata.registrationHasTime))}</strong>{metadata.dateStatus === "tentative" ? <span>Fecha tentativa según {metadata.source}.</span> : !metadata.registrationHasTime && <span>La fuente oficial informa la fecha pero no el horario exacto.</span>}</div>}<fieldset className="space-y-2"><Label asChild><legend>Podés elegir más de un aviso</legend></Label>{options.map(([minutes, label]) => <button type="button" key={minutes} aria-pressed={advances.includes(minutes)} onClick={() => onAdvances(advances.includes(minutes) ? advances.filter((value) => value !== minutes) : [...advances, minutes])} className="dt-select-row flex min-h-11 w-full items-center justify-between rounded-xl border px-4 text-left font-semibold"><span>{label}</span><span aria-hidden="true">{advances.includes(minutes) ? "✓" : ""}</span></button>)}</fieldset><DialogFooter><Button variant="outline" onClick={onClose}>Cancelar</Button><Button onClick={onSave} disabled={!advances.length} className="bg-[#0878be] text-white"><Bell className="size-4" />Activar {advances.length || ""} {advances.length === 1 ? "aviso" : "avisos"}</Button></DialogFooter></DialogContent></Dialog>;
}

function AgendaDialog({ publication, at, notes, reminder, onAt, onNotes, onReminder, onClose, onSave }: { publication: Publication | null; at: string; notes: string; reminder: string; onAt: (value: string) => void; onNotes: (value: string) => void; onReminder: (value: string) => void; onClose: () => void; onSave: () => void }) {
  return <Dialog open={Boolean(publication)} onOpenChange={(open) => !open && onClose()}><DialogContent><DialogHeader><DialogTitle className="flex items-center gap-2 text-[var(--text-primary)]"><CalendarDays className="size-5 text-[var(--accent-text)]" />Agendar trámite</DialogTitle><DialogDescription>{publication?.title}</DialogDescription></DialogHeader><div className="space-y-4"><div className="space-y-2"><Label htmlFor="procedure-agenda-at">Fecha y hora</Label><Input id="procedure-agenda-at" type="datetime-local" value={at} onChange={(event) => onAt(event.target.value)} className="h-11 rounded-xl" /></div><div className="space-y-2"><Label>Recordatorio</Label><Select value={reminder} onValueChange={(value) => onReminder(value || "one_day")}><SelectTrigger className="h-11 rounded-xl"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="one_day">1 día antes</SelectItem><SelectItem value="one_hour">1 hora antes</SelectItem><SelectItem value="at_time">A la hora elegida</SelectItem><SelectItem value="none">Sin recordatorio</SelectItem></SelectContent></Select></div><div className="space-y-2"><Label htmlFor="procedure-agenda-notes">Notas</Label><Textarea id="procedure-agenda-notes" value={notes} onChange={(event) => onNotes(event.target.value)} placeholder="Ej. Llevar DNI y copias" className="min-h-24 rounded-xl" /></div><p className="text-sm text-[var(--text-muted)]">Esta fecha es personal y no modifica la información oficial del trámite.</p></div><DialogFooter><Button variant="outline" onClick={onClose}>Cancelar</Button><Button onClick={onSave} disabled={!at} className="bg-[#0878be] text-white"><CalendarDays className="size-4" />Guardar en Agenda</Button></DialogFooter></DialogContent></Dialog>;
}

function InformationAgendaAction({ publication, saved, onSchedule, onRemove }: { publication: Publication | null; saved?: Saved; onSchedule: (item: Publication) => void; onRemove: (item: Publication) => void }) {
  if (!publication) return null;
  const scheduled = Boolean(saved?.in_agenda);
  return <div className="fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-[70] ml-auto max-w-[34rem] rounded-2xl border border-[var(--border)] bg-[var(--surface)]/95 p-2 shadow-xl backdrop-blur sm:right-3 sm:left-auto sm:w-[calc(36rem-1.5rem)]"><Button type="button" variant={scheduled ? "outline" : "default"} onClick={() => scheduled ? onRemove(publication) : onSchedule(publication)} className={`h-11 w-full rounded-xl ${scheduled ? "bg-white" : "bg-[#0878be] text-white"}`}><CalendarDays className="size-4" />{scheduled ? `Agendado${saved?.agenda_at ? ` · ${dateLabel(saved.agenda_at, true)}` : ""} · Quitar` : "Agendar trámite con fecha y notas"}</Button></div>;
}

function DesignationReturnDialog({ publication, onNo, onYes }: { publication: Publication | null; onNo: () => void; onYes: () => void }) {
  return <Dialog open={Boolean(publication)} onOpenChange={(open) => !open && onNo()}><DialogContent><DialogHeader><DialogTitle>¿Pudiste inscribirte?</DialogTitle><DialogDescription>{publication?.title}<br />Abrir SIME no cambia el estado automáticamente.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={onNo}>No todavía</Button><Button onClick={onYes} className="bg-[#0878be] text-white">✓ Sí, me inscribí</Button></DialogFooter></DialogContent></Dialog>;
}

const dateTimeInput = (value?: string | null) => { if (!value) return ""; const date = new Date(value); return Number.isNaN(date.getTime()) ? "" : new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
function DesignationForm({ publication, existing, onClose, onSaved }: { publication: Publication | null; existing?: DesignationTracking; onClose: () => void; onSaved: () => void }) {
  if (!publication) return null;
  return <DesignationFormContent key={`${publication.id}:${existing?.updated_at || "new"}`} publication={publication} existing={existing} onClose={onClose} onSaved={onSaved} />;
}

function DesignationFormContent({ publication, existing, onClose, onSaved }: { publication: Publication; existing?: DesignationTracking; onClose: () => void; onSaved: () => void }) {
  const facts = designationFacts(publication), [busy, setBusy] = useState(false), [reminderMode, setReminderMode] = useState(existing?.reminder_at ? "custom" : "none");
  const [form, setForm] = useState({ status: existing?.status || "GUARDADO", role: existing?.role || facts.role, subject: existing?.subject || publication.area, school: existing?.school || facts.school, address: existing?.address || "", locality: existing?.locality || facts.locality, appliedAt: dateTimeInput(existing?.applied_at), appointmentAt: dateTimeInput(existing?.appointment_at), shift: existing?.shift || facts.shift, board: existing?.board || facts.board, documentation: existing?.documentation || "", orderNumber: existing?.order_number || "", notes: existing?.notes || "", reminderAt: dateTimeInput(existing?.reminder_at) });
  const field = (key: keyof typeof form, label: string, type = "text") => <label className="space-y-1 text-sm font-semibold text-[var(--text-secondary)]">{label}<Input type={type} value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} className="h-11 bg-white" /></label>;
  const save = async () => {
    setBusy(true);
    try {
      const appointment = form.appointmentAt ? new Date(form.appointmentAt) : null;
      const reminderAt = reminderMode === "custom" ? form.reminderAt : appointment && reminderMode !== "none" ? new Date(appointment.getTime() - (reminderMode === "one_day" ? 86_400_000 : 7_200_000)).toISOString() : null;
      const response = await fetch("/api/app", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({ action: "save_designation", publicationId: publication.id, ...form, reminderAt }) }), result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || "No se pudo guardar");
      toast.success("Seguimiento de designación guardado"); onSaved();
    } catch (error) { toast.error(error instanceof Error ? error.message : "No se pudo guardar"); } finally { setBusy(false); }
  };
  return <Dialog open onOpenChange={(open) => !open && onClose()}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>Registrar designación</DialogTitle><DialogDescription>Completá solamente los datos que te sirvan. Podés modificarlos después.</DialogDescription></DialogHeader><div className="grid gap-4 sm:grid-cols-2"><label className="space-y-1 text-sm font-semibold text-[var(--text-secondary)]">Estado<Select value={form.status} onValueChange={(status) => setForm({ ...form, status: status || "GUARDADO" })}><SelectTrigger className="h-11 bg-white"><SelectValue /></SelectTrigger><SelectContent>{DESIGNATION_STATUSES.map((status) => <SelectItem key={status} value={status}>{status}</SelectItem>)}</SelectContent></Select></label>{field("role", "Cargo")}{field("subject", "Materia / área")}{field("school", "Establecimiento")}{field("address", "Dirección")}{field("locality", "Localidad")}{field("appliedAt", "Inscripción realizada", "datetime-local")}{field("appointmentAt", "Fecha de designación", "datetime-local")}{field("shift", "Turno")}{field("board", "Junta")}{field("documentation", "Documentación requerida")}{field("orderNumber", "Número / orden / posición")}<label className="space-y-1 text-sm font-semibold text-[var(--text-secondary)] sm:col-span-2">Observaciones<Textarea value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} className="min-h-24 bg-white" /></label><label className="space-y-1 text-sm font-semibold text-[var(--text-secondary)] sm:col-span-2">Recordarme<Select value={reminderMode} onValueChange={(value) => setReminderMode(value || "none")}><SelectTrigger className="h-11 bg-white"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="none">Sin recordatorio</SelectItem>{form.appointmentAt && <><SelectItem value="one_day">1 día antes</SelectItem><SelectItem value="two_hours">2 horas antes</SelectItem></>}<SelectItem value="custom">Hora personalizada</SelectItem></SelectContent></Select>{reminderMode === "custom" && <Input type="datetime-local" value={form.reminderAt} onChange={(event) => setForm({ ...form, reminderAt: event.target.value })} className="mt-2 h-11 bg-white" />}</label></div><DialogFooter><Button variant="outline" onClick={onClose}>Cancelar</Button><Button onClick={() => void save()} disabled={busy || (reminderMode === "custom" && !form.reminderAt)} className="bg-[#0878be] text-white">Guardar seguimiento</Button></DialogFooter></DialogContent></Dialog>;
}

function VisualSectionBanner({ kind, title, description, action }: { kind: "vacantes" | "capacitaciones" | "agenda" | "informacion" | "padrones" | "novedades"; title: string; description: string; action?: ReactNode }) {
  return <header className={`dt-visual-banner dt-banner-${kind}`}>
    <div className="dt-banner-copy"><p className="dt-banner-eyebrow">DocenteTuc · Tucumán</p><h1>{title}</h1><p>{description}</p></div>
    {action && <div className="dt-banner-action">{action}</div>}
  </header>;
}

function PageHeader({ view, count, filter = "todas", query = "", syncing = false, onSync, onAskAI }: { view: View; count: number; filter?: string; query?: string; syncing?: boolean; onSync?: () => void; onAskAI?: () => void }) {
  const [defaultTitle, subtitle] = viewTitles[view];
  const isNovedades = filter === "nuevas" || (filter !== "comunicados" && /novedad/.test(normalize(query)));
  const isComunicados = filter === "comunicados" || (filter !== "nuevas" && /comunicad/.test(normalize(query)));
  const isNewsTab = view === "junta" && (isNovedades || isComunicados);
  const title = isNewsTab ? (isNovedades ? "Novedades" : "Últimas novedades de Comunicados") : defaultTitle;
  const action = view === "vacantes" || view === "capacitaciones" ? undefined : <div className="flex flex-wrap gap-2">{onAskAI && <Button onClick={onAskAI} className="rounded-xl bg-[#0878be] text-[var(--text-on-accent)]"><Sparkles className="size-4" />Preguntar a IA</Button>}{onSync && <Button onClick={onSync} disabled={syncing} variant="outline" className="dt-refresh-button rounded-xl"><RefreshCw className={`size-4 ${syncing ? "animate-spin" : ""}`} />Actualizar</Button>}</div>;
  const kind = view === "vacantes" || view === "capacitaciones" ? view : view === "junta" ? (isNewsTab ? "novedades" : "padrones") : "informacion";
  return <VisualSectionBanner kind={kind} title={title} description={view === "perfil" ? subtitle : `${subtitle} · ${count} ${view === "vacantes" ? filter === "para-mi" ? "en esta página" : "resultados cargados" : view === "capacitaciones" ? filter === "para-mi" ? "en esta página" : "en esta selección" : "resultados"}`} action={action} />;
}

function Filters({ filter, setFilter: onFilterChange, junta, setJunta, character, setCharacter, query, setQuery, kind, date, setDate, source, setSource: onSourceChange, compatibility, setCompatibility, sort, setSort, hasTrainingTerritoryData, circuit, setCircuit }: { filter: string; setFilter: (value: string) => void; junta: (typeof OFFICIAL_JUNTAS)[number]["id"] | "todas"; setJunta: (value: (typeof OFFICIAL_JUNTAS)[number]["id"] | "todas") => void; character: string; setCharacter: (value: string) => void; query: string; setQuery: (value: string) => void; kind: View; date: string; setDate: (value: string) => void; source: string; setSource: (value: string) => void; compatibility: string; setCompatibility: (value: string) => void; sort: string; setSort: (value: string) => void; hasTrainingTerritoryData: boolean; circuit: string; setCircuit: (value: string) => void }) {
  const setFilter = (value: string) => onFilterChange(value);
  const setSource = (value: string) => { onSourceChange(value); if (kind === "capacitaciones") setFilter("todas"); };
  const activeFilterCount = kind === "capacitaciones" ? Number(source !== "todas") + Number(filter !== "todas") + Number(character !== "todos") + Number(date !== "") + Number(compatibility !== "todas") + Number(circuit !== "todos") : Number(junta !== "todas") + Number(character !== "todos") + Number(query.trim() !== "");
  const clearTrainingFilters = () => { setSource("todas"); setCharacter("todos"); setDate(""); setCompatibility("todas"); setCircuit("todos"); setFilter("todas"); };
  const clearDesignationFilters = () => { setJunta("todas"); setCharacter("todos"); setQuery(""); setFilter("todas"); };
  const tabs = kind === "capacitaciones" ? [["todas", "Todas"], ["para-mi", "⭐ Para mí"], ["proximamente", "Próximas"], ["abiertas", "Abiertas"], ["finalizadas", "Finalizadas"]] as const : kind === "junta" ? [["para-mi", "Para mí"], ["todas", "Todo"], ["llamados", "Llamados abiertos"], ["padrones", "Padrones"], ["comunicados", "Comunicados"], ["nuevas", "Novedades"]] as const : kind === "vacantes" ? [["todas", "Todas"], ["para-mi", "⭐ Para mí"], ["finalizadas", "Finalizadas"]] as const : [["para-mi", "Para mí"], ["todas", "Todas"]] as const;
  return <section className="dt-filters-band mb-6 rounded-2xl border border-[#c8e1f1] bg-white p-3 shadow-sm">
    {kind === "capacitaciones" && <><p className="mb-1 text-xs font-black uppercase tracking-wide text-[#52708c]">Plataformas</p><div className="flex flex-wrap gap-2 pb-1">{[["platform:fdci", "FDCI"], ["platform:infod", "INFoD"], ["platform:cenet", "CeNET"], ["todas", "Ver todas"]].map(([id, label]) => <FilterChip key={id} onClick={() => setSource(id)} selected={source === id} className="min-h-10 px-4 text-sm font-bold">{label}</FilterChip>)}</div>{source !== "todas" && <p className="mt-1 text-xs font-semibold text-[#315d7a]">{source === "platform:fdci" ? "FDCI" : source === "platform:infod" ? "INFoD / AulaS-TIC" : "CeNET / INET"} <button onClick={() => setSource("todas")} className="ml-1 underline">× Quitar filtro</button></p>}</>}
    <div className="mt-2 flex gap-2 overflow-x-auto border-t border-[#e3eff7] pt-2">{tabs.map(([id, label]) => <FilterChip key={id} onClick={() => setFilter(id)} selected={filter === id} className="min-h-9 shrink-0 px-3 text-xs font-bold">{label}</FilterChip>)}</div>
    {kind === "vacantes" && <div className="mt-2 grid grid-cols-1 gap-2 border-t border-[#e3eff7] pt-2 min-[460px]:grid-cols-2"><Select value={junta} onValueChange={(value) => setJunta((value || "todas") as typeof junta)}><SelectTrigger className="h-10 min-w-0 rounded-xl border-[#c8e1f1]"><SelectValue placeholder="Junta" /></SelectTrigger><SelectContent><SelectItem value="todas">Todas las juntas</SelectItem>{OFFICIAL_JUNTAS.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent></Select><Select value={character} onValueChange={(value) => setCharacter(value || "todos")}><SelectTrigger className="h-10 min-w-0 rounded-xl border-[#c8e1f1]"><SelectValue placeholder="Carácter" /></SelectTrigger><SelectContent><SelectItem value="todos">Todos los caracteres</SelectItem>{OFFICIAL_CHARACTERS.map((item) => <SelectItem key={item} value={item}>{item}</SelectItem>)}</SelectContent></Select><div className="relative min-w-0 min-[460px]:col-span-2"><Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#52708c]" /><Input value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Buscar cargo, materia o establecimiento" placeholder="Buscar cargo, materia o establecimiento..." className="h-10 rounded-xl border-[#c8e1f1] bg-white pl-10" />{query && <button aria-label="Limpiar búsqueda de designaciones" onClick={() => setQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 p-2"><X className="size-4" /></button>}</div>{activeFilterCount > 0 && <Button type="button" variant="outline" onClick={clearDesignationFilters} className="min-h-9 rounded-xl min-[460px]:col-span-2">Quitar filtros</Button>}</div>}
    {kind === "junta" && <details className="mt-2 border-t border-[#e3eff7] pt-2"><summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 font-bold text-[#17466b]"><SlidersHorizontal className="size-4 text-[#0878be]" />Filtrar por Junta<span className="ml-auto text-xs font-medium text-[#52708c]">{junta === "todas" ? "Opcional" : "1 activo"}</span></summary><Select value={junta} onValueChange={(value) => setJunta((value || "todas") as typeof junta)}><SelectTrigger className="mt-2 h-10 rounded-xl border-[#c8e1f1]"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="todas">Todas las juntas</SelectItem>{OFFICIAL_JUNTAS.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent></Select></details>}
    {kind === "capacitaciones" && <details className="mt-2 border-t border-[#e3eff7] pt-2"><summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 font-bold text-[#17466b]"><SlidersHorizontal className="size-4 text-[#0878be]" />Filtros<span className="ml-auto text-xs font-medium text-[#52708c]">{activeFilterCount ? `${activeFilterCount} activos` : "Opcional"}</span></summary><div className="flex flex-wrap gap-2 pt-2">{activeFilterCount > 0 && <Button type="button" variant="outline" onClick={clearTrainingFilters} className="min-h-9 rounded-xl">Quitar filtros</Button>}

    {kind === "capacitaciones" && <><FilterChip onClick={() => setFilter("sin-fecha")} selected={filter === "sin-fecha"} className="min-h-9 px-3 text-xs font-bold">Fecha no confirmada</FilterChip><Select value={character} onValueChange={(value) => setCharacter(value || "todos")}><SelectTrigger className="h-9 rounded-xl border-[#dce8e1]"><SelectValue placeholder="Modalidad" /></SelectTrigger><SelectContent><SelectItem value="todos">Toda modalidad</SelectItem><SelectItem value="virtual">Virtual</SelectItem><SelectItem value="presencial">Presencial</SelectItem><SelectItem value="semipresencial">Semipresencial / mixta</SelectItem></SelectContent></Select><Select value={compatibility} onValueChange={(value) => setCompatibility(value || "todas")}><SelectTrigger className="h-9 rounded-xl border-[#dce8e1]"><SelectValue placeholder="Compatibilidad" /></SelectTrigger><SelectContent><SelectItem value="todas">Toda compatibilidad</SelectItem><SelectItem value="high">85% o más · Alta</SelectItem><SelectItem value="good">70–84% · Parcial</SelectItem><SelectItem value="partial">50–69% · Baja</SelectItem><SelectItem value="unknown">Sin determinar</SelectItem></SelectContent></Select><Select value={sort} onValueChange={(value) => setSort(value || "recommended")}><SelectTrigger className="h-9 rounded-xl border-[#dce8e1]"><SelectValue placeholder="Ordenar" /></SelectTrigger><SelectContent><SelectItem value="recommended">Recomendadas</SelectItem><SelectItem value="opening">Próxima apertura</SelectItem><SelectItem value="open">Abiertas</SelectItem><SelectItem value="recent">Más recientes</SelectItem></SelectContent></Select><div className="flex gap-2"><FilterChip onClick={() => setDate(date === "week" ? "" : "week")} selected={date === "week"} className="min-h-9 px-3 text-xs font-bold">Abren esta semana</FilterChip><FilterChip onClick={() => setDate(date === "month" ? "" : "month")} selected={date === "month"} className="min-h-9 px-3 text-xs font-bold">Este mes</FilterChip></div>{hasTrainingTerritoryData && source === "platform:fdci" && <Select value={circuit} onValueChange={(value) => setCircuit(value || "todos")}><SelectTrigger className="h-9 rounded-xl border-[#dce8e1]"><SelectValue placeholder="Circuito" /></SelectTrigger><SelectContent><SelectItem value="todos">Todos los circuitos</SelectItem>{TUCUMAN_CIRCUITS.map((item) => <SelectItem key={item.id} value={item.id}>Circuito {item.id}</SelectItem>)}</SelectContent></Select>}</>}
    </div></details>}
  </section>;
}

function DesignationEmptyState({ profileRequired, sourceUnavailable, sourceVerifiedEmpty, onCompleteProfile }: { profileRequired: boolean; sourceUnavailable: boolean; sourceVerifiedEmpty: boolean; onCompleteProfile: () => void }) {
  return <div className="grid gap-3" aria-live="polite">
    {profileRequired && <Card className="rounded-3xl border border-[var(--border)] bg-[var(--surface-primary)] p-6 text-center">
      <h2 className="font-bold text-[var(--text-primary)]">Completá tu Perfil docente para ver las designaciones más compatibles con vos.</h2>
      <Button onClick={onCompleteProfile} className="mt-4 min-h-10 rounded-xl">Completar perfil docente</Button>
    </Card>}
    {sourceUnavailable && <div role="status" className="grid min-h-40 place-items-center rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface-primary)] p-6 text-center">
      <div><h2 className="font-bold text-[var(--text-primary)]">No pudimos actualizar las designaciones en este momento.</h2><p className="mt-1 text-sm text-[var(--text-secondary)]">Intentá nuevamente más tarde.</p></div>
    </div>}
    {sourceVerifiedEmpty && <div role="status" className="grid min-h-40 place-items-center rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface-primary)] p-6 text-center">
      <p className="font-semibold text-[var(--text-secondary)]">SIME verificó la fuente y por ahora no hay designaciones disponibles.</p>
    </div>}
  </div>;
}

function PublicationList({ items, sync, loading, savedMap, reminderMap, matchResult, onOpen, onSave, onRemind, emptyContext, onClearFilters }: { items: Publication[]; sync: SyncStatus[]; loading: boolean; savedMap: Map<string, Saved>; reminderMap: Map<string, TrainingReminder>; matchResult: (item: Publication) => MatchResult; onOpen: (item: Publication) => void; onSave: (item: Publication, enabled: boolean) => void; onRemind: (item: Publication) => void; emptyContext: string; onClearFilters: () => void }) {
  if (loading) return <LoadingCards />; if (!items.length) { const fdciEmpty = emptyContext === "FDCI"; return <div className="grid min-h-52 place-items-center rounded-3xl border border-dashed border-[var(--border)] bg-[var(--surface-primary)] p-6 text-center"><div><h2 className="font-bold text-[var(--text-primary)]">{fdciEmpty ? "No hay próximas aperturas FDCI verificadas" : emptyContext === "las plataformas seleccionadas" ? "No encontramos resultados" : `No encontramos resultados de ${emptyContext}`}</h2><p className="mt-1 text-sm text-[var(--text-secondary)]">{fdciEmpty ? "FDCI se actualiza manualmente. Sólo mostramos cursos con una fecha futura de apertura de inscripción confirmada por la fuente; los cursos finalizados y las inscripciones vencidas permanecen fuera del listado público." : "Puede que los filtros actuales estén limitando la búsqueda. La información menos compatible sigue disponible en Ver todas."}</p><Button variant="outline" onClick={onClearFilters} className="mt-4 min-h-10 rounded-xl">{fdciEmpty ? "Ver otras plataformas" : "Quitar filtros"}</Button></div></div>; }
  return <div className="dt-publication-list grid gap-4 xl:grid-cols-2">{items.map((item) => {
    const saved = savedMap.has(item.id), compatibility = matchResult(item), training = item.kind === "capacitacion", metadata = training ? parseTrainingMetadata(item.metadata) : null, reminded = metadata ? reminderMap.has(trainingReminderKey(metadata)) : false;
    const lifecycle = publicationLifecycleForUI(item), trainingState = training ? enrollmentForUI(item) : null, sourceCurrent = sourceHealth(healthForPublication(item, sync)) === "current";
    const currentClaim = training ? trainingState === "ABIERTA" || trainingState === "ABRE_HOY" || trainingState === "PROXIMAMENTE" : lifecycle === "ACTIVE" || lifecycle === "UPCOMING";
    const unverified = !sourceCurrent && currentClaim;
    const statusText = unverified ? "Vigencia por verificar" : training ? enrollmentLabel(item) : item.kind === "vacante" ? lifecycleLabel(lifecycle) : item.status, simeCode = item.kind === "vacante" ? simeCodeForPublication(item) : "", positionsLabel = item.kind === "vacante" ? officialPositionsLabel(item) : "";
    const urgentOpening = training && !unverified && isUrgentOpening(metadata);
    const closingSoon = training && !unverified && isClosingSoon(metadata);
    const statusTone = unverified ? "neutral" : training
      ? trainingState === "ABIERTA" ? "success" : trainingState === "ABRE_HOY" || trainingState === "PROXIMAMENTE" ? "warning" : "neutral"
      : lifecycle === "ACTIVE" ? "success" : lifecycle === "UPCOMING" ? "info" : "warning";
    return <Card as="article" key={item.id} className={`dt-publication-card flex flex-col rounded-3xl p-4 shadow-[0_8px_30px_rgba(20,64,52,.04)] ${item.kind === "vacante" ? "min-h-[190px]" : "min-h-[230px]"}`}>
      <div className="mb-3 flex items-start justify-between gap-3"><div className="flex flex-wrap gap-2"><StatusBadge>{publicationLabel(item)}</StatusBadge>{training && <StatusBadge tone="info">{item.source}</StatusBadge>}<StatusBadge tone={statusTone}>{!unverified && urgentOpening ? "🔥 " : !unverified && trainingState === "ABIERTA" ? "🟢 " : ""}{statusText}{!unverified && closingSoon && trainingState === "ABIERTA" ? " ⏰" : ""}</StatusBadge><MatchBadge result={compatibility} /></div>{!training && <button onClick={() => onSave(item, !saved)} aria-label={saved ? "Quitar de guardados" : "Guardar publicación"} className={`grid size-10 shrink-0 place-items-center rounded-xl ${saved ? "bg-[#fff3dd] text-[#a46c20]" : "bg-[#f1f5f2] text-[#6d837a]"}`}><Star className={`size-5 ${saved ? "fill-current" : ""}`} /></button>}</div>
      {metadata?.registrationOpensAt && (trainingState === "PROXIMAMENTE" || trainingState === "ABRE_HOY") && <div className="mb-4 rounded-2xl bg-[#fff4d6] p-4 text-[#6f4c00]"><strong className="block text-lg">{unverified || metadata.dateStatus === "tentative" ? "Fecha prevista · confirmar en fuente" : openingCountdown(metadata.registrationOpensAt, new Date(), metadata.registrationHasTime)}</strong><span className="text-sm">Abre: {dateLabel(metadata.registrationOpensAt, Boolean(metadata.registrationHasTime))}{metadata.registrationHasTime ? " hs" : ""}</span></div>}
      <button onClick={() => onOpen(item)} className="text-left"><h2 className="line-clamp-2 text-lg font-bold leading-snug hover:underline">{item.title}</h2><p className="mt-2 line-clamp-2 text-sm leading-relaxed text-[#657b73]">{summaryText(item.summary) || `Información publicada por ${item.source}.`}</p></button>
      {simeCode && <p className="mt-2 text-xs font-bold text-[#315d7a]">ID de trámite: {simeCode}{positionsLabel ? ` · ${positionsLabel}` : ""}</p>}
      <OfficialPublicationSummary item={item} />
      {training ? <div className="mt-4 grid grid-cols-2 gap-2 text-sm text-[#61766f]">{item.character && <span><strong>Modalidad:</strong> {item.character}</span>}{item.starts_at && <span><strong>Inicio:</strong> {dateLabel(item.starts_at)}</span>}{metadata?.registrationClosesAt && <span><strong>Inscripción hasta:</strong> {dateLabel(metadata.registrationClosesAt, true)}</span>}{item.location && <span><strong>Lugar:</strong> {item.location}</span>}<span className="col-span-2"><strong>Requisitos:</strong> {metadata?.recipients || "Consultar en la fuente oficial"}</span></div> : <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-[#61766f]">{item.character && <span>{item.character}</span>}{item.junta && <span>{item.junta}</span>}{item.shift && <span>Turno {item.shift}</span>}{item.kind === "vacante" ? <span className="ml-auto flex items-center gap-1 font-semibold text-[#9a641f]"><Clock3 className="size-4" />{item.starts_at ? `Abre ${dateLabel(item.starts_at, true)} · ` : ""}{item.ends_at ? `${unverified ? "Cierre informado" : "Cierra"}: ${dateLabel(item.ends_at, true)}` : "Cierre no informado por SIME"}</span> : item.ends_at && <span className="ml-auto flex items-center gap-1 font-semibold text-[#9a641f]"><Clock3 className="size-4" />{unverified ? "Cierre informado: " : "Cierre: "}{dateLabel(item.ends_at, true)}</span>}</div>}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-[#e7eee9] pt-3">
        {training && !isFdciCatalogOnly(item) && sourceCurrent && canScheduleTrainingReminder(metadata, item.status, item.normalized_status) && <button onClick={() => onRemind(item)} className="flex min-h-10 items-center gap-2 rounded-xl bg-[#fff4d6] px-3 text-sm font-bold text-[#7b5500]"><Bell className="size-4" />{reminded ? "Aviso activo" : "Recordarme"}</button>}
        {training && !isFdciCatalogOnly(item) && <button onClick={() => onSave(item, !saved)} className={`flex min-h-10 items-center gap-2 rounded-xl px-3 text-sm font-bold ${saved ? "bg-[#fff3dd] text-[#8b5b00]" : "bg-[#edf6fc] text-[#0878be]"}`}><Star className={`size-4 ${saved ? "fill-current" : ""}`} />{saved ? "Guardada" : "Guardar"}</button>}
        {item.kind === "vacante" && (() => {
          const actionLabel = simeActionLabel(item, unverified);
          const actionUrl = simeVacancyActionUrl(actionLabel, item.official_url);
          return <a href={actionUrl} target="_blank" rel="noreferrer" onClick={() => { if (actionUrl === SIME_VACANCY_INSCRIPTION_URL && hasOfficialTopic(item, "INSCRIPCION_SIME")) localStorage.setItem("docentetuc-pending-designation", item.id); }} className="flex min-h-10 items-center gap-2 rounded-xl bg-[#17362d] px-3 text-sm font-black text-white">{actionLabel} <ExternalLink className="size-4" /></a>;
        })()}
        {training && <a href={item.official_url} target="_blank" rel="noreferrer" className="flex min-h-10 items-center gap-2 rounded-xl px-3 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent-soft)]">Fuente oficial <ExternalLink className="size-4" /></a>}
        <button onClick={() => onOpen(item)} className="flex min-h-10 items-center gap-2 rounded-xl px-3 text-sm font-bold text-[#1f5f4e] hover:bg-[#edf4ef]">Ver <ChevronRight className="size-4" /></button>
        {training && !isFdciCatalogOnly(item) && trainingState === "ABIERTA" && metadata?.commissionId && <a href={item.official_url} target="_blank" rel="noreferrer" className="flex min-h-10 items-center gap-2 rounded-xl bg-[#0878be] px-4 text-sm font-black text-white">{unverified ? "Verificar en fuente" : "INSCRIBIRME"} <ExternalLink className="size-4" /></a>}
      </div>
    </Card>;
  })}</div>;
}

function MatchBadge({ result }: { result: MatchResult }) { return <CompatibilityBadge result={result} />; }

function CompactItem({ item, saved, onOpen }: { item: Publication; saved: boolean; onOpen: () => void }) { return <button onClick={onOpen} className="flex w-full items-center gap-4 py-4 text-left"><span className={`grid size-11 shrink-0 place-items-center rounded-2xl ${item.kind === "vacante" ? "bg-[#e2f4ff] text-[#0878be]" : item.kind === "capacitacion" ? "bg-[#dff7ff] text-[#0878be]" : "bg-[#e8efff] text-[#1b4e96]"}`}>{item.kind === "vacante" ? <BriefcaseBusiness className="size-5" /> : item.kind === "capacitacion" ? <GraduationCap className="size-5" /> : <BookOpen className="size-5" />}</span><span className="min-w-0 flex-1"><span className="line-clamp-1 font-bold text-[#062b55]">{item.title}</span><span className="mt-1 block text-sm text-[#52708c]">{item.ends_at ? `Cierre: ${dateLabel(item.ends_at, true)}` : item.category} · {item.source}</span></span>{saved && <Star className="size-4 fill-[#f4b942] text-[#c88608]" />}<ChevronRight className="size-5 text-[#8aa9bf]" /></button>; }

function Alerts({ data, onOpen, onOpenManual, onRead }: { data: AppData | null; onOpen: (item: Publication) => void; onOpenManual: (event: ManualEvent) => void; onRead: (id: number) => void }) {
  const [tab, setTab] = useState<"para-mi" | "siguiendo" | "generales" | "todas">("para-mi");
  const publicationMap = new Map((data?.publications || []).map((item) => [item.id, item]));
  const manualMap = new Map((data?.manualEvents || []).map(event => [event.id, event]));
  const followed = new Set([...(data?.saved || []).map((item) => item.publication_id), ...(data?.reminders || []).map((item) => item.publication_id), ...(data?.designations || []).map((item) => item.publication_id)]);
  const profile = data?.profile;
  const matchProfile = profile ? { levels: profile.levels, areas: profile.areas, subjects: profile.subjects, boards: profile.boards, roles: profile.roles, department: profile.department, locality: profile.locality, shifts: profile.shifts, characters: profile.characters, circuits: profile.circuits, personalMatchThreshold: profile.personal_match_threshold, wantsInterim: Boolean(profile.wants_interim), wantsSubstitute: Boolean(profile.wants_substitute), trainingInterests: profile.training_interests } : null;
  const resultByPublication = new Map<string, MatchResult>();
  const matchResult = (item: Publication) => {
    const existing = resultByPublication.get(item.id);
    if (existing) return existing;
    const training = item.kind === "capacitacion" ? parseTrainingMetadata(item.metadata) : null;
    const result = profileMatch({ kind: item.kind, title: item.title, summary: item.summary, level: item.level, area: item.area, role: item.kind === "vacante" ? designationRoleFromTitle(item.title) : undefined, junta: item.junta, location: item.location, shift: item.shift, character: item.character, circuit: item.circuit, sourceCircuitRaw: item.source_circuit_raw, recipients: training?.recipients }, matchProfile || {});
    resultByPublication.set(item.id, result);
    return result;
  };
  const personalized = (item: Publication) => Boolean(matchProfile && !isGeneralNotice(item) && isEligibleMatchResult(matchResult(item), profile?.personal_match_threshold || 85));
  const latestByPublication = new Map<string, Notice>();
  for (const notice of data?.notifications || []) if (!latestByPublication.has(notice.publication_id)) latestByPublication.set(notice.publication_id, notice);
  const all = [...latestByPublication.values()].filter((notice) => notice.manual_event_id ? manualMap.has(notice.manual_event_id) : publicationMap.has(notice.publication_id));
  const visible = all.filter((notice) => {
    if (notice.manual_event_id) return tab !== "generales";
    const item = publicationMap.get(notice.publication_id)!;
    if (tab === "para-mi") return personalized(item);
    if (tab === "siguiendo") return followed.has(item.id);
    if (tab === "generales") return isGeneralNotice(item);
    return true;
  });
  return <><PageHeader view="alertas" count={visible.length} syncing={false} />
    <div className="mb-3 flex gap-2 overflow-x-auto">{([["para-mi", "Para mí"], ["siguiendo", "Siguiendo"], ["generales", "Generales"], ["todas", "Todas"]] as const).map(([id, label]) => <button key={id} onClick={() => setTab(id)} aria-pressed={tab === id} className={`min-h-10 shrink-0 rounded-full px-4 text-sm font-bold ${tab === id ? "bg-[#0878be] text-white" : "bg-[var(--surface-secondary)] text-[var(--text-secondary)]"}`}>{label}</button>)}</div>
    {!profile?.levels.length && tab === "para-mi" && <div className="mb-3 rounded-2xl border border-[var(--info-border)] bg-[var(--info-bg)] p-4 text-sm text-[var(--info-text)]">Completá tu perfil para recibir recomendaciones más precisas. <button className="ml-1 font-black underline" onClick={() => window.dispatchEvent(new CustomEvent("docentetuc:open-profile"))}>Completar perfil</button></div>}
    {visible.length ? <div className="rounded-3xl border border-[var(--border)] bg-[var(--surface-primary)] px-4"><div className="divide-y divide-[var(--border)]">{visible.map((notice) => {
      if (notice.manual_event_id) return <button key={notice.id} onClick={() => { if (!Boolean(notice.read)) void onRead(notice.id); onOpenManual(manualMap.get(notice.manual_event_id!)!); }} className="flex w-full items-center gap-3 py-4 text-left">
        <span className={`size-2 shrink-0 rounded-full ${Boolean(notice.read) ? "bg-[#c7d2cd]" : "bg-[#ee6a4b]"}`} /><span className="min-w-0 flex-1"><span className="block line-clamp-2 font-bold text-[var(--text-primary)]">{notice.title}</span><span className="mt-1 block text-sm text-[var(--text-secondary)]">Recordatorio de Agenda · Evento personal{notice.occurrence_at ? ` · ${dateLabel(notice.occurrence_at, true)}` : ""}</span></span><ChevronRight className="size-5 shrink-0 text-[var(--text-muted)]" />
      </button>;
      const item = publicationMap.get(notice.publication_id)!; const match = personalized(item) ? matchResult(item) : null; return <button key={notice.id} onClick={() => { if (!Boolean(notice.read)) void onRead(notice.id); onOpen(item); }} className="flex w-full items-center gap-3 py-4 text-left"><span className={`size-2 shrink-0 rounded-full ${Boolean(notice.read) ? "bg-[#c7d2cd]" : "bg-[#ee6a4b]"}`} /><span className="min-w-0 flex-1"><span className="block line-clamp-2 font-bold text-[var(--text-primary)]">{item.title}</span><span className="mt-1 block text-sm text-[var(--text-secondary)]">{publicationLabel(item)} · {item.source} · {dateLabel(`${notice.created_at}Z`, true)}</span>{match && <span className="mt-1 block text-xs font-bold text-[var(--accent-text)]">⭐ {match.score}% compatible · confianza {match.confidence}%</span>}</span><ChevronRight className="size-5 shrink-0 text-[var(--text-muted)]" /></button>; })}</div></div> : <Empty title={tab === "para-mi" ? "Todavía no hay alertas compatibles" : "No hay alertas en esta vista"} text={tab === "para-mi" ? "Las oportunidades por debajo del umbral siguen disponibles para consultarlas, pero no se presentan como recomendaciones." : tab === "siguiendo" ? "Guardá, recordá o seguí publicaciones para ver aquí sus novedades." : "Los comunicados generales aparecen aquí cuando hay novedades transversales."} />}
  </>;
}

function MultiValueField({ label, values, placeholder, suggestions = [], onChange }: { label: string; values: string[]; placeholder: string; suggestions?: string[]; onChange: (values: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => { const next = draft.trim(); if (!next || values.some((item) => normalize(item) === normalize(next))) return; onChange([...values, next]); setDraft(""); };
  const available = suggestions.filter((item) => !values.some((value) => normalize(value) === normalize(item)) && (!draft || normalize(item).includes(normalize(draft)))).slice(0, 6);
  return <div className="space-y-2"><Label>{label}</Label><div className="rounded-2xl border border-[var(--border)] bg-[var(--input-background)] p-3"><div className="mb-2 flex flex-wrap gap-2">{values.map((item) => <button type="button" key={item} onClick={() => onChange(values.filter((value) => value !== item))} className="min-h-10 rounded-full bg-[var(--accent-soft)] px-3 text-sm font-bold text-[var(--accent-text)]" aria-label={`Quitar ${item}`}>✓ {item} ×</button>)}</div><div className="flex min-w-0 gap-2"><Input value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === ",") { event.preventDefault(); add(); } }} placeholder={placeholder} className="h-11 min-w-0 flex-1 rounded-xl bg-white" /><Button type="button" variant="outline" onClick={add} className="h-11 shrink-0 rounded-xl">Agregar</Button></div>{available.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{available.map((item) => <button type="button" key={item} onClick={() => onChange([...values, item])} className="rounded-full border border-[var(--border)] bg-white px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)]">+ {item}</button>)}</div>}</div></div>;
}

function ProfileForm({ profile, roleOptions, onSaved }: { profile?: Profile; roleOptions: string[]; onSaved: () => void }) {
  const [form, setForm] = useState<Profile | null>(() => profile ? {
    ...profile,
    characters: profile.characters.length ? profile.characters : [
      ...(profile.wants_interim ? ["Interino"] : []),
      ...(profile.wants_substitute ? ["Suplente"] : []),
    ],
  } : null);
  const [busy, setBusy] = useState(false);
  if (!form) return <LoadingCards />;
  const hasLevel = (level: string) => form.levels.some((item) => normalize(item) === normalize(level));
  const toggleLevel = (level: string) => setForm((current) => {
    if (!current) return current;
    const selected = current.levels.some((item) => normalize(item) === normalize(level));
    return { ...current, levels: selected ? current.levels.filter((item) => normalize(item) !== normalize(level)) : [...current.levels, level] };
  });
  const toggleList = (key: "characters" | "circuits", value: string) => setForm((current) => current ? { ...current, [key]: current[key].includes(value) ? current[key].filter((item) => item !== value) : [...current[key], value] } : current);
  const toggleBoard = (id: string, label: string) => setForm((current) => current ? { ...current, boards: current.boards.some((value) => normalizeJunta(value) === id) ? current.boards.filter((value) => normalizeJunta(value) !== id) : [...current.boards, label] } : current);
  const save = async () => {
    setBusy(true);
    try {
      const response = await fetch("/api/app", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({
        action: "save_profile", name: form.name, levels: form.levels, areas: form.areas, subjects: form.subjects,
        boards: form.boards, roles: form.roles, department: form.department, locality: form.locality, shifts: form.shifts,
        wantsInterim: form.characters.includes("Interino"), wantsSubstitute: form.characters.includes("Suplente"),
        trainingInterests: form.training_interests, characters: form.characters, circuits: form.circuits,
        personalMatchThreshold: form.personal_match_threshold,
      }) });
      if (!response.ok) throw new Error("No se pudo actualizar el perfil");
      toast.success("Perfil actualizado"); onSaved();
    } catch (error) { toast.error(error instanceof Error ? error.message : "No se pudo actualizar el perfil"); }
    finally { setBusy(false); }
  };
  return (
    <>
      <PageHeader view="perfil" count={0} syncing={false} />
      <form onSubmit={(event) => { event.preventDefault(); void save(); }} className="dt-profile-form grid gap-4 rounded-3xl border border-[var(--border)] bg-[var(--surface-primary)] p-4 text-[var(--text-primary)] sm:p-5 md:grid-cols-2 md:gap-5 md:p-7">
        <div className="md:col-span-2">
          <p className="text-xs font-black uppercase tracking-[.15em] text-[var(--accent-text)]">Perfil privado</p>
          <h2 className="mt-1 text-xl font-black">Tu perfil docente</h2>
          <p className="mt-1 text-sm text-[var(--text-muted)]">Se usa para ordenar oportunidades y capacitaciones. No se muestra en tu perfil público.</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="name">Nombre</Label>
          <Input id="name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Tu nombre" className="h-11 rounded-xl border-[var(--border)] bg-white" />
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-bold">Niveles en los que trabajo / puedo trabajar</legend>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {EDUCATION_LEVELS.map((level) => (
              <button type="button" key={level} aria-pressed={hasLevel(level)} onClick={() => toggleLevel(level)} className="dt-profile-chip">
                {hasLevel(level) ? "✓ " : ""}{level}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-3 md:col-span-2">
          <legend className="text-sm font-bold">Áreas y materias</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <MultiValueField label="Áreas" values={form.areas} placeholder="Ej. Ciencias Sociales" onChange={(areas) => setForm({ ...form, areas })} />
            <MultiValueField label="Materias o espacios" values={form.subjects} placeholder="Ej. Psicología" onChange={(subjects) => setForm({ ...form, subjects })} />
          </div>
        </fieldset>
        <div className="md:col-span-2">
          <MultiValueField label="Cargos / roles" values={form.roles} suggestions={roleOptions} placeholder="Buscá entre cargos publicados por SIME" onChange={(roles) => setForm({ ...form, roles })} />
        </div>
        <fieldset className="space-y-2 md:col-span-2">
          <legend className="text-sm font-bold">Juntas de interés</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {OFFICIAL_JUNTAS.map((item) => {
              const selected = form.boards.some((value) => normalizeJunta(value) === item.id);
              return <button key={item.id} type="button" aria-pressed={selected} onClick={() => toggleBoard(item.id, item.label)} className="dt-profile-option dt-profile-board">
                <span className="dt-profile-option-mark" aria-hidden="true">{selected ? "✓" : ""}</span>
                <span className="dt-profile-option-label">{item.label}</span>
              </button>;
            })}
          </div>
          <p className="text-xs text-[var(--text-muted)]">La junta no se deduce de manera única solo por nivel o cargo, por eso se conserva como elección explícita.</p>
        </fieldset>
        <fieldset className="space-y-2 md:col-span-2">
          <legend className="text-sm font-bold">Circuitos</legend>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {TUCUMAN_CIRCUITS.map((item) => {
              const selected = form.circuits.includes(item.id);
              return <button key={item.id} type="button" aria-pressed={selected} onClick={() => toggleList("circuits", item.id)} className="dt-profile-option dt-profile-circuit">
                <span className="dt-profile-circuit-head">
                  <span className="dt-profile-option-mark" aria-hidden="true">{selected ? "✓" : ""}</span>
                  <strong>Circuito {item.id}</strong>
                </span>
                <span className="dt-profile-circuit-departments">{item.departments.join(" · ")}</span>
              </button>;
            })}
          </div>
          <p className="text-xs text-[var(--text-muted)]">Podés combinar circuitos. Se conservan preferencias antiguas de departamento/localidad para no alterar datos ni coincidencias ya guardadas.</p>
        </fieldset>
        <MultiValueField label="Turnos" values={form.shifts} placeholder="Ej. Mañana" onChange={(shifts) => setForm({ ...form, shifts })} />
        <fieldset className="space-y-2">
          <legend className="text-sm font-bold">Carácter de designación</legend>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {OFFICIAL_CHARACTERS.map((item) => (
              <button key={item} type="button" aria-pressed={form.characters.includes(item)} onClick={() => toggleList("characters", item)} className="dt-profile-chip">
                {form.characters.includes(item) ? "✓ " : ""}{item}
              </button>
            ))}
          </div>
          <p className="text-xs text-[var(--text-muted)]">Si no elegís ninguno, el carácter no filtra las coincidencias.</p>
        </fieldset>
        <div className="md:col-span-2">
          <MultiValueField label="Capacitaciones de interés" values={form.training_interests} placeholder="Ej. Educación digital" onChange={(training_interests) => setForm({ ...form, training_interests })} />
        </div>
        <label className="space-y-2 md:col-span-2">
          <span className="flex items-center justify-between text-sm font-bold"><span>Umbral de compatibilidad</span><span className="text-[var(--accent-text)]">{form.personal_match_threshold}%</span></span>
          <input aria-label="Umbral de compatibilidad" type="range" min="70" max="100" step="5" value={form.personal_match_threshold} onChange={(event) => setForm({ ...form, personal_match_threshold: Number(event.target.value) })} className="w-full" />
          <span className="block text-xs text-[var(--text-muted)]">Por defecto: 85%. Las fuentes con información desconocida no se descartan automáticamente.</span>
        </label>
        <div className="flex flex-col gap-3 border-t border-[var(--border)] pt-4 sm:flex-row sm:items-center sm:justify-between md:col-span-2">
          <p className="text-xs text-[var(--text-muted)]">Las coincidencias no certifican habilitación legal. Nunca solicitamos tu contraseña de SIME ni de FDCI.</p>
          <Button type="submit" disabled={busy} className="min-h-11 w-full rounded-xl bg-[#0878be] px-6 text-white sm:w-auto">{busy ? "Guardando…" : "Guardar perfil"}</Button>
        </div>
      </form>
    </>
  );
}

function PlatformAccessSection() {
  const platforms = [
    {
      id: "sime",
      name: "SIME",
      description: "Designaciones y servicios docentes.",
      action: "Ingresar a SIME",
      href: SIME_LOGIN,
      image: "/assets/platforms/tucuman-education-emblem.webp",
      imageAlt: "Emblema institucional usado por el portal SIME",
      imageWidth: 256,
      imageHeight: 256,
    },
    {
      id: "fdci",
      name: "Formación Docente Continua",
      description: "Capacitaciones y formación docente.",
      action: "Ingresar a FDCI",
      href: FDCI_LOGIN,
      image: "/assets/platforms/tucuman-education-emblem.webp",
      imageAlt: "Emblema institucional usado por el portal FDCI",
      imageWidth: 256,
      imageHeight: 256,
    },
    {
      id: "infod",
      name: "INFoD / AulaS-TIC",
      description: "Cursos y propuestas de formación nacional.",
      action: "Ingresar a INFoD",
      href: INFOD_LOGIN,
      image: "/assets/platforms/infod-logo.webp",
      imageAlt: "Logotipo oficial del Instituto Nacional de Formación Docente",
      imageWidth: 105,
      imageHeight: 35,
      note: "Ingresás con tus credenciales de INFoD.",
    },
  ];

  return <section className="mx-auto mb-5 w-full max-w-5xl" aria-labelledby="platform-access-title">
    <div className="mb-4">
      <h2 id="platform-access-title" className="text-xl font-black text-[var(--text-primary)]">Plataformas y accesos oficiales</h2>
      <p className="mt-1 text-sm text-[var(--text-secondary)]">Accedé rápidamente a los servicios que utilizás como docente.</p>
    </div>
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {platforms.map((platform) => <article key={platform.id} className="flex min-w-0 flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface-primary)] p-4 text-[var(--text-primary)] sm:p-5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-14 shrink-0 place-items-center rounded-xl border border-[var(--border)] bg-white p-1.5">
            <Image src={platform.image} alt={platform.imageAlt} width={platform.imageWidth} height={platform.imageHeight} className="h-full w-full object-contain" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-black leading-snug">{platform.name}</h3>
            <p className="mt-1 text-sm leading-snug text-[var(--text-secondary)]">{platform.description}</p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-[var(--surface-secondary)] px-3 text-xs font-semibold text-[var(--text-secondary)]"><ExternalLink className="size-3.5" />Sitio externo</span>
          <a href={platform.href} target="_blank" rel="noreferrer" aria-label={`${platform.action} (abre en una pestaña nueva)`} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#0878be] px-4 text-sm font-bold text-white hover:bg-[#06659f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0878be]">
            {platform.action} <ExternalLink className="size-4" />
          </a>
        </div>
        {platform.note && <p className="mt-2 text-xs text-[var(--text-muted)]">{platform.note}</p>}
      </article>)}
    </div>
  </section>;
}

function DataDeletionSection({ profile }: { profile: Profile | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [supportConfirmed, setSupportConfirmed] = useState(false);
  const requestDeletion = async () => {
    const userId = profile?.user_id;
    if (!userId) { toast.error("No se pudo identificar esta instalación. Escribí a soporte desde la página pública."); return; }
    try {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userId));
      const reference = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 20);
      const subject = encodeURIComponent("Solicitud de eliminación de datos — DocenteTuc");
      const body = encodeURIComponent(`Solicito eliminar mis datos de DocenteTuc.\nReferencia de mi perfil: ${reference}\n\nPor favor, indíquenme cómo verificar la titularidad. No envío contraseñas ni el identificador de mi dispositivo. Entiendo que esta solicitud no borra los datos automáticamente.`);
      window.location.href = `mailto:soporte.docentetuc@gmail.com?subject=${subject}&body=${body}`;
      setOpen(false);
    } catch { toast.error("No se pudo preparar el correo. Usá el enlace a la página pública."); }
  };
  const clearThisDevice = async () => {
    if (!supportConfirmed || !window.confirm("Esto borra la copia local y desvincula esta instalación. Continuá solo si soporte ya confirmó el borrado en D1. ¿Confirmás?")) return;
    try {
      if ("serviceWorker" in navigator) {
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = await registration?.pushManager?.getSubscription();
        if (subscription) await subscription.unsubscribe();
      }
      for (const key of ["docentetuc-device-id", "docentetuc-data-v1", "docentetuc-theme", "docentetuc-pending-designation", "docentetuc-weather-tucuman-v1"]) localStorage.removeItem(key);
      document.cookie = "sidebar_state=; Max-Age=0; Path=/; SameSite=Lax";
      router.push("/eliminar-datos");
    } catch { toast.error("No se pudo eliminar la suscripción local. Revisá los permisos del navegador e intentá otra vez."); }
  };
  return <section className="mb-5 rounded-3xl border border-[var(--border)] bg-[var(--surface-primary)] p-5 text-[var(--text-primary)] md:p-6" aria-labelledby="data-deletion-title">
    <p className="text-xs font-black uppercase tracking-[.15em] text-[var(--accent-text)]">Privacidad</p>
    <h2 id="data-deletion-title" className="mt-1 text-xl font-black">Eliminar mis datos</h2>
    <p className="mt-2 text-sm text-[var(--text-secondary)]">Si esta instalación está protegida, podés borrar sus datos desde Cuenta sin iniciar sesión con Google. Para instalaciones heredadas o credenciales perdidas, escribí a soporte: no se borran datos usando solo un identificador.</p>
    <div className="mt-4 flex flex-wrap gap-3"><Button type="button" onClick={() => setOpen(true)} className="min-h-11 rounded-xl bg-[#075f9b] text-white">Eliminar mis datos</Button><a href="/eliminar-datos" className="inline-flex min-h-11 items-center rounded-xl border border-[var(--border)] px-4 text-sm font-bold text-[var(--accent-text)]">Cómo funciona la eliminación</a></div>
    <div className="mt-5 border-t border-[var(--border)] pt-4"><label className="flex items-start gap-3 text-sm"><input type="checkbox" checked={supportConfirmed} onChange={(event) => setSupportConfirmed(event.target.checked)} className="mt-1" /><span>Soporte ya me confirmó que eliminó mis datos del servidor. Quiero borrar la copia de este dispositivo.</span></label><Button type="button" variant="outline" disabled={!supportConfirmed} onClick={() => void clearThisDevice()} className="mt-3 min-h-11 rounded-xl">Borrar datos locales</Button></div>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto"><DialogHeader><DialogTitle>Solicitar eliminación de mis datos</DialogTitle><DialogDescription>Revisá el alcance antes de abrir tu correo. No se borrará nada sólo por pulsar este botón.</DialogDescription></DialogHeader>
      <div className="space-y-3 text-sm text-[var(--text-secondary)]"><p>Tras verificar tu titularidad, soporte eliminará de D1:</p><ul className="list-disc space-y-1 pl-5"><li>perfil docente privado y perfil público (nombre visible, avatar y bio), además de preferencias, cargos, circuitos e intereses;</li><li>guardados, agenda, seguimiento de designaciones y recordatorios;</li><li>notificaciones, suscripciones y preferencias push, entregas y límites técnicos de uso.</li></ul><p>Se conservan las publicaciones y documentos públicos de fuentes educativas, los datos de otros usuarios y las cuentas externas de SIME/FDCI. Los correos de soporte se tratarán por separado y se conservarán sólo mientras sean necesarios para tramitar la solicitud.</p><p>No borres todavía el identificador local: es necesario para localizar tus datos. El correo incluirá una referencia que no sirve para ingresar a tu perfil.</p></div>
      <DialogFooter><Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancelar</Button><Button type="button" onClick={() => void requestDeletion()} className="bg-[#075f9b] text-white">Confirmo y redacto la solicitud</Button></DialogFooter>
    </DialogContent></Dialog>
  </section>;
}

type PushPreferenceState = { enabled: boolean; vacancies: boolean; designationExact: boolean; designationPartial: boolean; designationRoles: boolean; trainings: boolean; commissions: boolean; reminders: boolean; dateChanges: boolean; closingSoon: boolean; boards: boolean; quietStart: string; quietEnd: string };
const defaultPushPreferences: PushPreferenceState = { enabled: true, vacancies: true, designationExact: true, designationPartial: true, designationRoles: true, trainings: true, commissions: true, reminders: true, dateChanges: true, closingSoon: true, boards: false, quietStart: "22:00", quietEnd: "07:00" };
const decodeVapidKey = (value: string) => { const padded = value + "=".repeat((4 - value.length % 4) % 4), binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/")), bytes = new Uint8Array(binary.length); for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index); return bytes; };
const pushActivationMessage = (error: unknown) => {
  const message = error instanceof Error ? error.message : "";
  if (/registration failed|push service error/i.test(message)) return "El servicio push del navegador está desactivado o no responde. En Brave activá ‘Usar servicios de Google para mensajería push’; también podés probar Chrome o Samsung Internet.";
  if (error instanceof DOMException && error.name === "NotAllowedError") return "El navegador bloqueó las notificaciones. Permitilas en la configuración del sitio y volvé a intentarlo.";
  if (error instanceof DOMException && error.name === "AbortError") return "El navegador no pudo conectarse con su servicio de notificaciones. Verificá la conexión y los servicios de Google del teléfono.";
  return message || "No se pudieron activar las alertas";
};

function PushSettings({ profile }: { profile: Profile | null }) {
  const [available, setAvailable] = useState(true), [subscribed, setSubscribed] = useState(false), [permission, setPermission] = useState<NotificationPermission>("default"), [busy, setBusy] = useState(false), [preferences, setPreferences] = useState(defaultPushPreferences);
  const [smartTrainingAlerts, setSmartTrainingAlerts] = useState(Boolean(profile?.notify_new_trainings)), [trainingThreshold, setTrainingThreshold] = useState(profile?.training_match_threshold || 80);
  const supported = typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  useEffect(() => {
    if (!supported) return;
    void fetch("/api/push", { headers: apiHeaders() }).then(async (response) => ({ response, result: await response.json() as { supported?: boolean; subscribed?: boolean; preferences?: Record<string, unknown> } })).then(({ response, result }) => {
      if (!response.ok) return;
      setPermission(Notification.permission); setAvailable(Boolean(result.supported)); setSubscribed(Boolean(result.subscribed));
      if (result.preferences) setPreferences({
        enabled: Boolean(result.preferences.enabled), vacancies: Boolean(result.preferences.vacancies), designationExact: result.preferences.designation_exact !== false && result.preferences.designation_exact !== 0, designationPartial: result.preferences.designation_partial !== false && result.preferences.designation_partial !== 0, designationRoles: result.preferences.designation_roles !== false && result.preferences.designation_roles !== 0, trainings: Boolean(result.preferences.trainings), commissions: Boolean(result.preferences.commissions), reminders: Boolean(result.preferences.reminders),
        dateChanges: Boolean(result.preferences.date_changes), closingSoon: Boolean(result.preferences.closing_soon), boards: Boolean(result.preferences.boards), quietStart: String(result.preferences.quiet_start || "22:00"), quietEnd: String(result.preferences.quiet_end || "07:00"),
      });
    }).catch(() => setAvailable(false));
  }, [supported]);
  const request = async (body: Record<string, unknown>) => {
    const response = await fetch("/api/push", { method: "POST", headers: apiHeaders(true), body: JSON.stringify(body) }), result = await response.json() as { error?: string };
    if (!response.ok) throw new Error(result.error || "No se pudo actualizar la configuración.");
  };
  const activate = async () => {
    setBusy(true);
    try {
      const permissionResult = await Notification.requestPermission(); setPermission(permissionResult);
      if (permissionResult !== "granted") throw new Error(permissionResult === "denied" ? "Los avisos quedaron bloqueados. Habilitalos desde la configuración del navegador." : "No se concedió permiso para mostrar alertas.");
      const configResponse = await fetch("/api/push", { headers: apiHeaders() }), config = await configResponse.json() as { vapidPublicKey?: string; error?: string };
      if (!configResponse.ok || !config.vapidPublicKey) throw new Error(config.error || "El servidor push todavía no está configurado.");
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeVapidKey(config.vapidPublicKey) });
      await request({ action: "subscribe", subscription: subscription.toJSON() });
      setSubscribed(true); toast.success("Alertas activadas en este dispositivo");
    } catch (error) { toast.error(pushActivationMessage(error), { duration: 9000 }); }
    finally { setBusy(false); }
  };
  const deactivate = async () => {
    setBusy(true);
    try { const registration = await navigator.serviceWorker.ready, subscription = await registration.pushManager.getSubscription(); if (subscription) { await request({ action: "unsubscribe", endpoint: subscription.endpoint }); await subscription.unsubscribe(); } setSubscribed(false); toast.success("Alertas desactivadas en este dispositivo"); }
    catch (error) { toast.error(error instanceof Error ? error.message : "No se pudieron desactivar las alertas"); }
    finally { setBusy(false); }
  };
  const save = async () => { setBusy(true); try { await request({ action: "preferences", ...preferences }); toast.success("Preferencias de alertas guardadas"); } catch (error) { toast.error(error instanceof Error ? error.message : "No se pudieron guardar las preferencias"); } finally { setBusy(false); } };
  const test = async () => { setBusy(true); try { await request({ action: "test" }); toast.success("Prueba enviada. Cerrá DocenteTuc y revisá la notificación."); } catch (error) { toast.error(error instanceof Error ? error.message : "No se pudo enviar la prueba"); } finally { setBusy(false); } };
  const saveSmartTrainingAlerts = async () => { setBusy(true); try { const response = await fetch("/api/app", { method: "POST", headers: apiHeaders(true), body: JSON.stringify({ action: "set_training_alert_preferences", enabled: smartTrainingAlerts, threshold: trainingThreshold }) }); if (!response.ok) throw new Error(); toast.success("Alertas automáticas actualizadas"); } catch { toast.error("No se pudieron guardar las alertas automáticas"); } finally { setBusy(false); } };
  const blocked = !supported || !available || permission === "denied", active = permission === "granted" && subscribed;
  const status = active ? "Activadas" : blocked ? "Bloqueadas" : "Pendientes";
  const toggle = (key: keyof PushPreferenceState, label: string) => <label className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border)] bg-white p-3"><span className="text-sm font-semibold">{label}</span><Switch aria-label={label} checked={Boolean(preferences[key])} onCheckedChange={(checked) => setPreferences({ ...preferences, [key]: checked })} disabled={!active || busy} /></label>;
  return <section className="push-settings mt-5 rounded-3xl border p-5 md:p-7">
    <div className="flex flex-wrap items-start justify-between gap-4"><div className="max-w-2xl"><p className="text-xs font-black uppercase tracking-[.16em] text-[var(--accent-text)]">Alertas en tu celular</p><h2 className="mt-2 text-xl font-black text-[var(--text-primary)]">Recibí novedades aunque DocenteTuc esté cerrada</h2><p className="mt-2 text-sm leading-relaxed text-[var(--text-muted)]">Al activar, el navegador pedirá permiso una sola vez. Guardamos una suscripción técnica de este dispositivo, nunca contraseñas de SIME o FDCI. Podés desactivarla cuando quieras.</p></div><Badge className={active ? "badge-success" : blocked ? "badge-danger" : "badge-warning"}>{status}</Badge></div>
    <div className="mt-5 flex flex-wrap gap-3">{active ? <><Button type="button" onClick={() => void test()} disabled={busy} className="rounded-xl bg-[#0878be] text-white"><Bell className="size-4" />Enviar prueba</Button><Button type="button" variant="outline" onClick={() => void deactivate()} disabled={busy} className="rounded-xl bg-white">Desactivar en este dispositivo</Button></> : <Button type="button" onClick={() => void activate()} disabled={busy || blocked} className="rounded-xl bg-[#0878be] text-white"><Bell className="size-4" />Activar alertas</Button>}</div>
    {blocked && <p className="mt-3 rounded-xl bg-[#fff0ec] p-3 text-sm font-semibold text-[#8b3a2d]">{permission === "denied" ? "El navegador bloqueó los avisos. Abrí la configuración del sitio, permití Notificaciones y volvé a esta pantalla." : "Este navegador o la configuración del servidor no admite Web Push."}</p>}
    <div className="mt-6 grid gap-3 md:grid-cols-2">{toggle("vacancies", "Nueva designación compatible")}{toggle("designationRoles", "Nuevo cargo de interés")}{toggle("designationExact", "Coincidencia exacta")}{toggle("designationPartial", "Coincidencia parcial")}{toggle("dateChanges", "Cambio de fecha o estado")}{toggle("trainings", "Capacitaciones compatibles")}{toggle("commissions", "Nuevas comisiones")}{toggle("reminders", "Aperturas y recordatorios")}{toggle("closingSoon", "Cierres próximos")}{toggle("boards", "Padrones y comunicados")}</div>
    <div className="mt-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-secondary)] p-4"><label className="flex items-center justify-between gap-4"><span><strong className="block text-[var(--text-primary)]">Avisarme automáticamente de capacitaciones muy compatibles</strong><small className="text-[var(--text-muted)]">Sólo para inscripciones que abren dentro de 14 días.</small></span><Switch aria-label="Avisarme automáticamente de capacitaciones muy compatibles" checked={smartTrainingAlerts} onCheckedChange={setSmartTrainingAlerts} /></label><label className="mt-4 block text-sm font-semibold text-[var(--text-secondary)]">Compatibilidad mínima: {trainingThreshold}%<Input aria-label="Compatibilidad mínima" type="range" min="50" max="100" step="5" value={trainingThreshold} onChange={(event) => setTrainingThreshold(Number(event.target.value))} className="mt-2 h-8" /></label><Button type="button" variant="outline" onClick={() => void saveSmartTrainingAlerts()} disabled={busy} className="mt-3 h-10 rounded-xl bg-white">Guardar alerta automática</Button></div>
    <div className="mt-4 flex flex-wrap items-end gap-3"><label className="text-sm font-semibold text-[var(--text-secondary)]">Silenciar desde<Input type="time" value={preferences.quietStart} onChange={(event) => setPreferences({ ...preferences, quietStart: event.target.value })} disabled={!active} className="mt-1 h-10 w-36 bg-white" /></label><label className="text-sm font-semibold text-[var(--text-secondary)]">Hasta<Input type="time" value={preferences.quietEnd} onChange={(event) => setPreferences({ ...preferences, quietEnd: event.target.value })} disabled={!active} className="mt-1 h-10 w-36 bg-white" /></label><Button type="button" variant="outline" onClick={() => void save()} disabled={!active || busy} className="h-10 rounded-xl bg-white">Guardar preferencias</Button></div>
  </section>;
}

function PublicationSheet({ publication, sync, saved, tracking, match, onClose, onAskAI, onSave, onAgenda, onSchedule, onFollow, onExternal, onEditDesignation }: { publication: Publication | null; sync: SyncStatus[]; saved?: Saved; tracking?: DesignationTracking; match: MatchResult | null; onClose: () => void; onAskAI: (item: Publication) => void; onSave: (item: Publication, enabled: boolean) => void; onAgenda: (item: Publication, enabled: boolean) => void; onSchedule: (item: Publication) => void; onFollow: (item: Publication, enabled: boolean) => void; onExternal: (item: Publication) => void; onEditDesignation: (item: Publication) => void }) {
  void onSchedule;
  const training = publication?.kind === "capacitacion" ? parseTrainingMetadata(publication.metadata) : null;
  const trainingState = publication?.kind === "capacitacion" ? enrollmentForUI(publication) : null;
  const info = publication?.kind === "informacion" ? usefulMetadata(publication.metadata) : null;
  const lifecycle = publication ? publicationLifecycleForUI(publication) : "UNKNOWN";
  const unverified = Boolean(publication && publication.kind !== "informacion" && sourceHealth(healthForPublication(publication, sync)) !== "current" && (lifecycle === "ACTIVE" || lifecycle === "UPCOMING" || trainingState === "ABIERTA" || trainingState === "ABRE_HOY" || trainingState === "PROXIMAMENTE"));
  const simeLabel = publication?.kind === "vacante" ? simeActionLabel(publication, unverified) : "";
  const simeActionUrl = publication?.kind === "vacante" ? simeVacancyActionUrl(simeLabel, publication.official_url) : "";
  const documentMetadata = publication?.kind === "junta" ? (() => { try { return JSON.parse(publication.metadata) as { contentAvailable?: boolean; format?: string; itemCount?: number }; } catch { return {}; } })() : null;
  const officialWindow = publication?.kind === "vacante" ? officialMetadata(publication)?.facts : null;
  const publicationOpen = officialWindow?.publicationStart?.value || publication?.starts_at || null;
  const publicationClose = officialWindow?.publicationEnd?.value || publication?.ends_at || null;
  const positionsLabel = publication?.kind === "vacante" ? officialPositionsLabel(publication) : "";
  const facts: [string, string | number | undefined | null][] = publication ? publication.kind === "informacion" ? [
    ["Tipo", info?.recordType === "procedure" ? "Trámite" : info?.recordType === "system" ? "Sistema" : "Organismo"], ["Dirección", info?.address], ["Horario", info?.openingHours], ["Organismo", info?.parentOrganization]
  ] : publication.kind === "vacante" ? [
    ["Código de trámite SIME", simeCodeForPublication(publication) || "No informado"], ["Cargos y horas", positionsLabel || "No informado"], ["Junta", publication.junta || publication.level || "No informada por SIME"], ["Carácter", publication.character || "No informado por SIME"],
    ["Apertura de publicación", publicationOpen ? dateLabel(publicationOpen, true) : "No informada por SIME"], ["Cierre de publicación", publicationClose ? dateLabel(publicationClose, true) : "No informada por SIME"],
    ["Circuito", "No informado de forma confiable por SIME"],
    ["Turno", publication.shift || "No informado por SIME"], ["Localidad", publication.location || "No informada por SIME"], ["Estado en DocenteTuc", unverified ? "Vigencia por verificar" : lifecycleLabel(lifecycle)]
  ] : publication.kind === "capacitacion" ? [
    ["Estado de inscripción", unverified ? "Vigencia por verificar" : enrollmentLabel(publication)], ["Fuente", training?.source || publication.source], ["Propuesta / categoría", training?.category], ["Cohorte", training?.cohort], ["Duración", training?.duration], ["Fecha publicada por la fuente", publication.source_published_at || null], ["Estado de fechas", unverified ? "Fechas publicadas · vigencia por verificar" : training?.dateStatus === "tentative" ? "Tentativas según la fuente" : training?.generalWindowOpensAt && training.registrationOpensAt === training.generalWindowOpensAt && training.registrationClosesAt === training.generalWindowClosesAt ? "Inscripción común de la convocatoria" : training?.dateStatus === "general_window" ? "Ventana general, no específica del curso" : training?.dateStatus === "course_confirmed" ? "Confirmadas para este curso" : training?.dateStatus === "confirmed" ? "Confirmadas por la fuente" : "Fecha no confirmada"], ["Comisión", training?.commissionId], ["Nivel", publication.level], ["Área", publication.area], ["Modalidad", publication.character],
    ["Inicio", publication.starts_at ? dateLabel(publication.starts_at) : null], ["Finalización", training?.courseEndsAt ? dateLabel(training.courseEndsAt) : null],
    ["Apertura de inscripción", training?.registrationOpensAt ? dateLabel(training.registrationOpensAt, true) : null], ["Cierre de inscripción", training?.registrationClosesAt ? dateLabel(training.registrationClosesAt, true) : null],
    ["Lugar", publication.location], ["Dirección", training?.address], ["Cupo", training?.capacity], ["Cupo de preinscripción", training?.preCapacity], ["Cupos disponibles según la fuente", training?.availablePreCapacity],
    ["Carga horaria", training?.certifiedHours || (training?.hours != null ? `${training.hours} horas cátedra` : null)], ["Encuentros", training?.meetings], ["Institución", training?.organization],
  ] : [["Estado en DocenteTuc", unverified ? "Vigencia por verificar" : lifecycleLabel(lifecycle)], ["Estado informado por la fuente", publication.status], ["Publicada / actualizada por origen", publication.source_published_at || null], ["Circuito inferido", publication.circuit && publication.circuit !== "UNKNOWN" ? `${publication.circuit}${publication.circuit_confidence != null ? ` · confianza ${publication.circuit_confidence}%` : ""}` : "Desconocido"], ["Nivel / Junta", publication.level || publication.junta], ["Carácter / modalidad", publication.character], ["Turno", publication.shift], ["Lugar", publication.location], ["Cierre", publication.ends_at ? dateLabel(publication.ends_at, true) : null]] : [];
  const insufficient = Boolean(match && (match.confidence < 70 || (match.criteria.length > 0 && match.criteria.every((criterion) => !criterion.available))));
  const criteriaView = match?.criteria.map((criterion) => <div key={criterion.key} className="flex gap-3 text-sm">
    <span className={criterion.outcome === "MATCH" ? "text-[#277044]" : criterion.outcome === "NO_MATCH" ? "text-[#b44b3f]" : "text-[#71879a]"}>{criterion.outcome === "MATCH" ? "✓" : criterion.outcome === "NO_MATCH" ? "✕" : "—"}</span>
    <span><strong>{criterion.label}:</strong> {criterion.expected}{!criterion.available && " (la publicación no informa este dato)"}{criterion.outcome === "NO_MATCH" && " (no coincide)"}</span>
  </div>);
  return (
    <Sheet modal={false} open={Boolean(publication)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent showOverlay={false} onInteractOutside={(event) => event.preventDefault()} className="app-detail-surface w-full overflow-y-auto border-l-[#dce8e1] p-0 sm:max-w-xl">
        <SheetHeader className="border-b border-[#dce8e1] bg-white p-6 pr-12">
          <div className="mb-2 flex flex-wrap gap-2">
            <Badge className="bg-[#edf4ef] text-[#356053]">{publication ? publicationLabel(publication) : "Publicación"}</Badge>
            {publication && <Badge className={unverified ? "badge-warning" : lifecycle === "ACTIVE" ? "badge-success" : lifecycle === "UPCOMING" ? "badge-info" : "badge-warning"}>{unverified ? "Vigencia por verificar" : publication.kind === "capacitacion" ? `${isUrgentOpening(parseTrainingMetadata(publication.metadata)) ? "🔥 " : ""}${enrollmentLabel(publication)}${isClosingSoon(parseTrainingMetadata(publication.metadata)) && enrollmentForUI(publication) === "ABIERTA" ? " ⏰" : ""}` : lifecycleLabel(lifecycle)}</Badge>}
            {documentMetadata?.contentAvailable && <Badge className="badge-info">Contenido disponible</Badge>}
            {tracking && <Badge className="badge-info">{tracking.status}</Badge>}
            {match && publication?.kind !== "informacion" && <MatchBadge result={match} />}
          </div>
          <SheetTitle className="text-left text-2xl leading-tight text-[#17362d]">{publication?.title}</SheetTitle>
          <SheetDescription className="text-left">Fuente oficial: {publication?.source || ""}</SheetDescription>
        </SheetHeader>
        {publication && <div className="space-y-5 p-5 pb-24 md:p-6 md:pb-24">
          {publication?.kind === "vacante" ? <div className="grid gap-2 sm:grid-cols-2">
            <a href={simeActionUrl} target="_blank" rel="noreferrer" onClick={() => { if (simeActionUrl === SIME_VACANCY_INSCRIPTION_URL && hasOfficialTopic(publication, "INSCRIPCION_SIME")) localStorage.setItem("docentetuc-pending-designation", publication.id); }} className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#17362d] px-4 text-center font-bold text-white"><ExternalLink className="size-4" />{simeLabel}</a>
            {isSimeRegistrationAction(simeLabel) && <a href={publication.official_url} target="_blank" rel="noreferrer" className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#17362d] bg-white px-4 text-center font-bold text-[#17362d]">Ver detalle oficial <ExternalLink className="size-4" /></a>}
          </div> : publication && isSimeVacancyAction(publication) && <Button type="button" onClick={() => onExternal(publication)} className="h-11 w-full rounded-xl bg-[#17362d] text-white"><ExternalLink className="size-4" />{simeActionLabel(publication, unverified)}</Button>}
          {publication && isSimeVacancyAction(publication) && <p className="text-xs text-[#5f756d]">La inscripción se realiza exclusivamente en el sistema oficial SIME. Ingresá a SIME con tu CUIL y clave y seleccioná Vacantes y Designaciones para completar la inscripción.</p>}
          {!isFdciCatalogOnly(publication) && <Button onClick={() => onAskAI(publication)} className="h-11 w-full rounded-xl bg-[#0878be] text-white"><Sparkles className="size-4" />Preguntar a IA sobre esta información</Button>}
          <div className="grid grid-cols-2 gap-3">{facts.filter(([, value]) => value !== undefined && value !== null && value !== "").map(([label, value]) => <div key={label} className="rounded-2xl border border-[#dce8e1] bg-white p-4"><p className="text-xs font-bold uppercase tracking-wide text-[#80938c]">{label}</p><p className="mt-1 font-semibold">{value}</p></div>)}</div>
          <OfficialPublicationDetails item={publication} />
          <div className="rounded-2xl border border-[#dce8e1] bg-white p-5">
            <h3 className="font-bold">{publication.kind === "junta" ? "Contenido disponible en DocenteTuc" : publication.kind === "vacante" ? "Datos publicados por SIME" : "Descripción"}</h3>
            <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-[#5f756d]">{summaryText(publication.summary) || "No fue informada por la fuente oficial."}</p>
          </div>
          {info && <>
            <InfoList title="Servicios y trámites" values={info.services} />
            <InfoList title="Documentación / requisitos publicados" values={info.requirements || info.documents} />
            <InfoList title="Teléfonos" values={info.phones} />
            <InfoList title="Correos" values={info.emails} />
            {(info.notes || info.discrepancy) && <div className="rounded-2xl border border-[#ead6b8] bg-[#fff8e9] p-4 text-sm leading-relaxed text-[#72501d]">{info.notes && <p>{info.notes}</p>}{info.discrepancy && <p className={info.notes ? "mt-2" : ""}><strong>Discrepancia registrada:</strong> {info.discrepancy}</p>}</div>}
            <div className="grid grid-cols-2 gap-2">
              {info.phones?.[0] && <a href={`tel:${info.phones[0].replace(/[^+\\d]/g, "")}`} className="flex h-11 items-center justify-center gap-2 rounded-xl border bg-white font-bold"><Phone className="size-4" />Llamar</a>}
              {info.emails?.[0] && <a href={`mailto:${info.emails[0]}`} className="flex h-11 items-center justify-center gap-2 rounded-xl border bg-white font-bold"><Mail className="size-4" />Correo</a>}
              {info.address && <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(info.address)}`} target="_blank" rel="noreferrer" className="flex h-11 items-center justify-center gap-2 rounded-xl border bg-white font-bold"><MapPin className="size-4" />Cómo llegar</a>}
            </div>
          </>}
          {training?.recipients && <div className="rounded-2xl border border-[#dce8e1] bg-white p-5"><h3 className="font-bold">Destinatarios</h3><p className="mt-2 text-sm leading-relaxed text-[#5f756d]">{training.recipients}</p></div>}
          {training?.content && <div className="rounded-2xl border border-[#dce8e1] bg-white p-5"><h3 className="font-bold">Contenidos</h3><p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-[#5f756d]">{training.content}</p></div>}
          {training?.schedule && <div className="rounded-2xl border border-[#dce8e1] bg-white p-5"><h3 className="font-bold">Cronograma</h3><p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-[#5f756d]">{training.schedule}</p></div>}
          {match && publication.kind !== "informacion" && match.status !== "unconfigured" && <div className="rounded-2xl border border-[#c8e1f1] bg-white p-5">
            {insufficient
              ? <><h3 className="font-black">Compatibilidad con tu perfil</h3><p className="mt-2 text-sm text-[#52708c]">Compatibilidad: no determinada. Confianza: baja ({match.confidence}%). Se conocen {match.criteria.filter((criterion) => criterion.available).length} de {match.total} criterios seleccionados, por lo que no mostramos un porcentaje de compatibilidad.</p></>
              : <><div className="flex items-center justify-between gap-3"><div><h3 className="font-black">¿Por qué coincide?</h3><p className="mt-1 text-sm text-[#52708c]">Compatibilidad: {match.score}% · confianza: {match.confidence}% · {match.matched} de {match.total} criterios coinciden.</p></div></div></>}
            <div className="mt-4 space-y-2">{criteriaView}</div>
          </div>}
          {isFdciCatalogOnly(publication) ? <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-950">FICTICIA — Guardados, Agenda y recordatorios no disponibles en esta prueba.</p> : <div className="grid gap-2 sm:grid-cols-2">
            <Button variant={saved ? "default" : "outline"} onClick={() => onSave(publication, !saved)} className="h-11 rounded-xl"><Star className={`size-4 ${saved ? "fill-current" : ""}`} />{saved ? (publication.kind === "informacion" ? "Contacto guardado" : "Guardada") : (publication.kind === "informacion" ? "Guardar contacto" : "Guardar")}</Button>
            {publication.kind !== "informacion" && <Button variant={Boolean(saved?.in_agenda) ? "default" : "outline"} onClick={() => onAgenda(publication, !Boolean(saved?.in_agenda))} className="h-11 rounded-xl"><CalendarDays className="size-4" />{Boolean(saved?.in_agenda) ? "Quitar de mi agenda" : "Agregar a mi agenda"}</Button>}
            {(publication.kind === "junta" || publication.kind === "vacante") && <Button variant={Boolean(saved?.followed) ? "default" : "outline"} onClick={() => onFollow(publication, !Boolean(saved?.followed))} className="h-11 rounded-xl"><Bell className="size-4" />{Boolean(saved?.followed) ? "Dejar de seguir" : "Seguir"}</Button>}
            {publication.kind === "vacante" && tracking && <Button variant="outline" onClick={() => onEditDesignation(publication)} className="h-11 rounded-xl">Editar seguimiento</Button>}
          </div>}
          {padronAccess(publication).unavailable ? <PadronSourceLink item={publication} /> : publication.kind === "vacante" ? null
            : info?.wordUrl
              ? <div className="flex flex-wrap gap-2">
                  <a href={publication.official_url} target="_blank" rel="noreferrer" download className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-[#17362d] px-5 text-center font-bold text-white">Descargar PDF <Download className="size-4" /></a>
                  <a href={info.wordUrl} target="_blank" rel="noreferrer" download className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl border border-[#17362d] bg-white px-5 text-center font-bold text-[#17362d]">Descargar Word <Download className="size-4" /></a>
                </div>
              : <a href={publication.official_url} target="_blank" rel="noreferrer" className="flex min-h-12 items-center justify-center gap-2 rounded-xl bg-[#17362d] px-5 text-center font-bold text-white">{publication.kind === "capacitacion" ? !unverified && trainingState === "ABIERTA" && training?.commissionId ? "CONTINUAR INSCRIPCIÓN EN SITIO OFICIAL" : "Ver detalle en sitio oficial" : publication.kind === "informacion" && info?.access === "private" ? "Abrir sistema oficial" : "Abrir fuente oficial"} <ExternalLink className="size-4" /></a>}
          {training?.registrationUrl && training.registrationUrl !== publication.official_url && <a href={training.registrationUrl} target="_blank" rel="noreferrer" className="flex min-h-12 items-center justify-center gap-2 rounded-xl border border-[#0878be] bg-white px-5 text-center font-bold text-[#0878be]">{!unverified && trainingState === "ABIERTA" ? "Ingresar a inscripción oficial" : "Consultar inscripción en sitio oficial"} <ExternalLink className="size-4" /></a>}
          <p className="rounded-xl bg-[#fff3dd] p-4 text-sm leading-relaxed text-[#7d541b]">{publication.kind === "vacante" ? "DocenteTuc organiza información pública. Abrir el sitio oficial no marca una inscripción; el estado sólo cambia cuando vos lo confirmás." : publication.kind === "junta" ? "DocenteTuc muestra el contenido público recuperable. Para archivos PDF o carpetas sin texto exportable, la fuente oficial conserva el documento completo." : publication.kind === "informacion" ? `Información oficial verificada el ${info?.lastVerified || "día no informado"}. DocenteTuc nunca solicita credenciales de sistemas gubernamentales.` : "La inscripción y cualquier gestión se completan siempre en el sitio oficial."}</p>
        </div>}
      </SheetContent>
    </Sheet>
  );
}

function InfoList({ title, values }: { title: string; values?: string[] }) { return <div className="rounded-2xl border border-[#dce8e1] bg-white p-5"><h3 className="font-bold">{title}</h3>{values?.length ? <ul className="mt-2 space-y-2 text-sm leading-relaxed text-[#5f756d]">{values.map((value) => <li key={value} className="flex gap-2"><span className="text-[#0878be]">✓</span><span>{value}</span></li>)}</ul> : <p className="mt-2 text-sm text-[#5f756d]">No publicado en la fuente consultada.</p>}</div>; }

function Empty({ title, text }: { title: string; text: string }) { return <EmptyState title={title} text={text} className="min-h-64 rounded-2xl" />; }
function LoadingCards() { return <div className="grid gap-4 md:grid-cols-2">{[1, 2, 3, 4].map((item) => <div key={item} className="h-52 animate-pulse rounded-3xl border border-[#dce8e1] bg-white p-5"><div className="h-5 w-24 rounded bg-[#e8efeb]" /><div className="mt-8 h-6 w-4/5 rounded bg-[#e8efeb]" /><div className="mt-3 h-4 w-full rounded bg-[#eef3f0]" /></div>)}</div>; }

declare global { interface Document { readonly modelContext?: { registerTool(tool: { name: string; title?: string; description: string; inputSchema: object; annotations?: { readOnlyHint?: boolean; untrustedContentHint?: boolean }; execute(input: unknown): unknown | Promise<unknown> }, options?: { signal?: AbortSignal }): void | Promise<void> } } }
