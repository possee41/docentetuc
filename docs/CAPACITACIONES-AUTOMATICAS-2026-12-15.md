# Capacitaciones automáticas INFoD, CeNET y FDCI — candidata definitiva y activación progresiva

**Fecha:** 2026-12-15 (UTC-3)  
**Ámbito:** Windows, repositorio `C:\Users\joaquin\Documents\Codex\DocenteTuc-1.3-build`, rama `feat/docentetuc-1.3-experience` sobre `a89fce9`.  
**Estado:** **candidata definitiva consolidada para revisión; NO activada en producción.** No se desplegó ningún Worker, no se modificaron variables, secretos, entornos, workflows remotos, bases D1/Turso ni datos; no se despachó ninguna sincronización ni bootstrap productivo. Costo: **USD 0**.

## Decisión GO / NO-GO

- **GO** para consolidar la candidata en la rama de trabajo y preparar la validación controlada.
- **GO condicionado** para ejecutar **una sola corrida manual controlada** de FDCI, únicamente con aprobación específica del propietario, ventana finita ≤24 h, observación de CPU/consumo por el titular y rollback listo. No habilita cron.
- **NO-GO para habilitar el cron permanente/autónomo de FDCI en este momento.** El seguimiento externo de CPU no es suficiente para mantener automáticamente el límite de seguridad: el gateway activo no tiene Workers Logs/Invocation Logs persistentes configurados (`observability` vacío, `logpush=false`, cero tail consumers), GitHub Actions no dispone de lector de CPU individual y `wrangler tail` no recupera historial ni garantiza `cpuTimeMs`. El workflow exige además `FDCI_CPU_TRACKING_VERIFIED=true` para cualquier ejecución programada, variable que debe permanecer en `false` hasta resolver y verificar la limitación.
- **NO-GO** para modo standing/permanente en el gateway: la candidata solo admite ventana finita de hasta 24 h; `not_after=NULL`, vencida o mayor a 24 h se rechazan antes de otorgar cualquier concesión, incluso si existiera un flag legado de modo permanente.
- **No ejecutado por falta de aprobación específica:** bootstrap productivo, cron permanente, creación de entorno/secreto, despliegue/promoción del gateway, escritura en `fdci_automation_control`, cambios en Turso/D1 o despliegue del Worker web.

## 1. Resumen de la solución

1. **INFoD y CeNET se conservan sin modificaciones.** Ya funcionan autónomamente en la rama por defecto `fix/navigation-community-1.1`: workflow `Production daily sources` (`daily-production-sources.yml`), variables `DAILY_PRODUCTION_INFD_ENABLED=true` y `DAILY_PRODUCTION_CENET_ENABLED=true`, aprobación inmutable `7a55f2a3926c16a9143326b9d692ef1002c1d1fb` y entornos `production-infd` / `production-cenet` restringidos a la rama por defecto.
2. **FDCI estaba deshabilitada por seis capas acumuladas:** workflow manual sin cron y con entorno `fdci-pilot` con aprobación obligatoria; `FDCI_AUTOMATION_ENABLED=false`; ausencia de entorno `fdci-automation` y secreto `FDCI_AUTOMATION_SECRET`; gateway `docentetuc-import-1-2` sin fachada automática habilitada; control privado `HALTED`; y runner con ventana finita y CPU individual no disponible en GitHub Actions.
3. **Reactivación progresiva preparada:** workflow `.github/workflows/fdci-automation.yml` con **dos oportunidades diarias** (`17 11,23 * * *` = 08:17 y 20:17 en Tucumán), **schedule comentado** hasta aprobación, `workflow_dispatch` solo para el propietario, freno de historial fail-closed, bootstrap explícito y recuperación por ID exacto. La autorización del gateway es **finita, máximo 24 h**, sin modo permanente.
4. **Control manual administrativo acotado:** la tarjeta FDCI en Administración muestra seguimiento real y permite despachar el workflow canónico con confirmación, idempotencia, auditoría, bloqueo de concurrencia y ejecución acotada (máx. 2 publicaciones/comisiones, 6 solicitudes oficiales, pausa 400 ms, concesión 600 s). SIME y Juntas siguen bloqueadas. En vista previa local FDCI no se simula; sin `GITHUB_AUTOMATION_TOKEN` queda deshabilitado con motivo.
5. **Criterios públicos de publicación unificados:** `lib/training-publication.ts` aplicado al catálogo público (D1/Turso), búsqueda, ficha y recomendaciones. Excluye retirados/tombstones, sintéticos/preview/catalogOnly, fuentes no canónicas, URLs no HTTPS, alias y FDCI sin apertura futura confirmada. En la interfaz, **Todas** muestra vigentes y **Finalizadas** conserva el historial; no se borra ningún registro.
6. **Turso y cuotas preservadas:** sin Workers, cron de Cloudflare, servicios ni migraciones nuevas. Se reutilizan gateway, recepción, presupuesto `checkTursoFreeResourceBudget` y planes gratuitos. El máximo lógico previsto es **2 corridas/día × 2 publicaciones × 6 solicitudes** (estimación superior; GitHub puede omitir o demorar oportunidades). No se agregaron escrituras a `sync_state` (comportamiento del piloto FDCI).

## 2. Verificación real de INFoD y CeNET (solo lectura)

Evidencia: `preflight-github.json` y logs de ejecuciones 49488790684 / 49492245816.

- **Rama por defecto:** `fix/navigation-community-1.1`, HEAD `1f58fcf8a29ac69fdfb690b34d4f1752402fa897`.
- **Workflow activo:** `Production daily sources` (ID 411041342).
- **Crons UTC:** `7 9 * * *` (SIME), `7 10 * * *` (INFoD), `37 10 * * *` (CeNET) → 06:07, 07:07 y 07:37 en Tucumán (horario nominal; GitHub no garantiza puntualidad).
- **Variables:** `DAILY_PRODUCTION_ENABLED=true`, `DAILY_PRODUCTION_APPROVED=true`, `DAILY_PRODUCTION_INFD_ENABLED=true`, `DAILY_PRODUCTION_CENET_ENABLED=true`, SHA aprobado `7a55f2a3926c16a9143326b9d692ef1002c1d1fb`. `D1_TURSO_MIGRATION_FREEZE=true`; la rama por defecto ya usa Turso privado/propietario público vía `docentetuc-sources-1-2`.
- **Entornos:** `production-infd` y `production-cenet` con `branch_policy` sobre `fix/navigation-community-1.1`; secreto `IMPORT_SECRET` presente (solo nombre verificado).
- **INFoD, corrida 49488790684:** `schedule`, `success`, inicio `2026-12-15T07:31:49Z`; resultado `{"source":"infd","examined":65,"processed":0,"pending":0,"completed":true,"created":0,"updated":0,"unchanged":0}`.
- **CeNET, corrida 49492245816:** `schedule`, `success`, inicio `2026-12-15T07:54:31Z`; sonda CeNET `HTTP 200`; resultado `{"source":"cenet","examined":44,"processed":0,"pending":0,"completed":true,"created":0,"updated":0,"unchanged":0}`.
- Se observó una diferencia entre hora nominal y hora real de ejecución de GitHub. La cadencia diaria y ambos resultados son correctos; **no se modificó INFoD ni CeNET**.
- SIME tuvo una falla separada el 2026-12-15 (`49479719240`, HTTP 503), fuera de alcance; no se tocó SIME ni se ejecutó recuperación.

## 3. Restricciones reales que mantenían FDCI deshabilitada

Evidencia: `preflight-github.json`, `preflight-workers.json`, ejecuciones FDCI 49000947433 / 48999377507 y `cpu-observability-check.json`.

| Capa | Estado real verificado (solo lectura) | Efecto |
|---|---|---|
| Workflow manual `fdci-gateway-import.yml` (ID 403680617) | Solo `workflow_dispatch`; schedule comentado; entorno `fdci-pilot` con `required_reviewers` (`possee41`) y rama `fix/navigation-community-1.1`; `FDCI_IMPORT_REF=FDCI_IMPORT_APPROVED_SHA=7a55f2a...`; secreto `FDCI_IMPORT_SECRET` presente; sin inputs | No existe ejecución desatendida; cada corrida manual requiere aprobación humana |
| Variable de repositorio | `FDCI_AUTOMATION_ENABLED=false`, `FDCI_WORKFLOW_ENABLED=true` | El job automático no habilitaría aunque existiera |
| Entorno/secreto automático | No existe entorno `fdci-automation`; no existe `FDCI_AUTOMATION_SECRET` en repositorio, entornos ni Worker | La fachada automática no puede autenticar |
| Gateway activo `docentetuc-import-1-2` | Deployment `0ede3130-6d0e-48d4-bc35-b4ff109dee23`, versión `8ba05098-ae4b-4655-81c6-921cac3d0ed8`; `FDCI_EXTERNAL_ENABLED=true`, `IMPORT_GATEWAY_LEASE_REQUIRED=true`, `IMPORT_GATE_ENABLED=false`, fuente permitida `fdci`, propietario público `Capacitación Docente`; **sin** `FDCI_AUTOMATION_ENABLED` ni `FDCI_AUTOMATION_SECRET`; settings API: `observability` vacío/null, `logpush=false`, `tail_consumers=0` | `/api/internal/fdci-automation/*` responde 503 `AUTOMATION_DISABLED`; solo funciona la ruta manual con concesión; no hay Invocation Logs persistentes configurados |
| Control privado FDCI | `fdci_automation_control.status=HALTED`; checkpoint revisión 4 / ciclo 2 `OK` (2026-11-01); cola 0; última corrida manual 49000947433 `success`, `empty=true`, 0 cambios, 2 solicitudes, `closed=true`, cursor conservado; corrida previa 48999377507 `failure` | Bloquea nuevas concesiones hasta reautorización explícita; el historial y cursor deben conservarse |
| Runner automático | `scripts/fdci-automation.mjs` no existía en el SHA aprobado `7a55f2a` de la rama por defecto; exige ventana finita ≤24 h y muestras CPU individuales completas (≤7 ms) que GitHub Actions no puede leer con los permisos actuales; sin ellas suspende con `CPU_EVIDENCE_UNAVAILABLE` | No permite ejecución desatendida continua sin adaptar gateway/runner y sin resolver CPU |
| Catálogo público | `/api/public-app/trainings` devolvía 386 filas: INFoD 66, CeNET 50 (6 retiradas), FDCI 270 (7 retiradas); sin filtro servidor de tombstones/preview/FDCI | Podían mostrarse o exponerse registros que no cumplen los criterios vigentes |

La prueba manual FDCI 49000947433 confirma que la ruta manual existente sigue siendo funcional y segura: `status=OK`, `discovered=0`, `examined=0`, `created=0`, `closed=true`, sin escrituras. No se repitió ni se ejecutó ninguna corrida nueva.

## 4. Cambios de la candidata definitiva

### 4.1 Criterios públicos de publicación
- Nuevo `lib/training-publication.ts`:
  - `isPublicTrainingRecord`: solo `kind=capacitacion`, fuentes canónicas (`Capacitación Docente`, `INFoD / AulaS-TIC`, `CeNET / INET`), `removed_at` vacío, sin `REMOVED_FROM_SOURCE`/“desaparecida del origen”, sin `preview`/`catalogOnly`, sin ID sintético FDCI conocido, URL oficial HTTPS válida.
  - `isCurrentPublicTraining`: agrega para FDCI la regla vigente `isFdciUpcomingOpening` (comisión con `dateStatus=confirmed`, `preinscripcionFechaConfirmada=true`, apertura futura y cierre/curso vigentes).
  - `TRAINING_PUBLICATION_ELIGIBILITY_SQL`: condición SQL equivalente para D1/Turso.
- Aplicado en `lib/public-app.ts`, `lib/turso-public-catalog.ts`, `lib/publication-search.ts` + `app/api/search/route.ts`, `lib/personalized-catalog.ts` y `app/docente-app.tsx`.
- En la interfaz, **Todas** y filtros generales muestran solo vigentes/no terminales; **Finalizadas** conserva el historial cerrado/finalizado; Inicio exige el criterio público. Los registros históricos/retirados no se eliminan de la base ni del historial administrativo.
- Pruebas: `lib/training-publication.test.ts`, `lib/public-app.test.ts`, `lib/publication-search.test.ts`, `lib/app-publications-query.test.ts`, `lib/personalized-catalog.test.ts`.

### 4.2 Automatización FDCI preparada (progresiva, sin modo permanente)
- **Workflow candidato** `.github/workflows/fdci-automation.yml`:
  - Schedule previsto: `17 11,23 * * *` (**dos veces al día**: 08:17 y 20:17 Tucumán), **comentado** hasta la activación aprobada; evita corridas omitidas que bloqueen el freno de historial.
  - `workflow_dispatch` restringido a `github.actor_id == '296786704'`; el schedule además exige `FDCI_CPU_TRACKING_VERIFIED == 'true'` (debe permanecer `false` hasta resolver la limitación de CPU).
  - `permissions: contents: read, actions: read`; `concurrency: fdci-import` compartido con el manual, `cancel-in-progress: false`; `environment: fdci-automation`; timeout 8 min (importe 5).
  - Verificación de destino productivo fijo (`docentetuc-import-1-2`, `docentetuc-private-prod`, ID `01a2452c-0001-7f7d-b98b-1f14f978b606`), checkout del SHA aprobado, verificación de `git rev-parse HEAD` y acciones fijadas por SHA completo.
  - Freno de historial fail-closed (`scripts/fdci-automation-history.mjs`) antes de entregar el secreto; bootstrap explícito `FDCI_AUTOMATION_BOOTSTRAP_SHA` y recuperación por ID exacto `FDCI_AUTOMATION_RECOVERY_RUN_ID`.
  - Paso `One bounded run; no retries`: `SYNC_SOURCE=fdci`, `FDCI_AUTOMATION_ENABLED=true`, `FDCI_SCOPE=active`, `FDCI_MAX_PUBLICATIONS=2`, `FDCI_MAX_REQUESTS=6`, `FDCI_PAUSE_MS=400`, `FDCI_DELTA_ENABLED=false` (modo incremental existente), `IMPORT_GATE_TTL_SECONDS=600`, `tee fdci-automation-result.json` y resumen seguro sin secretos.
  - `FDCI_CPU_OBSERVATION`: solo la corrida manual controlada puede usar `external_dashboard`; una corrida programada recibe `not_approved` y falla cerrada hasta resolver el lector de CPU. No se habilita el cron permanente.
- **Gateway** `workers/fdci-automation.mjs`:
  - Se mantiene únicamente la ventana finita: `not_before` alineado a slots de 2 h, `not_after` finito, duración ≤24 h, SHA aprobado y `now` dentro de la ventana. `not_after=NULL`, ventana vencida o >24 h se rechazan con 503 antes de abrir concesión, aún con un flag legado `FDCI_AUTOMATION_STANDING_MODE`.
  - Conserva `FDCI_AUTOMATION_ENABLED`, turno único por slot de 2 h, propietario, concesión ≤600 s, cupo de 2 publicaciones, `HALTED` persistente y auditoría de cierre.
- **Runner** `scripts/fdci-automation.mjs`:
  - `FDCI_CPU_OBSERVATION=external_dashboard` permite completar solo una corrida manual controlada sin lector CPU en Actions, marcando `cpuEvidence.complete=false`, `mode=external_dashboard`. El comportamiento por defecto sigue fail-closed (`CPU_EVIDENCE_UNAVAILABLE`).
  - No se considera resuelta la observación CPU para ejecución permanente (ver sección 7).
- **Procesamiento existente reutilizado:** `runGatewayImport` → `runIncrementalFdci` con checkpoint durable, cursor por comisión, `advance`/`finish`, `prepareFdciImports`, hash de contenido y receptor idempotente que solo escribe altas/cambios por ID y `content_hash` (reenvíos con mismo hash dan `rows_written=0`). Sin delta ni baja por ausencias.
- Actualizados `.github/fdci-automation.environment.example.json` y `.github/fdci-automation.workflow.yml.example`.
- Pruebas: `lib/workflow-safety.test.ts` y `scripts/fdci-automation.test.mjs` (rechazo de ventana NULL/vencida/>24 h, ventana finita operativa, observación CPU externa explícita, freno de schedule por variable de CPU).

### 4.3 Administración: seguimiento y control manual seguro
- `lib/automation-control.ts`:
  - FDCI despachable por `fdci-automation.yml`, inputs fijos `{}`, horario nominal `17 11,23 * * *` (08:17 y 20:17 Tucumán); confirmación que informa cupo y ventana finita máxima de 24 h.
  - `FdciAutomationTracking`: estado de control, último resultado, motivo de halt saneado, último lease, revisión/ciclo/estado/último ciclo completo del checkpoint y cola pendiente.
  - `manualState` mantiene FDCI deshabilitado en vista previa local y sin token; SIME y Juntas siguen bloqueadas. El despacho conserva validación canónica (`AUTOMATION_NOT_ALLOWED`), bloqueo por run activo, auditoría e idempotencia.
- `components/admin/admin-automations-section.tsx`: bloque **Seguimiento FDCI** con estado, checkpoint, cola, último lease y límites; botones manuales según estado real.
- `lib/admin-console.ts` + `lib/admin-operations.ts`: FDCI `active/operational` cuando control está `IDLE/RUNNING`; `HALTED` sigue deshabilitado manual. Diagnóstico específico y referencias actualizadas.
- `components/admin/admin-sections.tsx`: Capacitaciones muestra checkpoint, ciclo y cola FDCI y deriva al panel de Automatizaciones.
- Pruebas: `lib/automation-control.test.ts` (allowlist FDCI canónica, horario 08:17/20:17, tracking, despacho con URL/inputs fijos sin token), `lib/admin-console.test.ts` (FDCI habilitado operativo con checkpoint/cola).

## 5. Pruebas y verificación local ejecutadas

- **TypeScript:** `pnpm exec tsc --noEmit` OK.
- **ESLint focalizado:** 0 errores, 0 advertencias.
- **Build:** `pnpm build` OK (se detuvo temporalmente la vista previa local para liberar `dist`, se reconstruyó y se reinició en `http://127.0.0.1:8787/` → HTTP 200).
- **Suite focalizada administrativa/automatizaciones/catálogo/FDCI:** **118/118 OK** (`public-app`, `automation-control`, `training`, `fdci-openings`, `admin-console`, `admin-operations`, `workflow-safety`, `publication-search`, `app-publications-query`, `personalized-catalog`, `training-publication`, `fdci-automation`, `fdci-automation-history`, `recent-comunicados`, `ai-retrieval`).
- **Suite ampliada relacionada:** 103/106 OK; 3 fallos preexistentes/ajenos a esta candidata (inventarios D1 por `/api/weather` ya presente en `a89fce9` y frontera `esbuild` de `lib/news-discovery.ts` / `node:crypto`). No se tocaron para no ampliar el alcance.
- **Auditoría pública previa (solo lectura):** 386 capacitaciones; 13 retiradas (6 CeNET, 7 FDCI); FDCI con aperturas futuras confirmadas elegibles: 0 en el corte; la candidata filtra en servidor y cliente sin borrar datos.
- **Compatibilidad con producción actual (solo lectura):** Worker principal `docentetuc` activo `d7b8e824-bf15-46cf-b904-2a0daa704d4c` / deployment `4dcabd82-2e3d-4656-a381-dd5913d4b95a`, **30 bindings** incluyendo `GITHUB_AUTOMATION_TOKEN` (`secret_text`), etag `7a4b20c1...`; no se modificaron `wrangler.cloudflare.jsonc`, `config/production-release.json` ni bindings del Worker principal. Gateway `docentetuc-import-1-2` activo `8ba05098...` con Turso privado/público compatible; la candidata solo modifica la fachada automática y no cambia bindings ni datos. La candidata se consolidó en GitHub en la rama `feat/docentetuc-1.3-experience` (SHA registrado en evidencia), sin merge a la rama por defecto ni despliegue.
- **Evidencia:** `C:\Users\joaquin\Documents\Codex\DocenteTuc-1.3-evidence\2026-12-15-fdci-progressive-activation\` y `\2026-12-15-capacitaciones-automaticas\`.

## 6. Requisitos mínimos para configurar entorno y secreto FDCI (sin exponer credenciales)

No ejecutado. Solo debe realizarlo el propietario con aprobación específica:

1. **Entorno GitHub `fdci-automation`:**
   - `required_reviewers`: vacío (la ejecución automática no debe requerir aprobación por corrida; el control manual desde Administración conserva autenticación de administrador, confirmación, auditoría e idempotencia).
   - `deployment_branch_policy`: solo `fix/navigation-community-1.1`.
   - Variables de entorno (sin secretos): `IMPORT_GATEWAY_TARGET=production`, `IMPORT_GATEWAY_ORIGIN=https://docentetuc-import-1-2.possee41.workers.dev`, `IMPORT_GATEWAY_DATABASE_NAME=docentetuc-private-prod`, `IMPORT_GATEWAY_DATABASE_ID=01a2452c-0001-7f7d-b98b-1f14f978b606`, `IMPORT_GATEWAY_PRODUCTION_ENABLED=true`, `FDCI_AUTOMATION_APPROVED_SHA=<SHA_A_40_HEX>`, `FDCI_AUTOMATION_BOOTSTRAP_SHA=<SHA_A_40_HEX>` (solo primera corrida), `FDCI_AUTOMATION_RECOVERY_RUN_ID=""`.
2. **Variables de repositorio:** `FDCI_AUTOMATION_ENABLED=false` (se pondrá en `true` solo durante la ventana aprobada), `FDCI_CPU_TRACKING_VERIFIED=false` (debe seguir `false`; el schedule no corre hasta resolver CPU). Mantener `FDCI_WORKFLOW_ENABLED=true` sin tocar `fdci-pilot`.
3. **Secreto `FDCI_AUTOMATION_SECRET`:**
   - Valor nuevo, aleatorio, ≥32 caracteres con `[A-Za-z0-9_-]`, **distinto** de `FDCI_IMPORT_SECRET` y de cualquier token de GitHub.
   - Cargado únicamente en dos lugares: secreto del entorno GitHub `fdci-automation` y secreto `secret_text` del Worker `docentetuc-import-1-2` (nueva versión). Nunca en repo, variables, logs, chat, argumentos CLI ni archivos versionados. Borrar cualquier archivo temporal usado para cargarlo.
   - No requiere PAT ni permisos de contenido/Cloudflare para Actions: el job usa `github.token` con `contents: read` y `actions: read`.
4. **Gateway `docentetuc-import-1-2` (versión candidata sin tráfico hasta aprobación):** conservar `FDCI_EXTERNAL_ENABLED=true`, `IMPORT_GATE_ENABLED=false`, `IMPORT_GATE_LEASE_REQUIRED=true`, `IMPORT_GATE_ALLOWED_SOURCE=fdci`, bindings Turso y secretos existentes; agregar `FDCI_AUTOMATION_ENABLED=true` y `FDCI_AUTOMATION_SECRET`; **no** existe flag de modo permanente. Para la ventana controlada, agregar `observability`/Workers Logs con Invocation Logs y persistencia sampling 1 en la versión candidata para poder leer `cpuTimeMs` por invocación desde Dashboard; esto no estaba activo en la versión `8ba05098`.
5. **Worker principal `docentetuc`:** no requiere cambios. Deben permanecer sus **30 bindings actuales**, incluido `GITHUB_AUTOMATION_TOKEN` como `secret_text`; su valor no se expone ni se usa en el job automático FDCI.

## 7. Verificación del seguimiento externo de CPU — resultado

- Versión activa `docentetuc-import-1-2` (`8ba05098...`): settings API HTTP 200 con `observability` vacío/null, `logpush=false`, `tail_consumers=0`; no hay evidencia de Workers Logs/Invocation Logs persistentes activos.
- La sesión Wrangler OAuth tiene `workers_tail (read)` y permisos de escritura de Workers, pero no un lector automático de CPU por invocación en GitHub Actions; `wrangler tail` es en vivo, no recupera historial y no garantiza `cpuTimeMs`.
- Antecedentes del repositorio (`docs/1.2-fdci-cpu-observability-2026-11-03.md`, `docs/1.2-fdci-actions-fourth-integral-2026-11-03.md`): la consulta a Workers Observability/telemetría devolvió HTTP 403 con la credencial de la sesión; el ensayo delta histórico registró 8–9 ms de CPU individual (cerca del límite Free de 10 ms).
- **Conclusión:** la observación externa por Dashboard puede servir para inspección manual durante **una** corrida controlada si se habilita observabilidad en la versión candidata, pero **no es suficiente** como mecanismo automático para mantener los límites de seguridad en ejecución permanente. Debe resolverse antes de habilitar `FDCI_CPU_TRACKING_VERIFIED=true` y el cron: por ejemplo, habilitar y verificar Invocation Logs persistentes con lectura autorizada por el propietario y un procedimiento de captura/revisión acordado, o implementar un lector/control de CPU aceptado que no agregue credenciales de pago. Mientras tanto el cron permanece bloqueado y el runner programado falla cerrado.

## 8. Preparación de la primera ejecución controlada (no ejecutar sin aprobación específica)

### Fase 0 — Preflight y respaldo
1. Confirmar commit final revisado, árbol limpio (salvo cambio Android preservado), build/tests y diff sin archivos de producción ajenos.
2. Registrar rollback: gateway `docentetuc-import-1-2` → `8ba05098-ae4b-4655-81c6-921cac3d0ed8` / deployment `0ede3130-6d0e-48d4-bc35-b4ff109dee23`; web `docentetuc` → `d7b8e824-bf15-46cf-b904-2a0daa704d4c` / deployment `4dcabd82-2e3d-4656-a381-dd5913d4b95a` (reconfirmar antes de tocar).
3. Solo lectura: confirmar 30 bindings del Worker principal y `GITHUB_AUTOMATION_TOKEN`; `FDCI_AUTOMATION_ENABLED=false`, `FDCI_CPU_TRACKING_VERIFIED=false`; sin entorno `fdci-automation`; `fdci_automation_control.status=HALTED`; sin lease vigente; checkpoint revisión 4 / ciclo 2 / cola 0 (o estado real actual registrado); cuota Turso/Cloudflare/GitHub con margen y sobrecuotas desactivadas; sin corridas activas de FDCI/Juntas/daily sources.
4. Respaldo privado fuera del repo de `docentetuc-private-prod` antes de tocar la fila de control.

### Fase 1 — Publicar controles cerrados (sin tráfico ni bootstrap)
1. Aprobar y publicar en la rama por defecto la candidata con `fdci-automation.yml` **con schedule comentado**; registrar SHA completo `A`.
2. Crear entorno `fdci-automation`, variables y secreto según sección 6; mantener `FDCI_AUTOMATION_ENABLED=false` y `FDCI_CPU_TRACKING_VERIFIED=false`.
3. Subir una versión nueva de `docentetuc-import-1-2` sin tráfico con código candidato, flags de sección 6 y observabilidad habilitada para la ventana controlada; verificar bindings/etag y que el deployment activo siga siendo el anterior. **No promoverla todavía** sin aprobación específica.
4. Autorizar la fila de control en Turso privado (previa aprobación y respaldo) con ventana **finita de 24 h**: `not_before` alineado a slot de 2 h, `not_after=not_before+24 h`, `status='IDLE'`, `approved_sha=A`, `owner=''`, `grant_id=''`, `lease_until=NULL`, `publication_attempts=0`, `last_result=NULL`, `halt_reason=NULL`, condicionado a `WHERE id=1 AND status='HALTED'`; conservar checkpoint y cola sin cambios. Verificar en solo lectura.

### Fase 2 — Bootstrap manual controlado (una sola corrida)
1. Con aprobación específica, promover el gateway candidato y activar temporalmente `FDCI_AUTOMATION_ENABLED=true` en repositorio. **No** descomentar el schedule ni poner `FDCI_CPU_TRACKING_VERIFIED=true`.
2. Ejecutar **una** corrida manual de `fdci-automation.yml` desde GitHub con `possee41` (run_number 1, `FDCI_AUTOMATION_BOOTSTRAP_SHA=A`), con el propietario observando previamente Dashboard → Workers & Pages → `docentetuc-import-1-2` → Observability/Logs y la sesión de consumo Turso. Si no hay Invocation Logs persistidos/visibles, **detener** y no continuar.
3. Comprobaciones obligatorias de la corrida (registrar valores antes/después):
   - **Checkpoint:** recupera revisión/ciclo existentes (no los reinicia); muestra `cursor` originado en el estado previo y avance/cierre coherentes; una lista activa vacía no altera el último ciclo completo ni borra publicaciones (como en la corrida manual 49000947433).
   - **Incremental:** `FDCI_SCOPE=active`, `FDCI_DELTA_ENABLED=false`; examinados ≤2, `sourceRequests≤6`, `batches≤2`, sin barrido full ni borrados.
   - **Duplicados:** reenvío/repetición con mismo `content_hash` no incrementa filas (`rows_written=0`); IDs únicos y sin duplicados en cola/checkpoint.
   - **Integridad:** `PRAGMA integrity_check`/`foreign_key_check` sin errores, conteos de publicaciones previos/posteriores coherentes, registros `UNKNOWN`/6375/históricos preservados, sin cambios en SIME/Juntas/Noticias; catálogo público solo con registros que cumplen criterios y datos históricos conservados en Admin/Turso.
   - **Consumo real:** medir antes/después lectura/escritura Turso (API de consumo/plan gratuito) y Cloudflare (solicitudes, duración, CPU, errores/1102) + minutos GitHub; sin sobrecuotas ni cargos. Confirmar que el consumo guarda margen bajo el umbral del 75 % del presupuesto.
   - **Límites efectivos:** `publication_attempts≤2`, concesión única ≤600 s, un solo propietario, slot no reabrible, cierre confirmado, control `IDLE` o `HALTED` según resultado (nunca `RUNNING` colgado); si falla/ambigüedad, `HALTED` y cero reintentos ciegos.
   - **Administración:** el seguimiento muestra estado/checkpoint/cola/último lease y la ejecución en GitHub; probar una operación manual acotada con confirmación, misma clave de idempotencia devuelve el resultado sin duplicar ejecución, lock único impide operaciones simultáneas, auditoría e incidencia correctas; SIME/Juntas siguen bloqueadas y no se toca su seguridad.
   - **CPU:** exportar/revisar cada Invocation Log de la corrida (Worker, versión, ruta, HTTP, outcome, `cpuTimeMs`, `wallTimeMs`, truncamiento) y conciliar Ray ID/request ID. Si falta evidencia completa, `cpuTimeMs>7 ms` no aceptado por el propietario, hay 1102 o no se puede mantener la observación, **NO-GO** para cron y mantener/apagar con `FDCI_AUTOMATION_ENABLED=false`.
4. Al terminar la ventana de validación: volver `FDCI_AUTOMATION_ENABLED=false`, verificar control sin lease/concesiones vigentes, conservar checkpoint/cola/publicaciones y evidencia; si se requiere nueva corrida, crear nueva ventana finita explícita y reconocimiento del run previo si corresponde.

### Fase 3 — Habilitación permanente (actualmente NO-GO)
Solo después de resolver la limitación de CPU (sección 7), con Invocation Logs persistentes verificados o mecanismo aceptado, evidencia de la corrida controlada dentro de límites, presupuesto verificado y aprobación expresa:
1. Aprobar commit que descomente `# schedule:` / `cron: '17 11,23 * * *'` (dos diarias).
2. Actualizar procedimiento de ventanas finitas/reautorización o definir explícitamente el modo operativo continuo que se autorice; no existe hoy un standing mode implementado.
3. Recién entonces evaluar `FDCI_CPU_TRACKING_VERIFIED=true` con controles de apagado/recuperación/consumo comprobados. No aceptar autorización permanente sin esas comprobaciones.

### Rollback y apagado de emergencia
1. **Corte independiente de GitHub:** nueva versión del gateway `docentetuc-import-1-2` con `FDCI_AUTOMATION_ENABLED=false` o restaurar versión/deployment anterior `8ba05098...` / `0ede3130...`, manteniendo flags legacy cerrados y TTL como respaldo.
2. En GitHub: `FDCI_AUTOMATION_ENABLED=false`, `FDCI_CPU_TRACKING_VERIFIED=false`, mantener schedule comentado, cancelar solo la corrida activa si la hay; no tocar `fdci-pilot` ni el workflow manual.
3. En control privado, si se requiere cierre persistente: `UPDATE fdci_automation_control SET status='HALTED', halt_reason='OPERATOR_ROLLBACK' WHERE id=1` (sin borrar checkpoint, cola, publicaciones ni historial). Verificar 503 en fachada automática, sin lease vigente y sin corridas activas.
4. Rollback web si se hubiera desplegado: `wrangler versions deploy d7b8e824-bf15-46cf-b904-2a0daa704d4c@100 --config <config-solo-tráfico> --yes` (confirmar deployment/versión actuales antes). El rollback del gateway no borra publicaciones ya confirmadas; nunca repetir una escritura ambigua.

## 9. Archivos de la candidata

- Nuevos: `lib/training-publication.ts`, `lib/training-publication.test.ts`, `.github/workflows/fdci-automation.yml`, `docs/CAPACITACIONES-AUTOMATICAS-2026-12-15.md`.
- Modificados: `lib/public-app.ts`, `lib/turso-public-catalog.ts`, `lib/publication-search.ts`, `lib/personalized-catalog.ts`, `app/api/search/route.ts`, `app/docente-app.tsx`, `lib/automation-control.ts`, `lib/automation-control.test.ts`, `lib/admin-console.ts`, `lib/admin-console.test.ts`, `lib/admin-operations.ts`, `components/admin/admin-automations-section.tsx`, `components/admin/admin-sections.tsx`, `workers/fdci-automation.mjs`, `scripts/fdci-automation.mjs`, `scripts/fdci-automation.test.mjs`, `lib/workflow-safety.test.ts`, `lib/public-app.test.ts`, `lib/publication-search.test.ts`, `lib/app-publications-query.test.ts`, `lib/personalized-catalog.test.ts`, `lib/recent-comunicados.test.ts`, `.github/fdci-automation.environment.example.json`, `.github/fdci-automation.workflow.yml.example`.
- Preservado sin modificar por esta tarea: `android/app/build.gradle.kts` (cambio local preexistente; SHA-256 `B0FC662B...CE27A75E` idéntico a `DocenteTuc-1.3-build-preserved\build.gradle.kts.local-backup-20261215`); `C:\Users\joaquin\Documents\Codex\omniresponde8`; keystore original en `DocenteTuc-signing`.
