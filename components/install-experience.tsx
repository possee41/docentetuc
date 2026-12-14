"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import Image from "next/image";
import { BriefcaseBusiness, CalendarDays, Download, ExternalLink, GraduationCap, Newspaper, Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  detectInstallPlatform, GOOGLE_PLAY_APP_URL, GOOGLE_PLAY_TESTING_URL, ANDROID_TESTER_SUPPORT_EMAIL, ANDROID_TESTER_MAILTO,
  INSTALL_COMPLETED_KEY, INSTALL_DISMISS_KEY, installInstructions, isStandaloneMode, shouldHideInstallInvitation, type InstallPlatform,
} from "@/lib/pwa-install";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type InstallExperienceValue = {
  ready: boolean;
  installed: boolean;
  completed: boolean;
  platform: InstallPlatform;
  busy: boolean;
  showInvitation: boolean;
  install: () => Promise<"accepted" | "dismissed" | "instructions" | "installed">;
  dismiss: () => void;
  openInstructions: () => void;
};

const InstallExperienceContext = createContext<InstallExperienceValue | null>(null);

export function useInstallExperience() {
  const value = useContext(InstallExperienceContext);
  if (!value) throw new Error("useInstallExperience requiere InstallExperienceProvider");
  return value;
}

export function InstallExperienceProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [platform, setPlatform] = useState<InstallPlatform>("desktop");
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [busy, setBusy] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(display-mode: standalone)");
    const update = () => {
      const navigatorStandalone = Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
      const standalone = isStandaloneMode(media.matches, navigatorStandalone);
      setInstalled(standalone);
      setPlatform(detectInstallPlatform(navigator.userAgent || "", navigator.maxTouchPoints || 0));
      try {
        const isCompleted = localStorage.getItem(INSTALL_COMPLETED_KEY) === "1";
        const stored = Number(localStorage.getItem(INSTALL_DISMISS_KEY));
        setCompleted(isCompleted);
        setDismissed(shouldHideInstallInvitation({ installed: standalone, completed: isCompleted, dismissedAt: Number.isFinite(stored) && stored > 0 ? stored : null, now: Date.now() }));
      } catch { /* El almacenamiento puede estar bloqueado; la invitación sigue funcionando. */ }
      setReady(true);
    };
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
      setInstalled(false);
    };
    const onInstalled = () => {
      setInstalled(true);
      setCompleted(true);
      setDeferredPrompt(null);
      try { localStorage.setItem(INSTALL_COMPLETED_KEY, "1"); } catch { /* La app ya quedó instalada en este dispositivo. */ }
    };
    update();
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    media.addEventListener?.("change", update);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      media.removeEventListener?.("change", update);
    };
  }, []);

  const dismiss = useCallback(() => {
    setDismissed(true);
    try { localStorage.setItem(INSTALL_DISMISS_KEY, String(Date.now())); } catch { /* La invitación se oculta en esta sesión. */ }
  }, []);

  const openInstructions = useCallback(() => setInstructionsOpen(true), []);

  const install = useCallback(async (): Promise<"accepted" | "dismissed" | "instructions" | "installed"> => {
    if (installed) return "installed";
    if (!deferredPrompt) {
      setInstructionsOpen(true);
      return "instructions";
    }
    setBusy(true);
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      if (choice.outcome === "accepted") {
        setInstalled(true);
        setCompleted(true);
        try { localStorage.setItem(INSTALL_COMPLETED_KEY, "1"); } catch { /* La app queda instalada igualmente. */ }
        return "accepted";
      }
      return "dismissed";
    } catch {
      setInstructionsOpen(true);
      return "instructions";
    } finally {
      setBusy(false);
    }
  }, [deferredPrompt, installed]);

  const showInvitation = ready && !installed && !completed && !dismissed;
  const instructions = useMemo(() => installInstructions(platform), [platform]);
  const value = useMemo<InstallExperienceValue>(() => ({
    ready, installed, completed, platform, busy, showInvitation, install, dismiss, openInstructions,
  }), [ready, installed, completed, platform, busy, showInvitation, install, dismiss, openInstructions]);

  return <InstallExperienceContext.Provider value={value}>
    {children}
    <Dialog open={instructionsOpen} onOpenChange={setInstructionsOpen}>
      <DialogContent className="install-dialog max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <div className="install-dialog-brand"><Image src="/brand/docentetuc-logo.webp" alt="DocenteTuc" width={1200} height={274} unoptimized className="install-dialog-brand-logo" /></div>
          <DialogTitle>{instructions.title}</DialogTitle>
          <DialogDescription>Instalala como aplicación gratuita desde tu navegador para abrirla más rápido desde tu pantalla de inicio. No ocupa espacio como una app tradicional y usa las mismas funciones.</DialogDescription>
        </DialogHeader>
        <ol className="install-steps">{instructions.steps.map((step, index) => <li key={step.title}><span>{index + 1}</span><div><strong>{step.title}</strong><p>{step.detail}</p></div></li>)}</ol>
        <p className="install-dialog-note">{instructions.note}</p>
        <InstallPaths dialog />
        {GOOGLE_PLAY_APP_URL && <a className="install-play-link" href={GOOGLE_PLAY_APP_URL} target="_blank" rel="noopener noreferrer"><Smartphone className="size-4" />Abrir en Google Play</a>}
        <DialogFooter><Button type="button" onClick={() => setInstructionsOpen(false)} className="min-h-11 rounded-full bg-[var(--accent-text)] text-white">Entendido</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </InstallExperienceContext.Provider>;
}

export function InstallNavButton() {
  const { ready, installed, completed, busy, install } = useInstallExperience();
  if (!ready || installed || completed) return null;
  return <button type="button" className="install-nav-button" onClick={() => void install()} disabled={busy} aria-label="Instalar DocenteTuc" title="Instalar DocenteTuc">
    <Download className="size-4" aria-hidden="true" /><span>Instalar app</span>
  </button>;
}

function InstallPaths({ dialog = false }: { dialog?: boolean }) {
  return <div className={`install-paths${dialog ? " install-paths-dialog" : ""}`}>
    <div className="install-path install-path-pwa">
      <p className="install-path-title"><Download className="size-4" aria-hidden="true" />Instalación gratuita · PWA</p>
      <p>Se instala desde tu navegador, sin costo ni cuenta de Google Play.</p>
    </div>
    <div className="install-path install-path-android">
      <p className="install-path-title"><Smartphone className="size-4" aria-hidden="true" />App Android · prueba para testers</p>
      <p>Acceso restringido a personas invitadas. No es la instalación gratuita de la PWA.</p>
      <p className="install-path-links">
        <a className="install-play-link" href={GOOGLE_PLAY_TESTING_URL} target="_blank" rel="noopener noreferrer">Ir a la prueba de Android<ExternalLink className="size-3.5" aria-hidden="true" /></a>
        <span>¿Necesitás acceso? Escribí a <a href={ANDROID_TESTER_MAILTO}>{ANDROID_TESTER_SUPPORT_EMAIL}</a>.</span>
      </p>
    </div>
  </div>;
}

export function InstallInvitation() {
  const { ready, showInvitation, busy, install, dismiss, openInstructions } = useInstallExperience();
  if (!ready || !showInvitation) return null;
  return <section className="install-invitation" aria-labelledby="install-invitation-title">
    <button type="button" className="install-invitation-close" onClick={dismiss} aria-label="Cerrar invitación para instalar DocenteTuc"><X className="size-4" /></button>
    <div className="install-invitation-art" aria-hidden="true">
      <Image src="/brand/docentetuc-logo.webp" alt="" width={1200} height={274} unoptimized className="install-invitation-logo" />
      <span className="install-orb install-orb-a" /><span className="install-orb install-orb-b" />
      <span className="install-phone"><span /><span /></span>
    </div>
    <div className="install-invitation-copy">
      <p className="install-kicker">DOCENTETUC EN TU DISPOSITIVO</p>
      <h2 id="install-invitation-title">Llevá DocenteTuc con vos</h2>
      <p className="install-sub">Tu carrera docente, estés donde estés</p>
      <ul className="install-highlights">
        <li><BriefcaseBusiness className="size-4" aria-hidden="true" />Oportunidades laborales</li>
        <li><CalendarDays className="size-4" aria-hidden="true" />Actos de designación</li>
        <li><Newspaper className="size-4" aria-hidden="true" />Noticias</li>
        <li><GraduationCap className="size-4" aria-hidden="true" />Capacitaciones</li>
      </ul>
      <InstallPaths />
      <div className="install-actions">
        <button type="button" className="install-cta" onClick={() => void install()} disabled={busy}><Download className="size-4" aria-hidden="true" />Instalar DocenteTuc</button>
        <button type="button" className="install-help" onClick={openInstructions}>Cómo instalar</button>
        <button type="button" className="install-later" onClick={dismiss}>Ahora no</button>
      </div>
    </div>
  </section>;
}
