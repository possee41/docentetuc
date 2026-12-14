export const INSTALL_DISMISS_KEY = "docentetuc-install-dismissed-at";
export const INSTALL_COMPLETED_KEY = "docentetuc-install-completed";
export const INSTALL_DISMISS_MS = 30 * 24 * 60 * 60 * 1000;

/** Se completa cuando la app esté disponible públicamente en Google Play. */
export const GOOGLE_PLAY_APP_URL: string | null = null;

export type InstallPlatform = "android" | "ios" | "desktop";

export type InstallStep = { title: string; detail: string };

export function detectInstallPlatform(userAgent: string, maxTouchPoints = 0): InstallPlatform {
  if (/android/i.test(userAgent)) return "android";
  if (/iphone|ipad|ipod/i.test(userAgent)) return "ios";
  // iPadOS 13+ puede identificarse como Macintosh con pantalla táctil.
  if (/macintosh/i.test(userAgent) && maxTouchPoints > 1) return "ios";
  return "desktop";
}

export function isStandaloneMode(displayModeStandalone: boolean, navigatorStandalone: boolean): boolean {
  return displayModeStandalone || navigatorStandalone;
}

export function shouldHideInstallInvitation(options: {
  installed: boolean;
  completed: boolean;
  dismissedAt: number | null;
  now: number;
}): boolean {
  if (options.installed || options.completed) return true;
  if (!options.dismissedAt || !Number.isFinite(options.dismissedAt)) return false;
  return options.now - options.dismissedAt < INSTALL_DISMISS_MS;
}

export function installInstructions(platform: InstallPlatform): { title: string; steps: InstallStep[]; note: string } {
  if (platform === "ios") return {
    title: "Instalar en iPhone o iPad",
    steps: [
      { title: "Abrí DocenteTuc en Safari", detail: "La instalación desde el menú de inicio está disponible en Safari." },
      { title: "Tocá Compartir", detail: "Es el icono de cuadrado con flecha en la barra inferior." },
      { title: "Elegí “Agregar a pantalla de inicio”", detail: "Confirmá el nombre DocenteTuc y tocá Agregar." },
    ],
    note: "Si estás en otro navegador, copiá la dirección y abrila en Safari.",
  };
  if (platform === "android") return {
    title: "Instalar en Android",
    steps: [
      { title: "Abrí el menú del navegador", detail: "Tocá los tres puntos ⋮ en la esquina superior." },
      { title: "Elegí “Instalar aplicación”", detail: "En algunos navegadores aparece como “Agregar a pantalla principal”." },
      { title: "Confirmá la instalación", detail: "DocenteTuc aparecerá junto a tus otras aplicaciones." },
    ],
    note: "Si el navegador no muestra la opción, probá con Chrome o Edge actualizado.",
  };
  return {
    title: "Instalar en computadora",
    steps: [
      { title: "Buscá el icono de instalar", detail: "En Chrome o Edge aparece en la barra de direcciones, o en el menú del navegador." },
      { title: "Elegí “Instalar DocenteTuc”", detail: "También puede figurar como “Instalar aplicación”." },
      { title: "Abrí la app instalada", detail: "Quedará en tu escritorio o menú de aplicaciones y se abrirá como ventana propia." },
    ],
    note: "Funciona en navegadores Chromium compatibles con PWA. En otros navegadores podés usar DocenteTuc desde el navegador.",
  };
}
