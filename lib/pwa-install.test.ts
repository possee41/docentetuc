import assert from "node:assert/strict";
import test from "node:test";
import { detectInstallPlatform, INSTALL_DISMISS_MS, installInstructions, isStandaloneMode, shouldHideInstallInvitation, GOOGLE_PLAY_APP_URL, GOOGLE_PLAY_TESTING_URL, ANDROID_TESTER_SUPPORT_EMAIL, ANDROID_APP_PACKAGE } from "./pwa-install.ts";

test("detecta Android, iPhone/iPad y computadora", () => {
  assert.equal(detectInstallPlatform("Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/126"), "android");
  assert.equal(detectInstallPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit"), "ios");
  assert.equal(detectInstallPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5), "ios");
  assert.equal(detectInstallPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126"), "desktop");
});

test("detecta el modo aplicación instalada", () => {
  assert.equal(isStandaloneMode(true, false), true);
  assert.equal(isStandaloneMode(false, true), true);
  assert.equal(isStandaloneMode(false, false), false);
});

test("oculta la invitación si ya está instalada o fue cerrada recientemente", () => {
  const now = 1_800_000_000_000;
  assert.equal(shouldHideInstallInvitation({ installed: true, completed: false, dismissedAt: null, now }), true);
  assert.equal(shouldHideInstallInvitation({ installed: false, completed: true, dismissedAt: null, now }), true);
  assert.equal(shouldHideInstallInvitation({ installed: false, completed: false, dismissedAt: now - 1000, now }), true);
  assert.equal(shouldHideInstallInvitation({ installed: false, completed: false, dismissedAt: now - INSTALL_DISMISS_MS - 1, now }), false);
  assert.equal(shouldHideInstallInvitation({ installed: false, completed: false, dismissedAt: null, now }), false);
});

test("las instrucciones se adaptan al dispositivo y Google Play queda oculto mientras no esté configurado", () => {
  assert.match(installInstructions("ios").steps.map((step) => step.title).join(" "), /Safari.*Compartir.*Agregar a pantalla de inicio/);
  assert.match(installInstructions("android").steps.map((step) => step.title).join(" "), /menú.*Instalar aplicación.*Confirmá/);
  assert.match(installInstructions("desktop").steps.map((step) => step.title).join(" "), /icono de instalar.*Instalar DocenteTuc/);
  assert.equal(GOOGLE_PLAY_APP_URL, null);
});

test("diferencia la PWA gratuita del acceso restringido a testers de Android", () => {
  assert.equal(GOOGLE_PLAY_TESTING_URL, "https://play.google.com/apps/testing/ar.com.docentetuc.app");
  assert.equal(ANDROID_TESTER_SUPPORT_EMAIL, "soporte.docentetuc@gmail.com");
  assert.equal(ANDROID_APP_PACKAGE, "ar.com.docentetuc.app");
  assert.match(installInstructions("android").note, /gratuita.*Google Play.*prueba cerrada/);
});
