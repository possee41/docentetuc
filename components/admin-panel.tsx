"use client";

/* eslint-disable @next/next/no-html-link-for-pages -- Use native navigation across the Admin/DocenteApp boundary, as in Comunidad. */

import { useEffect, useState, type ComponentType } from "react";
import Image from "next/image";
import {
  Bell, GraduationCap, LayoutDashboard, Megaphone, Menu, MessageSquare, Monitor, Moon, Newspaper,
  RefreshCw, Server, ShieldCheck, Smartphone, Sparkles, Sun, Users, Wallet, X, Briefcase,
} from "lucide-react";
import { CommunityAdminPanel } from "@/components/community-admin-panel";
import { NewsAdminPanel } from "@/components/news-admin-panel";
import { AdminNoticesSection } from "@/components/admin/admin-notices-section";
import {
  AISection, AndroidSection, InfrastructureSection, MonetizationSection, NotificationsSection, OpportunitiesSection,
  OverviewSection, SecuritySection, SourcesSection, TrainingsSection, UsersSection,
} from "@/components/admin/admin-sections";
import { HorizontalBrandLogo } from "@/components/docentetuc-logo";
import { useAdminTheme } from "@/components/admin/admin-ui";
import type { ThemePreference } from "@/lib/theme";

type Section = "overview" | "users" | "opportunities" | "trainings" | "news" | "notices" | "community"
  | "sources" | "notifications" | "ai" | "android" | "infrastructure" | "monetization" | "security";

type NavItem = { key: Section; label: string; short: string; Icon: ComponentType<{ className?: string; "aria-hidden"?: "true" }> };
const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  { label: "General", items: [
    { key: "overview", label: "Resumen general", short: "Resumen", Icon: LayoutDashboard },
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

export function AdminPanel() {
  const [section, setSection] = useState<Section>("overview");
  const [menuOpen, setMenuOpen] = useState(false);
  const { preference, change: changeTheme } = useAdminTheme();
  const activeItem = ALL_ITEMS.find((item) => item.key === section) || ALL_ITEMS[0];

  useEffect(() => {
    const requested = window.location.hash.replace("#", "") as Section;
    if (ALL_ITEMS.some((item) => item.key === requested)) queueMicrotask(() => setSection(requested));
  }, []);

  useEffect(() => {
    document.title = `${activeItem.label} · Administración · DocenteTuc`;
  }, [activeItem.label]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setMenuOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  const changeSection = (next: string) => {
    const target = ALL_ITEMS.find((item) => item.key === next);
    if (!target) return;
    setSection(target.key);
    setMenuOpen(false);
    window.history.replaceState(null, "", `/admin#${target.key}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return <div className="dt-admin">
    <a className="dt-admin-skip" href="#admin-contenido">Saltar al contenido principal</a>
    <div className="dt-admin-shell">
      {menuOpen && <button type="button" className="dt-admin-overlay" aria-label="Cerrar menú de navegación" onClick={() => setMenuOpen(false)} />}
      <aside id="admin-sidebar" className={`dt-admin-sidebar ${menuOpen ? "is-open" : ""}`} aria-label="Navegación administrativa">
        <div className="dt-admin-sidebar-head">
          <Image src="/brand/docentetuc-logo-dark.webp" alt="DocenteTuc" width={1200} height={274} unoptimized className="dt-admin-sidebar-logo" />
          <p>Centro de administración</p>
          <button type="button" className="dt-admin-sidebar-close" aria-label="Cerrar menú" onClick={() => setMenuOpen(false)}><X aria-hidden="true" /></button>
        </div>
        <nav className="dt-admin-nav">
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
          <p className="dt-admin-sidebar-footnote">DocenteTuc Admin 1.0 · entorno de administración</p>
        </div>
      </aside>

      <div className="dt-admin-main">
        <header className="dt-admin-topbar">
          <div className="dt-admin-topbar-left">
            <button type="button" className="dt-admin-menu-btn" aria-label="Abrir menú de navegación" aria-expanded={menuOpen} aria-controls="admin-sidebar" onClick={() => setMenuOpen(true)}>
              <Menu aria-hidden="true" />
            </button>
            <span className="dt-admin-mobile-brand"><HorizontalBrandLogo className="dt-admin-mobile-logo" /></span>
            <p className="dt-admin-breadcrumb"><span>Administración</span><span aria-hidden="true">/</span><strong>{activeItem.short}</strong></p>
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
            {section === "users" && <UsersSection />}
            {section === "opportunities" && <OpportunitiesSection />}
            {section === "trainings" && <TrainingsSection />}
            {section === "sources" && <SourcesSection onNavigate={changeSection} />}
            {section === "notifications" && <NotificationsSection />}
            {section === "ai" && <AISection />}
            {section === "android" && <AndroidSection />}
            {section === "monetization" && <MonetizationSection />}
            {section === "infrastructure" && <InfrastructureSection />}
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
