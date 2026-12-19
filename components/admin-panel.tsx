"use client";

/* eslint-disable @next/next/no-html-link-for-pages -- Use native navigation across the Admin/DocenteApp boundary, as in Comunidad. */

import { useEffect, useRef, useState, type ComponentType } from "react";
import Image from "next/image";
import {
  AlertTriangle, Bell, Briefcase, GraduationCap, LayoutDashboard, Megaphone, Menu, MessageSquare, Monitor, Moon, Newspaper,
  RefreshCw, Server, ShieldCheck, Smartphone, Sparkles, Sun, TrendingUp, Users, Wallet, Workflow, X,
} from "lucide-react";
import { CommunityAdminPanel } from "@/components/community-admin-panel";
import { NewsAdminPanel } from "@/components/news-admin-panel";
import { AdminNoticesSection } from "@/components/admin/admin-notices-section";
import { IncidentsSection } from "@/components/admin/admin-incidents-section";
import { AutomationsSection } from "@/components/admin/admin-automations-section";
import {
  AISection, AndroidSection, GrowthSection, InfrastructureSection, MonetizationSection, NotificationsSection, OpportunitiesSection,
  OverviewSection, SecuritySection, SourcesSection, TrainingsSection, UsersSection,
} from "@/components/admin/admin-sections";
import { HorizontalBrandLogo } from "@/components/docentetuc-logo";
import { useAdminTheme } from "@/components/admin/admin-ui";
import type { ThemePreference } from "@/lib/theme";

type Section = "overview" | "growth" | "incidents" | "users" | "opportunities" | "trainings" | "news" | "notices" | "community"
  | "automations" | "sources" | "notifications" | "ai" | "android" | "infrastructure" | "monetization" | "security";

type NavItem = { key: Section; label: string; short: string; Icon: ComponentType<{ className?: string; "aria-hidden"?: "true" }> };
const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  { label: "General", items: [
    { key: "overview", label: "Resumen general", short: "Resumen", Icon: LayoutDashboard },
    { key: "growth", label: "Estadísticas y crecimiento", short: "Estadísticas", Icon: TrendingUp },
    { key: "incidents", label: "Centro de incidencias", short: "Incidencias", Icon: AlertTriangle },
    { key: "security", label: "Seguridad y configuración", short: "Seguridad", Icon: ShieldCheck },
  ] },
  { label: "Contenido y personas", items: [
    { key: "opportunities", label: "Oportunidades docentes", short: "Oportunidades", Icon: Briefcase },
    { key: "trainings", label: "Capacitaciones", short: "Capacitaciones", Icon: GraduationCap },
    { key: "news", label: "Noticias", short: "Noticias", Icon: Newspaper },
    { key: "notices", label: "Avisos de Inicio", short: "Avisos", Icon: Megaphone },
    { key: "community", label: "Comunidad", short: "Comunidad", Icon: MessageSquare },
    { key: "users", label: "Usuarios", short: "Usuarios", Icon: Users },
  ] },
  { label: "Operación", items: [
    { key: "automations", label: "Automatizaciones", short: "Automatizaciones", Icon: Workflow },
    { key: "sources", label: "Fuentes y automatizaciones", short: "Fuentes", Icon: RefreshCw },
    { key: "notifications", label: "Notificaciones", short: "Notificaciones", Icon: Bell },
    { key: "ai", label: "IA", short: "IA", Icon: Sparkles },
  ] },
  { label: "Plataforma", items: [
    { key: "android", label: "Android", short: "Android", Icon: Smartphone },
    { key: "infrastructure", label: "Infraestructura y consumo", short: "Infraestructura", Icon: Server },
    { key: "monetization", label: "Monetización futura", short: "Monetización", Icon: Wallet },
  ] },
];
const ALL_ITEMS = NAV_GROUPS.flatMap((group) => group.items);
const THEME_OPTIONS: { value: ThemePreference; label: string; Icon: ComponentType<{ className?: string; "aria-hidden"?: "true" }> }[] = [
  { value: "auto", label: "Tema automático", Icon: Monitor },
  { value: "light", label: "Tema claro", Icon: Sun },
  { value: "dark", label: "Tema oscuro", Icon: Moon },
];

type AdminRoute = { section: Section; detailId: string | null };
function parseRoute(hash: string): AdminRoute {
  const raw = hash.replace(/^#/, "");
  if (!raw) return { section: "overview", detailId: null };
  const slash = raw.indexOf("/");
  const key = (slash >= 0 ? raw.slice(0, slash) : raw) as Section;
  if (!ALL_ITEMS.some((item) => item.key === key)) return { section: "overview", detailId: null };
  let detailId: string | null = null;
  if (key === "incidents" && slash >= 0) {
    try { detailId = decodeURIComponent(raw.slice(slash + 1)) || null; } catch { detailId = null; }
    if (detailId && (detailId.length > 160 || !/^[\p{L}\p{N}\s:_.\/-]{1,160}$/u.test(detailId))) detailId = null;
  }
  return { section: key, detailId };
}
function routeHash(section: Section, detailId: string | null) {
  if (section === "incidents" && detailId) return `#incidents/${encodeURIComponent(detailId)}`;
  return `#${section}`;
}

export function AdminPanel() {
  const [section, setSection] = useState<Section>("overview");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const { preference, change: changeTheme } = useAdminTheme();
  const activeItem = ALL_ITEMS.find((item) => item.key === section) || ALL_ITEMS[0];
  const pendingScroll = useRef<number | null>(null);

  useEffect(() => {
    const route = parseRoute(window.location.hash);
    const previousState = (window.history.state && typeof window.history.state === "object" ? window.history.state : {}) as Record<string, unknown>;
    window.history.replaceState({ ...previousState, admin: true, section: route.section, detailId: route.detailId,
      scrollY: previousState.scrollY ?? 0, depth: Number(previousState.depth) || 0 }, "");
    queueMicrotask(() => { setSection(route.section); setDetailId(route.detailId); });
    const syncFromHistory = (event: PopStateEvent) => {
      const next = parseRoute(window.location.hash);
      const eventState = event.state && typeof event.state === "object" ? event.state as Record<string, unknown> : null;
      pendingScroll.current = typeof eventState?.scrollY === "number" ? eventState.scrollY : 0;
      setSection(next.section);
      setDetailId(next.detailId);
      setMenuOpen(false);
    };
    window.addEventListener("popstate", syncFromHistory);
    return () => window.removeEventListener("popstate", syncFromHistory);
  }, []);

  useEffect(() => {
    document.title = `${activeItem.label} · Administración · DocenteTuc`;
  }, [activeItem.label]);

  useEffect(() => {
    if (pendingScroll.current === null) return;
    const target = Math.max(0, pendingScroll.current);
    pendingScroll.current = null;
    let attempts = 0;
    const apply = () => {
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.min(target, maxScroll));
      return Math.abs(window.scrollY - target) < 4 || (maxScroll < target && attempts >= 10);
    };
    apply();
    const timer = window.setInterval(() => {
      attempts += 1;
      if (apply() || attempts >= 12) window.clearInterval(timer);
    }, 120);
    return () => window.clearInterval(timer);
  }, [section, detailId]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setMenuOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const navigate = (nextSection: Section, nextDetail: string | null = null, options: { replace?: boolean; fromSection?: string } = {}) => {
    if (typeof window === "undefined") { setSection(nextSection); setDetailId(nextDetail); return; }
    const currentState = (window.history.state && typeof window.history.state === "object" ? window.history.state : {}) as Record<string, unknown>;
    const currentDepth = Number(currentState.depth) || 0;
    if (!options.replace) {
      window.history.replaceState({ ...currentState, admin: true, section, detailId, scrollY: window.scrollY, depth: currentDepth }, "");
    }
    const depth = options.replace ? currentDepth : currentDepth + 1;
    const nextState = { admin: true, section: nextSection, detailId: nextDetail, scrollY: 0, depth,
      ...(options.fromSection ? { fromSection: options.fromSection } : {}) };
    if (options.replace) window.history.replaceState(nextState, "", `/admin${routeHash(nextSection, nextDetail)}`);
    else window.history.pushState(nextState, "", `/admin${routeHash(nextSection, nextDetail)}`);
    setSection(nextSection);
    setDetailId(nextDetail);
    setMenuOpen(false);
    window.scrollTo({ top: 0, behavior: options.replace ? "auto" : "smooth" });
  };

  const changeSection = (next: string) => {
    const target = ALL_ITEMS.find((item) => item.key === next);
    if (!target) return;
    if (target.key === section && !detailId) {
      setMenuOpen(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    navigate(target.key, null);
  };

  const openIncident = (incidentId: string) => {
    if (section === "incidents" && detailId === incidentId) return;
    navigate("incidents", incidentId, { fromSection: "incidents" });
  };

  const closeIncident = () => {
    if (typeof window === "undefined") { setDetailId(null); return; }
    const state = (window.history.state && typeof window.history.state === "object" ? window.history.state : {}) as Record<string, unknown>;
    if (section === "incidents" && detailId && state.fromSection === "incidents" && (Number(state.depth) || 0) > 0) {
      window.history.back();
      return;
    }
    navigate("incidents", null, { replace: true });
  };

  const goBack = () => {
    if (detailId) { closeIncident(); return; }
    if (section === "overview") return;
    if (typeof window !== "undefined") {
      const state = (window.history.state && typeof window.history.state === "object" ? window.history.state : {}) as Record<string, unknown>;
      if ((Number(state.depth) || 0) > 0) {
        window.history.back();
        return;
      }
    }
    navigate("overview", null, { replace: true });
  };

  return <div className="dt-admin">
    <a className="dt-admin-skip" href="#admin-contenido">Saltar al contenido principal</a>
    <div className="dt-admin-shell">
      {menuOpen && <button type="button" className="dt-admin-overlay" aria-label="Cerrar menú de navegación" onClick={() => setMenuOpen(false)} />}
      <aside id="admin-sidebar" className={`dt-admin-sidebar ${menuOpen ? "is-open" : ""}`} aria-label="Navegación administrativa">
        <div className="dt-admin-sidebar-head">
          <button type="button" className="dt-admin-logo-btn" onClick={() => changeSection("overview")} aria-label="Ir a Resumen general">
            <Image src="/brand/docentetuc-logo-dark.webp" alt="DocenteTuc" width={1200} height={274} unoptimized className="dt-admin-sidebar-logo" />
          </button>
          <p>Centro de administración</p>
          <button type="button" className="dt-admin-sidebar-close" aria-label="Cerrar menú" onClick={() => setMenuOpen(false)}><X aria-hidden="true" /></button>
        </div>
        <nav className="dt-admin-nav" aria-label="Secciones administrativas">
          {NAV_GROUPS.map((group) => <div key={group.label} className="dt-admin-nav-group">
            <p className="dt-admin-nav-label">{group.label}</p>
            {group.items.map(({ key, label, Icon }) => <button key={key} type="button" aria-current={section === key ? "page" : undefined}
              className={`dt-admin-nav-item ${section === key ? "is-active" : ""}`} onClick={() => changeSection(key)}>
              <Icon aria-hidden="true" /><span>{label}</span>
            </button>)}
          </div>)}
        </nav>
        <div className="dt-admin-sidebar-foot">
          <a href="/?section=cuentas" className="dt-admin-sidebar-link">← Volver a Cuenta</a>
          <a href="/" className="dt-admin-sidebar-link dt-admin-sidebar-link-muted">Ver sitio público</a>
          <p className="dt-admin-sidebar-footnote">DocenteTuc Admin 3.0 · entorno de administración</p>
        </div>
      </aside>

      <div className="dt-admin-main">
        <header className="dt-admin-topbar">
          <div className="dt-admin-topbar-left">
            <button type="button" className="dt-admin-menu-btn" aria-label="Abrir menú de navegación" aria-expanded={menuOpen} aria-controls="admin-sidebar" onClick={() => setMenuOpen(true)}>
              <Menu aria-hidden="true" />
            </button>
            <button type="button" className="dt-admin-btn dt-admin-back-btn" onClick={goBack} disabled={section === "overview" && !detailId} aria-label="Volver a la sección anterior">
              ← Volver
            </button>
            <span className="dt-admin-mobile-brand"><HorizontalBrandLogo className="dt-admin-mobile-logo" /></span>
            <nav aria-label="Ruta de navegación" className="dt-admin-breadcrumb">
              <button type="button" className="dt-admin-crumb-link" onClick={() => changeSection("overview")}>Administración</button>
              <span aria-hidden="true">/</span>
              {detailId ? <>
                <button type="button" className="dt-admin-crumb-link" onClick={() => changeSection("incidents")}>Incidencias</button>
                <span aria-hidden="true">/</span>
                <strong>Detalle</strong>
              </> : <strong>{activeItem.short}</strong>}
            </nav>
          </div>
          <div className="dt-admin-topbar-right">
            <div className="dt-admin-theme" role="group" aria-label="Apariencia">
              <span className="dt-admin-theme-label">Tema</span>
              {THEME_OPTIONS.map(({ value, label, Icon }) => <button key={value} type="button" aria-label={label} title={label}
                aria-pressed={preference === value} className={preference === value ? "is-active" : ""} onClick={() => changeTheme(value)}>
                <Icon aria-hidden="true" />
              </button>)}
            </div>
            <a href="/?section=cuentas" className="dt-admin-topbar-back">Volver a Cuenta</a>
          </div>
        </header>

        <div id="admin-contenido" className="dt-admin-content" tabIndex={-1}>
          <div className={`dt-admin-section-wrap${section === "news" || section === "community" ? " dt-admin-embed" : ""}`}>
            {section === "overview" && <OverviewSection onNavigate={changeSection} />}
            {section === "growth" && <GrowthSection />}
            {section === "incidents" && <IncidentsSection onNavigate={changeSection} detailId={detailId} onOpenIncident={openIncident} onCloseIncident={closeIncident} />}
            {section === "users" && <UsersSection />}
            {section === "opportunities" && <OpportunitiesSection />}
            {section === "trainings" && <TrainingsSection />}
            {section === "automations" && <AutomationsSection onNavigate={changeSection} />}
            {section === "sources" && <SourcesSection onNavigate={changeSection} />}
            {section === "notifications" && <NotificationsSection onNavigate={changeSection} />}
            {section === "ai" && <AISection />}
            {section === "android" && <AndroidSection />}
            {section === "monetization" && <MonetizationSection />}
            {section === "infrastructure" && <InfrastructureSection onNavigate={changeSection} />}
            {section === "security" && <SecuritySection />}
            {section === "notices" && <AdminNoticesSection />}
            {section === "news" && <NewsAdminPanel />}
            {section === "community" && <CommunityAdminPanel embedded />}
          </div>
          <footer className="dt-admin-foot">
            <p>DocenteTuc · Administración. Las acciones sensibles requieren confirmación y quedan auditadas. Los códigos técnicos se muestran en «Diagnóstico avanzado».</p>
          </footer>
        </div>
      </div>
    </div>
  </div>;
}
