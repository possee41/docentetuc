import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("la identidad web, acceso, notificaciones y PWA usan el logo DT lavanda", () => {
  const mark = read("../public/brand/docentetuc-mark.svg");
  assert.match(mark, /#6f46dc/u);
  assert.match(mark, /#ffffff/u);
  for (const file of [
    "../components/app-topbar.tsx",
    "../components/account-sign-in-section.tsx",
    "../components/install-experience.tsx",
  ]) assert.match(read(file), /docentetuc-mark\.svg/u, file);
  assert.match(read("../app/layout.tsx"), /favicon\.svg/u);
  assert.match(read("../app/layout.tsx"), /apple-touch-icon\.png/u);
  const manifest = read("../app/manifest.ts");
  assert.match(manifest, /\/icon-192\.png/u);
  assert.match(manifest, /\/icon-512\.png/u);
  assert.match(manifest, /\/icon-maskable-512\.png/u);
  assert.match(manifest, /ANDROID_APP_PACKAGE/u);
});

test("la caché PWA se renueva y las notificaciones usan los iconos nuevos", () => {
  const sw = read("../public/sw.js");
  assert.match(sw, /const CACHE = "docentetuc-v10"/u);
  assert.match(sw, /\/favicon\.svg/u);
  assert.match(sw, /\/notification-badge\.png/u);
  assert.match(sw, /cache: "reload"/u);
  assert.match(sw, /icon: "\/icon-192\.png"/u);
  assert.match(sw, /badge: "\/notification-badge\.png"/u);
  for (const key of ["docentetuc-v9", "badge: \"/favicon.png\""]) assert.doesNotMatch(sw, new RegExp(key, "u"));
});

test("la invitación diferencia la PWA gratuita de la prueba cerrada de Android", () => {
  const install = read("../components/install-experience.tsx");
  assert.match(install, /Instalación gratuita · PWA/u);
  assert.match(install, /App Android · prueba para testers/u);
  assert.match(install, /No es la instalación gratuita de la PWA/u);
  assert.match(install, /GOOGLE_PLAY_TESTING_URL/u);
  assert.match(install, /ANDROID_TESTER_SUPPORT_EMAIL/u);
});

test("Android conserva paquete y firma existentes con iconos nuevos lavanda", () => {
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
  assert.match(colors, /#7D56E6/u);
  assert.match(colors, /#5B3FCE/u);
  assert.match(colors, /#FBF7FF/u);
  assert.doesNotMatch(colors, /#062B55/u);
  const styles = read("../android/app/src/main/res/values/styles.xml");
  assert.doesNotMatch(styles, /#062B55|#0EA5E9/u);
});
