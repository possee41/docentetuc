# Regresiones productivas urgentes — evidencia y salida

## Evidencia de producción, solo lectura

- Cloudflare Worker `docentetuc`: la lista de despliegues remota mostró
  `310e3867-3eef-4ff3-80f9-6d26b843a581` al 100 %, deployment
  `d7006109-6e00-4a51-a797-21c13f1a3a4f` (2026-12-01 04:19 UTC). La etiqueta
  local `production-web-2026-11-30` apuntaba a `d3afb2c1…`, ya reemplazado.
  Los metadatos de los despliegues más nuevos no incluyen un SHA de Git; no se
  puede atribuirlos a una rama exacta con esa evidencia.
- En el sitio productivo, entrar desde Inicio a Inscripciones SIME dejó
  «Para mí» activo. La causa es `filterForNavigation("vacantes", …)`, que
  devolvía `para-mi`; cambiar solo el estado inicial y el orden visual de tabs
  no cubría esa navegación.
- Se abrió una vacante pública real cuyo tópico es `CLASIFICACION_PENDIENTE`.
  «Consultar vacante en SIME» llevó a su URL `/Vacantes/Detalle/...`, no al
  endpoint de inscripción. La implementación anterior solo enviaba al endpoint
  correcto los registros marcados `INSCRIPCION_SIME`.
- `/api/auth/status` respondió `configured=false` tanto en
  `https://docentetuc.com.ar` como en el origen `workers.dev` usado por la TWA.
  Los metadatos de la versión activa contienen `DB`, `BETTER_AUTH_SECRET` y
   `GOOGLE_CLIENT_SECRET`, pero no `BETTER_AUTH_URL` ni `GOOGLE_CLIENT_ID`.
  El botón está presente en Cuenta, pero deshabilitado. No se leyeron valores
  de secretos.
- La TWA Android compilada desde este repositorio apunta a `workers.dev`, un
  origen que el validador de producción de OAuth rechaza. La asociación
  pública `assetlinks.json` devuelve HTTP 200 para ambos dominios y reconoce
  el paquete de Android. El Service Worker vigente usa red primero, excluye
  `/api/` del caché, y el endpoint de estado responde `Cache-Control:
  no-store, private`; no explica esta regresión.
- La sesión de navegador disponible permitió verificar una vista estrecha de
  484 CSS px. No hubo ventana de escritorio ancho ni teléfono/emulador Android
  accesible.

## Candidato de esta corrección

Base: `b433451` (referencia `production-web-2026-11-30`), rama aislada
`fix/urgent-prod-regressions-20261202`. Se corrige el destino compartido de las
dos acciones SIME y se mantiene el detalle oficial como enlace distinto; el
filtro se fuerza a «Todas» tanto al entrar como al limpiar filtros. La TWA
queda preparada para el mismo dominio propio del flujo OAuth. Se agrega un
control previo de nombres de bindings de la versión, que no inspecciona valores.
El paquete Android local queda como candidato `1.0.11`/`versionCode 12`, sujeto
a confirmar el último código en Play Console antes de publicar. Al pasar la TWA
al dominio propio, puede ser necesario iniciar sesión otra vez: las cookies son
host-only; no se migran ni eliminan cuentas, perfiles o datos de D1.

Pruebas del candidato: 42/42 tests focalizados y transpilación sintáctica de
cinco archivos TS/TSX. El intento de abrir la aplicación candidata en Vite local
se detuvo en el optimizador RSC por dos `default exports` en
`react-server-dom-webpack_server__edge.js`; no se llegó a probar la UI candidata
en navegador. La reproducción productiva anterior sí se hizo en navegador a
484 CSS px; no hubo viewport ancho de escritorio.

La autenticación no se puede certificar ni activar desde esta tarea: falta
restaurar `GOOGLE_CLIENT_ID` en la versión candidata y verificar en Google
OAuth la URI `https://docentetuc.com.ar/api/auth/callback/google`. El código
candidato resuelve una URL ausente al `SITE_URL` propio, sin confiar en el host
de la solicitud; no se modificó el config de Wrangler que contiene bindings de
PublicSnapshot. La versión activa no cambia hasta una autorización de
despliegue. No se modifican D1, cuentas, perfiles, secretos ni automatizaciones.

## Verificación pendiente antes de promover

1. Configurar `GOOGLE_CLIENT_ID` de forma privada y confirmar la URI OAuth
   exacta, conservando el `GOOGLE_CLIENT_SECRET` existente.
2. Ejecutar `node --experimental-strip-types --test lib/*.test.ts`.
3. Antes de asignar tráfico, comprobar los nombres de bindings sin mostrar
   valores:

   ```sh
   wrangler versions view <VERSION_ID> --name docentetuc --config wrangler.1.2-web-production.jsonc --json \
     | node --experimental-strip-types scripts/check-auth-version-bindings.mjs
   ```

4. Probar inicio Google, callback, cookie y `/api/auth/status` en Chrome
   escritorio y móvil; luego compilar/instalar la TWA actualizada en Android y
   repetir el flujo. En esta sesión no hay SDK/emulador Android ni cuenta OAuth
   de prueba. No se desplegó ni publicó ninguna versión.
