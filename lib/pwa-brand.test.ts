import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const exists = (path: string) => existsSync(new URL(path, import.meta.url));
const png = (path: string) => {
  const url = new URL(path, import.meta.url);
  const bytes = readFileSync(url);
  assert.ok(statSync(url).size > 100, path);
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], path);
};

test("la identidad usa las imágenes oficiales transferidas, no SVG recreados", () => {
  const icon = readFileSync(new URL("../brand/docentetuc-icono-final.png", import.meta.url));
  const logo = readFileSync(new URL("../brand/docentetuc-logo-final.png", import.meta.url));
  assert.deepEqual([...icon.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual([...logo.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(createHash("sha256").update(icon).digest("hex"), "0695059cb93dee93f18f546123f2b9a69ff995b09ea56bf0ff64bd2669abe280");
  assert.equal(createHash("sha256").update(logo).digest("hex"), "3e9b14f11f16999d91d502f8401273abb8b3159778f3a743082aa702ab665a5b");
  for (const file of [
    "../public/brand/docentetuc-logo.webp",
    "../public/brand/docentetuc-logo-dark.webp",
    "../public/brand/docentetuc-icono.webp",
    "../public/brand/docentetuc-favicon.png",
    "../public/brand/docentetuc-icon-192.png",
    "../public/brand/docentetuc-icon-512.png",
    "../public/brand/docentetuc-maskable-512.png",
    "../public/brand/docentetuc-apple-touch.png",
    "../public/brand/docentetuc-notification-badge.png",
  ]) assert.ok(exists(file), file);
  png("../public/brand/docentetuc-favicon.png");
  png("../public/brand/docentetuc-icon-512.png");
  png("../public/brand/docentetuc-maskable-512.png");
  png("../public/brand/docentetuc-apple-touch.png");
  png("../public/brand/docentetuc-notification-badge.png");
  for (const obsolete of [
    "../public/favicon.svg",
    "../public/favicon.png",
    "../public/icon-192.png",
    "../public/icon-512.png",
    "../public/icon-maskable-512.png",
    "../public/apple-touch-icon.png",
    "../public/notification-badge.png",
    "../public/docentetuc-logo.png",
    "../public/docentetuc-logo.webp",
    "../public/brand/docentetuc-mark.svg",
    "../public/brand/docentetuc-mark-maskable.svg",
    "../public/brand/docentetuc-mark.png",
  ]) assert.equal(exists(obsolete), false, obsolete);
  const generator = read("../scripts/generate-icons.mjs");
  assert.match(generator, /brand\/docentetuc-icono-final\.png/u);
  assert.match(generator, /brand\/docentetuc-logo-final\.png/u);
  assert.doesNotMatch(generator, /markSvg|maskableSvg|favicon\.svg/u);
});

test("encabezado, menú lateral, navegación, acceso e invitación usan el logo oficial", () => {
  const brand = read("../components/docentetuc-logo.tsx");
  assert.match(brand, /docentetuc-logo\.webp/u);
  assert.match(brand, /docentetuc-logo-dark\.webp/u);
  assert.match(brand, /dt-brand-logo-light/u);
  assert.match(brand, /dt-brand-logo-dark/u);
  const topbar = read("../components/app-topbar.tsx");
  assert.match(topbar, /HorizontalBrandLogo/u);
  assert.match(topbar, /docentetuc-icono\.webp/u);
  for (const file of [
    "../components/app-sidebar.tsx",
    "../components/account-sign-in-section.tsx",
    "../components/community-phase-3a.tsx",
    "../components/home-banner-context.tsx",
    "../components/install-experience.tsx",
  ]) assert.match(read(file), /HorizontalBrandLogo/u, file);
  const community = read("../components/community-phase-3a.tsx");
  assert.match(community, /community-brand-logo[^\n]+variant="light"/u);
  const home = read("../components/home-banner-context.tsx");
  assert.doesNotMatch(home, /home-hero-brandmark|>DT</u);
  const install = read("../components/install-experience.tsx");
  assert.match(install, /Instalación gratuita · PWA/u);
  assert.match(install, /App Android · prueba para testers/u);
  assert.match(install, /No es la instalación gratuita de la PWA/u);
  assert.match(install, /GOOGLE_PLAY_TESTING_URL/u);
  assert.match(install, /ANDROID_TESTER_SUPPORT_EMAIL/u);
  for (const file of ["../app/docente-app.tsx", "../components/home-banner-context.tsx", "../components/account-sign-in-section.tsx"]) {
    assert.doesNotMatch(read(file), /docentetuc-mark|topbar-wordmark|home-hero-brandmark/u, file);
  }
});

test("modo oscuro usa el logo transparente en lavanda clara sin placa blanca", () => {
  const css = read("../app/docentetuc.css");
  assert.match(css, /\.dt-brand-logo-dark \{ display: none !important; \}/u);
  assert.match(css, /\[data-theme="dark"\] \.dt-brand-logo-light \{ display: none !important; \}/u);
  assert.match(css, /\[data-theme="dark"\] \.dt-brand-logo-dark \{ display: block !important; \}/u);
  assert.match(css, /\[data-theme="dark"\] \.dt-sidebar-brand-logo \{[^}]*background: transparent/u);
  assert.match(css, /\[data-theme="dark"\] \.install-invitation-logo \{ background: transparent; box-shadow: none; \}/u);
  for (const selector of ["topbar-brand-logo", "account-brand-logo", "home-hero-brand-logo", "install-dialog-brand-logo"]) {
    assert.doesNotMatch(css, new RegExp(`\\[data-theme="dark"\\] \\.${selector}`, "u"), selector);
  }
  assert.doesNotMatch(css, /\[data-theme="dark"\] \.install-invitation-logo \{[^}]*#fbf7ff/u);
});

test("favicon, PWA y notificaciones usan los assets oficiales y la caché v11", () => {
  const layout = read("../app/layout.tsx");
  assert.match(layout, /\/brand\/docentetuc-favicon\.png/u);
  assert.match(layout, /\/brand\/docentetuc-apple-touch\.png/u);
  assert.doesNotMatch(layout, /favicon\.svg/u);
  const manifest = read("../app/manifest.ts");
  assert.match(manifest, /\/brand\/docentetuc-icon-192\.png/u);
  assert.match(manifest, /\/brand\/docentetuc-icon-512\.png/u);
  assert.match(manifest, /\/brand\/docentetuc-maskable-512\.png/u);
  const identity = read("../lib/site-identity.ts");
  assert.match(identity, /\/brand\/docentetuc-icon-512\.png/u);
  const sw = read("../public/sw.js");
  assert.match(sw, /const CACHE = "docentetuc-v12"/u);
  assert.match(sw, /\/brand\/docentetuc-logo\.webp/u);
  assert.match(sw, /\/brand\/docentetuc-logo-dark\.webp/u);
  assert.match(sw, /\/brand\/docentetuc-icono\.webp/u);
  assert.match(sw, /\/brand\/docentetuc-notification-badge\.png/u);
  assert.match(sw, /cache: "reload"/u);
  assert.match(sw, /icon: "\/brand\/docentetuc-icon-192\.png"/u);
  assert.match(sw, /badge: "\/brand\/docentetuc-notification-badge\.png"/u);
  for (const key of ["docentetuc-v11", "docentetuc-mark", "/favicon.svg", "\"/icon-192.png", "\"/notification-badge.png"]) assert.doesNotMatch(sw, new RegExp(key, "u"));
});

test("Android conserva paquete y firma existentes con iconos oficiales", () => {
  const gradle = read("../android/app/build.gradle.kts");
  assert.match(gradle, /applicationId = "ar\.com\.docentetuc\.app"/u);
  assert.match(gradle, /keyAlias = "docentetuc"/u);
  assert.match(gradle, /DOCENTETUC_KEYSTORE_PATH/u);
  assert.match(gradle, /versionCode = 13/u);
  assert.match(gradle, /versionName = "1\.3\.0"/u);
  const androidManifest = read("../android/app/src/main/AndroidManifest.xml");
  assert.match(androidManifest, /android:icon="@mipmap\/ic_launcher"/u);
  assert.match(androidManifest, /android:roundIcon="@mipmap\/ic_launcher"/u);
  assert.match(androidManifest, /@drawable\/app_icon/u);
  const adaptive = read("../android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml");
  assert.match(adaptive, /@drawable\/ic_launcher_foreground/u);
  const colors = read("../android/app/src/main/res/values/colors.xml");
  assert.match(colors, /#FBF7FF/u);
  assert.match(colors, /#5B3FCE/u);
  assert.doesNotMatch(colors, /#062B55/u);
  const styles = read("../android/app/src/main/res/values/styles.xml");
  assert.doesNotMatch(styles, /#062B55|#0EA5E9/u);
  for (const icon of [
    "../android/app/src/main/res/mipmap/ic_launcher.png",
    "../android/app/src/main/res/drawable/app_icon.png",
    "../android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png",
  ]) png(icon);
});
