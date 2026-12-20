# DocenteTuc 1.3 — preparación de la actualización Android

## Estado

- Paquete: `ar.com.docentetuc.app` (sin cambios).
- `versionCode`: **13**.
- `versionName`: **1.3.0** (de `1.0.11` / `versionCode 12`).
- URL de la TWA: `https://docentetuc.com.ar/`.
- Firma: se conserva el bloque existente de `android/app/build.gradle.kts`, con alias `docentetuc` y las variables `DOCENTETUC_KEYSTORE_PATH`, `DOCENTETUC_STORE_PASSWORD` y `DOCENTETUC_KEY_PASSWORD`. No se agregaron claves ni secretos al repositorio.
- `public/.well-known/assetlinks.json` conserva el paquete y las huellas SHA-256 de la firma existente; no requiere cambios por esta actualización.
- Acceso de prueba cerrada: <https://play.google.com/apps/testing/ar.com.docentetuc.app>. Solicitudes de acceso: `soporte.docentetuc@gmail.com`.

## Identidad visual

El icono Android, el splash y la pantalla de acceso web usan el logo DT lavanda con la silueta de Tucumán:

- `android/app/src/main/res/mipmap/ic_launcher.png` (icono clásico/legacy, fondo lavanda).
- `android/app/src/main/res/drawable-nodpi/ic_launcher_foreground.png` (primer plano adaptativo transparente con DT y silueta de Tucumán en blanco).
- `android/app/src/main/res/drawable/app_icon.png` (splash de la TWA).
- `android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml` apunta al primer plano adaptativo existente.
- `android/app/src/main/res/values/colors.xml` y `styles.xml` usan la paleta lavanda/violeta (`#FBF7FF`, `#5B3FCE`, `#6B4EE6`) y el icono oficial aprobado.
- `public/brand/docentetuc-favicon.png`, `public/brand/docentetuc-icon-192.png`, `public/brand/docentetuc-icon-512.png`, `public/brand/docentetuc-maskable-512.png`, `public/brand/docentetuc-apple-touch.png` y `public/brand/docentetuc-notification-badge.png` se generan con `node scripts/generate-icons.mjs` desde las imágenes oficiales originales `brand/docentetuc-icono-final.png` y `brand/docentetuc-logo-final.png`, sin recrear el logo como SVG.

Los iconos y assets se pueden regenerar de forma reproducible con:

```bash
node scripts/generate-icons.mjs
```

## Compilación y firma en el equipo con la clave existente

La clave de carga y su credencial cifrada están fuera del repositorio, en `..\DocenteTuc-signing\`, y se usan desde PowerShell en el equipo Windows habitual:

```powershell
powershell -ExecutionPolicy Bypass -File .\android\build-apk.ps1 -Release
```

El script conserva el keystore existente (`DocenteTuc-upload.jks`, alias `docentetuc`) y deja:

- `dist/DocenteTuc-release.apk`
- `dist/DocenteTuc-release.aab`

Antes de subir a Play Console:

1. Confirmar en Console que el último `versionCode` publicado sea menor que **13**; si fuera mayor, ajustar el valor antes de compilar.
2. Verificar que el AAB/APK estén firmados con la misma huella registrada en `public/.well-known/assetlinks.json`.
3. Probar el APK sobre una instalación existente de `ar.com.docentetuc.app` sin desinstalarla, comprobando que conserva datos, abre `https://docentetuc.com.ar/` y muestra el icono lavanda.
4. Subir el AAB a la pista de prueba cerrada de Google Play y revisar la invitación para testers.

En el entorno Linux de preparación no está disponible el keystore ni el SDK Android, por lo que el release firmado debe generarse en el equipo Windows con la clave existente; no se generó ni publicó ningún AAB sin firma.
