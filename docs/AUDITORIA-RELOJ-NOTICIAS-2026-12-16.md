# Auditoría DocenteTuc 1.2 — Reloj, clima visible y recuperación de Noticias (2026-12-16)

**Fecha de auditoría:** 2026-12-16 (aprox. 13:45 UTC / 10:45 ART)  
**Rama candidata:** `feat/docentetuc-1.3-experience` (base `128e5c9`)  
**Alcance de la auditoría inicial:** solo lectura sobre producción (HTTP público, GitHub API, Cloudflare API/Wrangler, ledger Git de Noticias y feeds originales) y cambios locales en la candidata. **Cierre operativo autorizado del 16/12/2026:** únicamente se canceló el run manual bloqueante y se permitió ejecutar el run programado pendiente; ver sección 7. No se aplicaron migraciones, no se cambiaron variables/secretos/crons ni se desplegó la web. Costo USD 0.

## Resumen ejecutivo

1. **Reloj:** el reloj sí funcionaba; el problema real era de visualización. `app/docentetuc.css` ocultaba `.topbar-context` por debajo de 1180 px (móvil/tablet/PWA), y varias vistas mostraban la hora de observación meteorológica (`home-banner-context.tsx` y `weather-detail.tsx`). También se reforzó el tick del reloj para alinearlo al minuto y resincronizarlo al volver de suspensión/minimizado, sin consultas al backend.
2. **Noticias:** el circuito se interrumpe **antes de la recolección/importación**. El Worker de Noticias, las fuentes, el outbox y la API están operativos; las fuentes tienen **5 notas nuevas** posteriores al último éxito (`2026-12-15T08:57:23Z`). No hay ninguna programación efectiva en los minutos 20 y 45: el único cron de Noticias es `47 11,23 * * *` UTC (08:47 y 20:47 ART). Un **despacho manual quedó `waiting` por revisión del entorno `news-production`** y, por el `concurrency` a nivel workflow, bloquea el run programado pendiente (`49724789791`, sin jobs).
3. **Despliegue ≠ importación:** los despliegues del Worker web (`docentetuc`) solo publican código; no ejecutan la importación de Noticias. La importación corre en GitHub Actions (`news-discovery.yml` → gateway `docentetuc-news-production-1-2` → Turso privado) y la proyección pública mediante `docentetuc-outbox-1-2`.
4. **Candidata local:** reloj visible en móvil/PWA, sin horas de observación meteorológica visibles y con conservación interna de `observedAt`; workflow de Noticias con grupos de concurrencia separados por evento y cadena TLS del Ministerio alineada con la rama por defecto.

---

## 1. Reloj y visualización meteorológica

### 1.1 Estado real en producción

- `GET https://docentetuc.com.ar/api/weather` respondió `200`, `Cache-Control: no-store`, con observación METAR SANT vigente (`observedAt=2026-12-16T13:00:00Z`, 25 °C, Despejado). El backend meteorológico funciona.
- El reloj superior usa `America/Argentina/Tucuman`, actualiza cada 30 s en la versión publicada y no consulta al backend. No se encontró un error de hora en producción.
- **Causa visual comprobada:** en `app/docentetuc.css` la regla `@media (max-width: 1180px) { .topbar-context { display: none; } }` ocultaba el reloj y el clima en móvil/tablet/PWA.
- **Horarios duplicados/confusos:** `HomeBannerContext` mostraba `OBS. HH:MM` en la tarjeta y en la etiqueta del paisaje; `WeatherDetailContent` mostraba «Hora de la observación/estimación» con antigüedad y «Última consulta». La hora de observación meteorológica no debe competir con la hora actual de Tucumán.

### 1.2 Correcciones en la candidata

- `components/app-topbar.tsx`: reloj con `role="timer"`, fecha/hora de Tucumán en 24 h (`hourCycle: h23`, evita `24:xx` a medianoche), `<time dateTime=...>`.
- `lib/tucuman-clock.ts` + `components/home-weather-store.ts`: tick alineado al siguiente minuto, resincronización inmediata en `visibilitychange`, `pageshow` y `focus` (minimizar/suspender/PWA), sin llamadas al backend.
- `app/docentetuc.css`: el reloj permanece visible en `≤1180 px`; en móvil se compacta el clima del encabezado y se oculta solo `.topbar-weather-wrap`; se ajustan espacios/tamaños en `≤767 px` y `≤380 px` sin desborde horizontal.
- `components/home-banner-context.tsx`: se quitó la hora de observación de la tarjeta y de la etiqueta del paisaje; se conservan temperatura, condición y ubicación.
- `components/weather-detail.tsx`: se quitó «Hora de la observación/estimación», la antigüedad y la hora de «Última consulta»; queda el estado del dato (vigente/desactualizado), fuente, estación, ubicación y condición. Los datos `observedAt` siguen internos en `lib/weather.ts` para vigencia, caché y diagnóstico.
- No se modificó la lógica de adquisición/caché meteorológica ni el diseño general.

### 1.3 Validación de la candidata

- Pruebas focalizadas: `lib/tucuman-clock.test.ts`, `lib/weather.test.ts`, `lib/weather-ui.test.ts` y `scripts/news-production-isolation.test.mjs` (**25/25 OK**).
- Capturas locales con el harness de componentes reales y CSS compilado (servidor temporal con datos meteorológicos sintéticos, sin tocar producción):
  - `docs/evidence/2026-12-16-clock-desktop-light.png` (1440 px)
  - `docs/evidence/2026-12-16-clock-desktop-dark.png` (1440 px)
  - `docs/evidence/2026-12-16-clock-mobile-390-light.png` (390 px)
  - `docs/evidence/2026-12-16-clock-mobile-390-dark.png` (390 px)
  - `docs/evidence/2026-12-16-clock-mobile-320-light.png` (320 px)
  - `docs/evidence/2026-12-16-clock-mobile-detail.png` (detalle en 390 px)
- Comprobaciones automáticas en 1440, 1024, 390, 375, 360 y 320 px, claro/oscuro: reloj visible, sin desborde horizontal, única hora visible = reloj actual (`10:44 h`), tarjeta/paisaje/encabezado sin `HH:MM`, modal sin hora de observación ni patrón horario.
- Comportamiento de reloj con reloj virtual de Playwright: `10:59 h → 11:00 h` al cruzar el minuto y `→ 11:35 h` tras simular suspensión y `visibilitychange`.

---

## 2. Auditoría integral de Noticias

### 2.1 Configuración efectiva y horarios (incluida la expectativa 20/45)

| Programación | Expresión / evidencia | UTC | Tucumán (UTC-3) | Efecto real |
|---|---|---|---|---|
| GitHub Actions `news-discovery.yml` (rama por defecto `fix/navigation-community-1.1`) | `cron: '47 11,23 * * *'` (archivo remoto en `1f58fcf`) | 11:47 y 23:47 | 08:47 y 20:47 | Único disparador automático de importación de Noticias |
| Expectativa «minutos 20 y 45» | No existe en workflows remotos, ramas locales, `lib/automation-control.ts` ni crons de Cloudflare | — | — | **No configurada**: no hay ejecución de Noticias a los minutos 20 y 45 |
| Cloudflare `docentetuc` | `crons: ["*/5 * * * *"]` (activo) | cada 5 min (incluye :20/:45) | igual | `scheduled-task` solo mapea retención/push; con `LEGACY_SYNC_PAUSED=true` no ejecuta Noticias |
| Cloudflare `docentetuc-outbox-1-2` | `crons: ["*/10 * * * *"]` (activo) | cada 10 min | igual | Proyecta cambios privado→público; no importa fuentes |
| Workers de Noticias/import/sources | `crons: []` | — | — | Sin disparador propio |

> Nota: el historial de GitHub registra las ejecuciones programadas en horas irregulares (p. ej. `2026-12-15T08:57:16Z`, `2026-12-14T02:40:19Z`), consistente con retrasos/omisiones del `schedule` de GitHub Actions; por eso el run pendiente `49724789791` fue creado `2026-12-16T05:14:39Z` y no a las 23:47 UTC. No se debe asumir puntualidad exacta del cron.

### 2.2 Últimas ejecuciones y estado del ledger

- **Último run programado exitoso:** `49502518125`, creado/ejecutado `2026-12-15T08:57:16Z` (05:57 ART), finalizado `08:57:51Z`; `source=news`, `examined=35`, `processed=0`, `pending=0`, `created=0`, `status=OK`, 5 fuentes OK.
- **Último run manual exitoso:** `49380714473`, creado `2026-12-14T20:06:36Z` (17:06 ART), finalizado `20:08:56Z`; `examined=35`, `processed=5`, `pending=0`, `created=5`, `published=0`, `status=OK`.
- **Run manual pendiente:** `49692152534`, creado `2026-12-16T01:22:27Z` (22:22 ART del 15/12), `status=waiting`, job `production` esperando aprobación del entorno `news-production` (reviewer requerido), sin pasos ejecutados.
- **Run programado pendiente:** `49724789791`, creado `2026-12-16T05:14:39Z` (02:14 ART del 16/12), `status=pending`, `total_count=0` jobs. Coincide con el bloqueo del grupo de concurrencia `daily-public-source-writes` retenido por el run manual `waiting` (grupo definido a nivel workflow). No llegó a abrir el gateway ni a recolectar.
- **Ledger `daily-state-production-news/news.json`:** SHA `3a6afa7d…`, `codeSha=5a85390…`, `environment=production`, `generation=257`, `owner=null`, `inFlight=null`, `halted=false`, `pending=0`, `confirmed=73`, cola `0`, `lastAttemptAt=lastSuccessAt=2026-12-15T08:57:23.638Z` (05:57 ART).
- **Estado de fuentes en ledger (último éxito):** ministry `2026-12-14T18:05:49Z`; atep `2023-11-05T00:15:00Z`; infod `2026-11-16T15:02:03Z`; ctera `2026-12-09T12:47:04Z`; comtucuman `2026-12-14T12:00:00Z`.

### 2.3 Worker de Noticias, dependencias y compuertas

- Worker activo `docentetuc-news-production-1-2`: deployment `8f4302cd…`, versión `c32f3387…`, `2026-12-12T00:04:07Z` (21:04 ART del 11/12).
- Bindings efectivos: `NEWS_PRODUCTION_ENABLED=true`, `DAILY_SOURCES_ENABLED=true`, `DOCENTETUC_MAINTENANCE_MODE=false`, `IMPORT_GATE_LEASE_REQUIRED=true`, `IMPORT_GATE_ALLOWED_SOURCE=news`, `IMPORT_GATE_ENABLED=false` (valor esperado por el wrapper News), `AUTH_DATABASE_BACKEND=turso`, `IMPORT_DATABASE_NAME=docentetuc-private-prod`, `IMPORT_DATABASE_ID=01a2452c-0001-7f7d-b98b-1f14f978b606`, secretos Turso/News presentes; sin D1 binding, sin rutas, sin crons.
- Prueba HTTP de solo lectura sin secreto: `GET /api/internal/import-identity?source=news` → `401`; `POST /api/internal/news-discovery` con Bearer inválido → `401 {"error":"UNAUTHORIZED"}`. El Worker está arriba y la autenticación falla cerrada.
- `docentetuc` web activo: deployment `4dcabd82…` → versión `d7b8e824…` (`2026-12-15T22:16:05Z` versión, `22:25:13Z` deployment = 19:16/19:25 ART); `DOCENTETUC_MAINTENANCE_MODE=false`, `PUBLIC_APP_BACKEND=turso`, `PUBLIC_NEWS_BACKEND=turso`, `PUBLIC_APP_CACHE_ENABLED=false`, `TURSO_OUTBOX_SYNC_ENABLED=false`, `TURSO_PRODUCTION_ENABLED=true`, `GITHUB_AUTOMATION_TOKEN` presente, cron `*/5 * * * *`, binding D1 legado `DB`.
- `docentetuc-outbox-1-2` activo: deployment `5abadf3d…`, versión `71753a95…`, `2026-12-12T21:48:02Z`; `TURSO_OUTBOX_SYNC_ENABLED=true`, `DOCENTETUC_MAINTENANCE_MODE=false`, cron `*/10 * * * *`; sin eventos nuevos que proyectar porque no hubo escrituras de Noticias posteriores al 15/12 08:57Z.
- **Conclusión de compuertas:** modo mantenimiento está desactivado en web y News; el lease y la identidad están configurados; el bloqueo no es de autenticación, mantenimiento, Worker ni base.

### 2.4 Disponibilidad de fuentes originales y noticias nuevas

Consulta de solo lectura a los 5 feeds con `NODE_EXTRA_CA_CERTS` del certificado público de la rama por defecto, `2026-12-16T13:36:32Z` (10:36 ART): **5/5 OK, completo**.

| Fuente | Estado | Última nota en fuente (UTC) | Última nota en fuente (ART) | Detalle |
|---|---|---|---|---|
| Ministerio de Educación de Tucumán | OK | 2026-12-15T16:03:49Z | 15/12 13:03:49 | «Educación reconoció a estudiantes de gestión privada por sus logros académicos» (20 dentro de ventana) |
| ATEP Tucumán | OK, obsoleta | 2023-11-05T00:15:00Z | 04/11/2023 21:15 | Sin notas recientes (1137 días) |
| INFoD / AulaS-TIC | OK | 2026-11-16T15:02:03Z | 16/11/2026 12:02:03 | 2 notas en ventana; sin novedad posterior al último éxito |
| CTERA | OK | 2026-12-15T19:25:25Z | 15/12 16:25:25 | «LA JUSTICIA FALLÓ A FAVOR DE CTERA Y RATIFICÓ LA VIGENCIA DE LA PARITARIA NACIONAL DOCENTE» (10 en ventana) |
| Comunicación Tucumán | OK | 2026-12-15T12:00:00Z | 15/12 09:00:00 | «Educación reconoció estudiantes de gestión privada por sus logros académicos» (15 en ventana) |

**5 notas nuevas posteriores al último éxito del importador (todas del 15/12):**
1. CTERA `19:25:25Z` (16:25 ART) — paritaria nacional docente.
2. Ministerio `16:03:49Z` (13:03 ART) — estudiantes de gestión privada.
3. CTERA `15:27:36Z` (12:27 ART) — Argentina plurinacional.
4. Ministerio `15:08:10Z` (12:08 ART) — Plan Provincial de Respuesta al Cambio Climático.
5. Comunicación Tucumán `12:00:00Z` (09:00 ART) — estudiantes de gestión privada.

### 2.5 Importación, deduplicación, almacenamiento, publicación y caché

- **Importación/procesamiento:** `scripts/news-via-receiver.mjs` colecta en Node, valida feed/host/fechas/ventana de 45 días, usa hashes SHA-256 de URL/fingerprint y máximo 5 candidatas por corrida; el gateway exige Bearer, identidad Turso exacta y lease de 60–600 s; el ledger Git usa CAS y marca `confirmed` por hash. No hay indicios de fallo de deduplicación ni de escritura: simplemente **no hubo corrida nueva que llegara al gateway**.
- **Almacenamiento/publicación:** la importación escribe en Turso privado (`news_items`, `news_sources`, `news_events`); con `auto_publish_enabled=1` (según auditoría Admin 3.0 del 15/12; el Worker consulta `news_automation_control`) las nuevas candidatas elegibles se publican con la política `news-auto-v1`. El outbox cada 10 min proyecta `news_item`, `news_source` y `news_sync_status` a Turso público. La API pública lee Turso público con `PUBLIC_NEWS_BACKEND=turso`.
- **Caché:** `/api/news` responde `200` con `Cache-Control: no-store`; `public/sw.js` (`docentetuc-v12`) excluye `/api/` de su caché; el frontend usa `fetch(..., { cache: "no-store" })`. La API pública devuelve el mismo `lastSuccessfulAt` viejo y no hay caché HTTP de por medio (`CF-Cache-Status` ausente/no-store). **La caché no es la causa.**
- **Diferencia almacenado vs visible:** la API pública muestra 13+ publicadas (página 0: 12 ítems; página 1: 12 más; `latest=1`/`home=1`: 3 ítems), con la más reciente `2026-12-14T18:05:49Z` (15:05 ART) «Educación firmó una alianza internacional con la Fundación Marcelino Muñoz» (Ministerio). Inicio (`/api/news?home=1` y `HomeLatestNews` con `latest=1`) y la sección Noticias (`/api/news?page=0`) coinciden en la última visible. `news_sync_status` público sigue en `lastSuccessfulAt=2026-12-15T08:57:23.638Z`, `status=success`, `pendingCandidates=0`. No se pudo leer Turso privado directamente sin credencial; la verificación de posibles `candidate` privados queda incluida en el plan de recuperación autorizado (no bloquea la causa principal).

### 2.6 Etapa exacta de interrupción y causa raíz

| Etapa | Estado | Evidencia |
|---|---|---|
| Disparador GitHub Actions | **Interrumpido** | Manual `49692152534` `waiting` por entorno `news-production`; programado `49724789791` `pending`/0 jobs por grupo de concurrencia del workflow; último éxito 2026-12-15T08:57:23Z |
| Recolección de fuentes | No ejecutada para las nuevas | Fuentes 5/5 OK con 5 notas nuevas posteriores al último éxito |
| Gateway/lease/Worker | OK | HTTP 401 sin credencial; bindings activos; mantenimiento off |
| Importación/dedup/almacenamiento | OK en el último éxito; sin ejecución nueva | Ledger sano: `halted=false`, `owner=null`, `inFlight=null`, `pending=0`, `confirmed=73` |
| Outbox/API pública | OK | Outbox activo cada 10 min; API `no-store`; sin eventos nuevos |
| Frontend/SW | OK | Sin caché de `/api/`; UI muestra el mismo estado que la API |

**Causa raíz primaria:** el workflow de Noticias quedó bloqueado antes de ejecutar la importación por (a) un despacho manual esperando aprobación de entorno que retiene el grupo de concurrencia único a nivel workflow y (b) la falta de aprobación/cancelación de ese run; el run programado queda pendiente detrás. **Causa contribuyente:** no existe programación a los minutos 20 y 45; solo dos ejecuciones diarias a las :47 UTC con retrasos/omisiones del scheduler de GitHub, y un despliegue web no dispara la importación. **Defecto de código asociado:** el `concurrency` a nivel workflow no separa eventos, permitiendo que un manual en revisión bloquee a los programados.

### 2.7 Correcciones en la candidata para Noticias

- `.github/workflows/news-discovery.yml`:
  - `concurrency.group: daily-public-source-writes-${{ github.event_name }}` y `cancel-in-progress: false`: los programados y manuales se serializan por separado; el lease del gateway y el CAS del ledger siguen impidiendo escrituras simultáneas. Se conservan todas las variables, aprobaciones, entornos y `dry_run`.
  - `NODE_EXTRA_CA_CERTS` apuntando a `config/zerossl-rsa-dv-ssl-ca-2.pem` en canary y production (igual que la rama por defecto ya publicada).
- Se incorporan a la candidata `config/zerossl-rsa-dv-ssl-ca-2.pem` y `config/README-zerossl-ca.md` desde el commit `705c175` de la rama por defecto para que el workflow local sea consistente; se agrega excepción en `.gitignore` para el certificado público.
- Prueba actualizada en `scripts/news-production-isolation.test.mjs` (grupo por evento y `NODE_EXTRA_CA_CERTS`).
- No se cambió el cron (`47 11,23`), no se amplió consumo, no se habilitaron crons restringidos, no se tocaron otros importadores.

---

## 3. Evidencia operativa: comparación de últimas noticias y ejecuciones

| Punto del circuito | Valor / última nota | UTC | Tucumán (ART) |
|---|---|---|---|
| Fuente Ministerio | «Educación reconoció a estudiantes de gestión privada…» | 2026-12-15T16:03:49Z | 15/12 13:03:49 |
| Fuente ATEP | «…» (archivo 2023) | 2023-11-05T00:15:00Z | 04/11/2023 21:15:00 |
| Fuente INFoD | última publicación de feed | 2026-11-16T15:02:03Z | 16/11/2026 12:02:03 |
| Fuente CTERA | «LA JUSTICIA FALLÓ A FAVOR DE CTERA…» | 2026-12-15T19:25:25Z | 15/12 16:25:25 |
| Fuente Comunicación Tucumán | «Educación reconoció estudiantes de gestión privada…» | 2026-12-15T12:00:00Z | 15/12 09:00:00 |
| Última detectada por importador (último éxito) | Ministerio «Educación firmó una alianza internacional…» | 2026-12-14T18:05:49Z | 14/12 15:05:49 |
| Última almacenada / publicada en API | Ministerio «Educación firmó una alianza internacional…» | 2026-12-14T18:05:49Z | 14/12 15:05:49 |
| Última visible en Inicio (`home=1`/`latest=1`) | Ministerio «Educación firmó una alianza internacional…» | 2026-12-14T18:05:49Z | 14/12 15:05:49 |
| Última visible en Noticias (`page=0`) | Ministerio «Educación firmó una alianza internacional…» | 2026-12-14T18:05:49Z | 14/12 15:05:49 |
| Última ejecución automática exitosa | run `49502518125` | 2026-12-15T08:57:23Z (éxito) / 08:57:16Z inicio | 15/12 05:57:23 / 05:57:16 |
| Última ejecución manual exitosa | run `49380714473` | 2026-12-14T20:06:36Z inicio / 20:08:56Z fin | 14/12 17:06:36 / 17:08:56 |
| Ejecución manual pendiente | run `49692152534` (`waiting`) | 2026-12-16T01:22:27Z | 15/12 22:22:27 |
| Ejecución programada pendiente/bloqueada | run `49724789791` (`pending`, 0 jobs) | 2026-12-16T05:14:39Z | 16/12 02:14:39 |
| Próxima ejecución programada nominal | cron `47 11,23 * * *` | 2026-12-16T23:47:00Z (luego 2026-12-17T11:47:00Z) | 16/12 20:47:00 (luego 17/12 08:47:00) |
| Notas pendientes de detectar | 5 notas nuevas (2 CTERA, 2 Ministerio, 1 ComTucumán) | posteriores a 2026-12-15T08:57:23Z | posteriores a 15/12 05:57:23 |

---

## 4. Plan de recuperación controlada de Noticias (requiere aprobación explícita; NO ejecutado)

1. **Aprobación previa:** confirmar autorización para (a) intervenir el run manual pendiente y (b) desplegar la candidata web y, si corresponde, el cambio de workflow en la rama por defecto. No ejecutar nada de esto sin aprobación.
2. **Preflight de solo lectura:** verificar que no haya otro importador activo (`daily-production-sources`, Juntas), revisar lease `import_gate_lease` en Turso privado (debe estar libre o vencido), ledger `generation=257`, `halted=false`, `inFlight=null`, `pending=0`, y las 5 notas siguen presentes en las fuentes.
3. **Desbloquear el circuito (una sola acción aprobada):** cancelar el run manual `49692152534` que espera revisión (o aprobarlo solo si el mantenedor confirma que quería ejecutarlo con `dry_run=false` y parámetros production). Al liberarse el grupo, el run programado pendiente `49724789791` debería iniciar; si no inicia o GitHub lo descarta, despachar **un** run manual controlado `workflow_dispatch` con `target=production`, `dry_run=false` y aprobar el entorno `news-production`.
4. **Un solo escritor:** no lanzar dos importaciones simultáneas; esperar cierre del lease y del run. El gateway rechaza concurrencia (`GATE_BUSY`) y el ledger tiene CAS.
5. **Recuperación sin duplicados:** una corrida procesa hasta 5 candidatas; las 5 nuevas entran en un único lote. Los IDs son determinísticos por feed+URL y los hashes/fingerprints se confirman en el ledger; repetir la misma corrida es idempotente y no crea duplicados. No se fabrican noticias ni fechas; no se borran publicaciones existentes.
6. **Verificación posterior:**
   - Run `success`; JSON final `status=OK`, 5 fuentes OK, `created=5` (o `unchanged/updated` si alguna cambió), `pending=0`, `published` coherente con la política de auto-publicación.
   - Ledger `daily-state-production-news` con `lastSuccessAt` nuevo, `pending=0`, `halted=false`, `generation` incrementada.
   - `news_sync_status` privado y luego público (outbox cada 10 min) actualizados.
   - `/api/news?latest=1`, `/api/news?home=1` y `/api/news?page=0` muestran las nuevas notas con fecha de fuente, sin duplicados por URL/ID; revisar Inicio, carrusel y sección Noticias.
   - Si `auto_publish_enabled=1` no publicara alguna candidata por política (p. ej. fuente gremial sin término educativo), quedará como `candidate` editorial para revisión manual; no forzar publicación ni alterar fechas.
7. **Plan de validación de próximas ejecuciones automáticas:**
   - Verificar el próximo run programado nominal (2026-12-16T23:47Z / 20:47 ART y 2026-12-17T11:47Z / 08:47 ART) o el pendiente cuando se libere; confirmar que ya no lo bloquea un manual en espera.
   - Comprobar que el workflow usa el grupo por evento (si se aprueba el cambio en la rama por defecto) y que un `waiting` manual no deja un programado en `pending` sin jobs.
   - Revisar `status=success`, última nota detectada vs fuente, última visible en API/UI y tiempos UTC/ART. Si GitHub retrasa/omite el schedule (comportamiento observado), documentar y usar únicamente despacho manual autorizado; no aumentar crons ni desactivar controles.

## 5. Rollback

- **Web:** la candidata no se desplegó. Si se promociona y hubiera regresión, volver a la versión activa previa `d7b8e824-bf15-46cf-b904-2a0daa704d4c@100` (deployment `4dcabd82-2e3d-4656-a381-dd5913d4b95a`); no requiere migraciones ni cambios de datos.
- **Workflow de Noticias:** revertir el commit del cambio de `concurrency`/`NODE_EXTRA_CA_CERTS` en la rama por defecto; no afecta datos. Los runs ya completados no se deshacen.
- **Datos de Noticias:** no hay borrado ni migración planificada. Si una importación quedara ambigua, el ledger queda `halted`/`inFlight` y el lease expira (60–600 s); revisar antes de reintentar. Cualquier retiro editorial de una nota importada debe hacerse por la vía editorial existente con auditoría, no borrando filas directamente.

## 6. Decisión GO / NO-GO

- **GO para revisión de la candidata local y sus pruebas:** sí. Build, TypeScript, ESLint focalizado, pruebas focalizadas (25/25) y capturas desktop/móvil/claro/oscuro OK. Suite completa: 976/982; los 6 fallos son ajenos a estos cambios (3 `EPERM` de limpieza de temporales en Windows en `admin-operations-turso`, 1 `background-legibility` preexistente por valores CSS globales, 2 `production-release-guard` por `WORKTREE_DIRTY` en candidata sin commit).
- **NO-GO para publicar la candidata web o integrar el workflow en la rama principal todavía:** requieren aprobación separada. La recuperación de Noticias ya fue autorizada y ejecutada (sección 7). Mantener todas las compuertas, variables, secretos, crons actuales y presupuesto USD 0.

## 7. Cierre operativo autorizado — 2026-12-16 (UTC/ART)

- **Preflight (13:57 UTC / 10:57 ART):** run manual `49692152534` seguía `waiting` con 0 pasos; run programado `49724789791` seguía `pending` con 0 jobs; ledger `generation=257`, `owner=null`, `inFlight=null`, `halted=false`, `pending=0`, `confirmed=73`; mantenimiento `false` en web/News/outbox; News y outbox operativos. D1 legado `docentetuc-db`: `read_queries_24h=0`, `write_queries_24h=0`, `rows_read_24h=0`, `rows_written_24h=0`.
- **Acción:** se canceló `49692152534` a las `13:57:21Z` (10:57:21 ART) sin operaciones previas. Inmediatamente el run programado `49724789791` pasó de `pending` a `queued`/`in_progress` y terminó `success` a las `13:58:19Z` (10:58:19 ART).
- **Resultado del run:** `source=news`, `examined=45`, `processed=5`, `pending=0`, `completed=true`, `created=5`, `updated=0`, `unchanged=0`, `published=5`, `status=OK`; 5/5 fuentes OK (Ministerio, ATEP, INFoD, CTERA, Comunicación Tucumán). `lastSuccessAt=2026-12-16T13:57:29.376Z` (10:57:29 ART).
- **Ledger posterior:** SHA `43a29438a3a830f56a863470cff24f5eebd45bcc`, `generation=274`, `owner=null`, `inFlight=null`, `halted=false`, `pending=0`, `confirmed=78`, `queue=0`.
- **Noticias recuperadas (5, publicadas):**
  1. `03441346-6947-59b2-a029-c148f4ab3c45` — CTERA — «LA JUSTICIA FALLÓ A FAVOR DE CTERA Y RATIFICÓ LA VIGENCIA DE LA PARITARIA NACIONAL DOCENTE» — 2026-12-15T19:25:25Z (16:25:25 ART).
  2. `2cfd440c-d51b-568b-ab40-9b12a8bf05c8` — Ministerio — «Educación reconoció a estudiantes de gestión privada por sus logros académicos» — 2026-12-15T16:03:49Z (13:03:49 ART).
  3. `08b0ccb4-2fac-5787-a02d-8af543b8299a` — CTERA — «HACIA LA CONSTRUCCIÓN DE UNA ARGENTINA PLURINACIONAL» — 2026-12-15T15:27:36Z (12:27:36 ART).
  4. `f25d9f06-6997-50e6-a53e-d264beb7a020` — Ministerio — «Educación participa del Plan Provincial de Respuesta al Cambio Climático» — 2026-12-15T15:08:10Z (12:08:10 ART).
  5. `460d4ac2-c2e8-5f0f-a76f-864c9a808da8` — Comunicación Tucumán — «Educación reconoció estudiantes de gestión privada por sus logros académicos» — 2026-12-15T12:00:00Z (09:00:00 ART).
- **Proyección pública/outbox:** la API pública `/api/news` mostró `lastSuccessfulAt=2026-12-16T13:57:29.376Z`, `status=success`, `pendingCandidates=0` a las `14:00:54Z` (11:00:54 ART). `home=1` y `page=0` contienen las 5 notas; en todas las páginas (42 ítems) hay 5/5 esperadas, 0 IDs duplicados y 0 URLs duplicadas. `/api/news` sigue `Cache-Control: no-store`.
- **UI productiva verificada con navegador (solo lectura):** Inicio y sección Noticias muestran las 5 notas nuevas y «Última actualización exitosa: 16 de diciembre de 2026 a las 10:57 a. m.». Sin errores de página.
- **D1 posterior (14:01:10Z / 11:01:10 ART):** sin cambios: `0` consultas/lecturas/escrituras en 24 h; la importación News usa Turso privado y no tocó D1.
- **Sin despliegues ni cambios de configuración:** web activa sigue en `d7b8e824…`/`4dcabd82…`; no se modificaron secretos, variables, crons ni otros importadores.
- **Concurrencia definitiva en candidata:** grupo por evento (`daily-public-source-writes-${{ github.event_name }}`), `cancel-in-progress: false`, `queue: max` (conserva pendientes legítimos) y cadena TLS del Ministerio; lease + CAS siguen impidiendo escrituras concurrentes/duplicadas entre manual y programado. Los demás importadores conservan `daily-production-source-writes`.
