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

1. La configuración OAuth fue recuperada en la preparación consolidada que se
   registra más abajo. Antes de promover, inspeccionar solo los nombres de
   bindings de la versión candidata; nunca imprimir sus valores.
2. Ejecutar `node --experimental-strip-types --test lib/*.test.ts`.
3. Antes de asignar tráfico, comprobar los nombres de bindings sin mostrar
   valores:

   ```sh
   wrangler versions view <VERSION_ID> --name docentetuc --config wrangler.cloudflare.jsonc --json \
     | node scripts/verify-production-release.mjs --authorized-sha <SHA_COMPLETO> \
       --deploy-sha <SHA_COMPLETO> --auth-version-metadata-stdin --json
   ```

4. Probar inicio Google, callback, cookie y `/api/auth/status` en Chrome
   escritorio y móvil; luego compilar/instalar la TWA actualizada en Android y
   repetir el flujo. En esta sesión no hay SDK/emulador Android ni cuenta OAuth
   de prueba. No se desplegó ni publicó ninguna versión.

## Preparación para integración consolidada — 2026-12-02

- Línea base leída antes de cualquier cambio: deployment
  `d7006109-6e00-4a51-a797-21c13f1a3a4f`, versión
  `310e3867-3eef-4ff3-80f9-6d26b843a581` al 100 % (consulta de solo lectura del
  1/12/2026). Si esta sigue siendo la versión activa al promover, es el objetivo
  de rollback; volver a leer el tráfico inmediatamente antes de cada cambio.
- La versión activa consultada de solo lectura (`310e3867…`) conserva `DB`,
  `BETTER_AUTH_SECRET` y `GOOGLE_CLIENT_SECRET`, pero no incluye los bindings
  `GOOGLE_CLIENT_ID` ni `BETTER_AUTH_URL`.
- Una versión histórica válida (`50b0c339…`) conserva ambos bindings como
  variables `plain_text`. Se recuperaron de esa metadata y quedaron en el
  `wrangler.cloudflare.jsonc` consolidado; los valores no se imprimieron en
  consola ni se copiaron a documentación.
- `keep_vars: true` sigue activo. `secrets.required` ahora exige
  `BETTER_AUTH_SECRET` y `GOOGLE_CLIENT_SECRET` antes de subir versiones. El
  identificador OAuth y el URL canónico se validan en configuración y en la
  metadata de la versión candidata antes de permitir promoción.
- La rama independiente se publicó en GitHub. Luego de esta preparación debe
  publicarse su nuevo SHA final; no se integró con Capacitaciones ni se subió
  ninguna versión a Cloudflare.

### Puerta obligatoria de promoción

Desde el commit final que efectivamente se va a desplegar y después de integrar
Capacitaciones:

1. Confirmar checkout limpio, rama descendiente de
   `origin/release/production-consolidated-20261130`, ejecutar `pnpm build` y
   validar `node scripts/verify-production-release.mjs --authorized-sha <SHA>
   --fetch`. La guardia compara el SHA autorizado con `HEAD`, exige el URL y el
   cliente OAuth, conserva `keep_vars`, bindings D1, Cron, PublicSnapshot y el
   hash de las 34 migraciones.
2. Solo con autorización de upload, crear una versión separada del tráfico:

   ```sh
   wrangler versions upload --config wrangler.cloudflare.jsonc \
     --tag <SHA_COMPLETO> --message "DocenteTuc release <SHA_COMPLETO>"
   ```

   `secrets.required` hace que Wrangler rechace el upload si faltan los dos
   secretos; no se proveen ni imprimen sus valores. El tag del SHA queda en la
   versión y permite enlazarla con Git.
3. Antes de cambiar tráfico, comprobar únicamente nombres de bindings y la
   anotación de versión sin guardar ni mostrar valores:

   ```sh
   wrangler versions view <VERSION_ID> --name docentetuc \
     --config wrangler.cloudflare.jsonc --json |
     node scripts/verify-production-release.mjs --authorized-sha <SHA_COMPLETO> \
       --deploy-sha <SHA_COMPLETO> --auth-version-metadata-stdin --json
   ```

   La promoción se detiene si no coinciden exactamente `HEAD`, el SHA autorizado,
   el SHA/tag de Cloudflare o si falta `DB`, cualquiera de los tres bindings
   Better Auth/Google requeridos o los artefactos del release.
4. Registrar fuera del repositorio el SHA, ID de versión, deployment anterior,
   hash del artefacto y resultado del preflight. Recién entonces, con autorización
   de despliegue, promocionar esa versión al 100 % de tráfico.

### Comprobación y rollback

Después de una futura promoción, comprobar que la versión/tag activo corresponde
al SHA anotado; `/api/auth/status` debe indicar `configured=true`; validar el
inicio, callback y cookie de Google en el dominio canónico; y verificar que al
entrar a Inscripciones SIME esté seleccionada «Todas». Revisar errores del Worker
y tráfico antes de cerrar la ventana.

Ante regresión, volver al ID de versión que servía 100 % inmediatamente antes de
la promoción (registrado en el recibo privado), sin reconstruir ni desplegar el
código anterior:

```sh
wrangler versions deploy <VERSION_PREVIA>@100% --name docentetuc --yes
```

Verificar de nuevo el ID y el 100 % de tráfico. Este candidato no agrega
migraciones ni cambia D1, por lo que el rollback de código no requiere revertir
datos. La versión previa no tendría los dos bindings OAuth restaurados; el
rollback preserva disponibilidad anterior, no la corrección de autenticación.

## Validación del despliegue activo — 2026-12-02

La comprobación de producción encontró un despliegue iniciado antes de esta
integración, sin cambios productivos hechos por esta sesión:

- Worker `docentetuc`, deployment `ddf51bd9-a35e-4229-8c2e-7c3b42368c9f`.
- Versión `c379f8e7-5a91-434e-b8e8-a24d517493ee`, 100 % del tráfico.
- El mensaje de versión vincula el código de producción con el commit
  `dc583407604c9a01426c261a498d12029ec246ee`.
- Ese commit es ancestro de la rama consolidada remota vigente. El árbol de la
  aplicación SIME, navegación y capacitaciones coincide con el árbol validado
  en `6344ff06d01d6fa101295e30de06f48a7e4bdfa1`; se incorpora esa referencia
  junto con la protección de release en el merge consolidado.

Comprobaciones visibles en la aplicación y endpoints públicos:

- `/api/auth/status` responde 200 y `configured=true`. Una solicitud controlada
  de inicio social responde con el host `accounts.google.com` y callback
  `https://docentetuc.com.ar/api/auth/callback/google`.
- Inscripciones SIME abre con «Todas» seleccionada y las tarjetas usan
  `https://sime.educaciontuc.gov.ar:8089/Vacantes/Inscripcion#no-back-button`.
- Capacitaciones muestra los 385 registros y renderiza resultados del catálogo.
- La versión activa declara bindings de DB, URL de Better Auth y clientes OAuth;
  los valores sensibles no se consultaron ni registraron.

No se subió una versión ni se cambió tráfico productivo en esta sesión. No hubo
migraciones ni escrituras de contenido. La rama consolidada conserva el SHA
productivo como padre y añade la protección de promoción, sin alterar el árbol
funcional que ya está desplegado.
