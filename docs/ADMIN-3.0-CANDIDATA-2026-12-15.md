# DocenteTuc Admin 1.0 — Tercera etapa: control de automatizaciones

**Estado:** candidata local en revisión. **No desplegada en producción.**
**Base:** candidata de la segunda etapa (`5a0c6b0`) sobre `feat/docentetuc-1.3-experience`.
**Commit candidata:** `f95f250` en `feat/docentetuc-1.3-experience`.
**Producción:** sin cambios, sin migraciones aplicadas, sin credenciales de producción usadas y sin modificar workflows de GitHub.

## 1. Capacidades de control de automatizaciones

### Sección Automatizaciones
Nueva sección **Automatizaciones** dentro del grupo **Operación** de la navegación existente, sin alterar el diseño aprobado, el Centro de incidencias ni las herramientas operativas previas.

Muestra seis automatizaciones reales:
- **Noticias · descubrimiento** (`news-discovery.yml`): horario nominal 08:47 y 20:47 (hora de Tucumán, UTC-3).
- **INFoD / AulaS-TIC**: 07:07 (Tucumán).
- **CeNET / INET**: 07:37 (Tucumán).
- **SIME · vacantes**: 06:07 (Tucumán).
- **Juntas · mantenimiento productivo**: 08:07 (Tucumán).
- **FDCI · Capacitación Docente**: sin horario automático activo (control detenido/HALTED).

Cada tarjeta informa:
- Horario programado y **próxima ejecución nominal** calculada en `America/Argentina/Tucuman`. Se aclara que las ejecuciones programadas de GitHub Actions pueden demorarse y que la próxima fecha es nominal.
- **Última ejecución** y su origen (base privada, sincronización registrada, ejecución local sintética o seguimiento de GitHub Actions), estado y resumen.
- **Contadores de resultado**: nuevos, actualizados, rechazados, duplicados y, cuando corresponde, publicados.
- **Operación en curso** con fase y barra de progreso; la sección se actualiza automáticamente cada 5 segundos mientras hay una operación activa.
- Alcance, limitaciones y expresión cron UTC en detalle desplegable.

### Sincronización manual autorizada
Nueva operación auditada `trigger_automation_sync` en `POST /api/admin/operations`.
- **Vista previa local (`AUTOMATION_EXECUTION_MODE=local_synthetic`)**: solo Noticias ejecuta una importación sintética real y acotada sobre la D1 local (`localSyntheticNewsSync`), con hasta 5 candidatas, respetando la política editorial existente y automáticamente desactivada (`auto_publish_enabled=0`). Los demás workflows no se simulan: sus botones quedan deshabilitados con el motivo visible.
- **Producción (modo por defecto `github`)**: la operación despacha únicamente workflows autorizados (`news`, `infd`, `cenet`) mediante la API de GitHub desde el servidor, usando un token opcional `GITHUB_AUTOMATION_TOKEN` que nunca se envía al navegador. El adaptador:
  - Fija propietario/repositorio, rama por defecto obtenida del repositorio, workflow y parámetros permitidos (`target`, `dry_run`, `source`, `confirm_sime_recovery`); no acepta URLs, comandos ni parámetros arbitrarios del navegador.
  - Comprueba ejecuciones activas del workflow antes de despachar para no solapar corridas; conserva las protecciones, revisiones y grupos de concurrencia de GitHub.
  - Sigue la ejecución despachada (fase, progreso 15/25/65/100, conclusión), actualiza el resultado auditado e incluye solo enlaces `https://github.com/possee41/docentetuc/actions/runs/...`.
  - Devuelve códigos de error controlados (`GITHUB_HTTP_*`, `GITHUB_CREDENTIAL_MISSING`, `AUTOMATION_BUSY`, etc.) y nunca el cuerpo crudo de error ni el token.
- Sin `GITHUB_AUTOMATION_TOKEN` en producción, los botones que dependen de GitHub quedan deshabilitados con motivo; no se simula una ejecución exitosa.
- **SIME, Juntas y FDCI conservan sus restricciones actuales**: no se habilitó recuperación manual desde el panel ni se debilitaron `SIME_PRODUCTION_RECOVERY_ENABLED`, la aprobación del propietario, el entorno `juntas-production` o el modo manual de FDCI. La interfaz explica el motivo y deriva al informe técnico cuando requiere intervención en GitHub o programación.

### Reintento seguro de automatizaciones fallidas
Nueva operación `retry_automation`, disponible solo cuando la última ejecución registrada de esa automatización está fallida o parcial y la automatización permite ejecución manual en el entorno vigente. Reutiliza el mismo despacho o ejecución sintética acotada y las mismas protecciones; si no hay fallo devuelve `409 AUTOMATION_NOT_FAILED`. Queda registrada en el historial y, cuando resuelve el fallo, en el Centro de incidencias como incidencia resuelta.

### Recuperación de notificaciones push fallidas
Nueva operación `recover_failed_push` con criterios estrictos para evitar duplicados:
- Fila `status='failed'`, entre 1 y 2 intentos, sin `accepted_at` ni `sent_at`, sin `next_attempt_at` asignado, con motivo controlado `PUSH_503` o `PUSH_429`, y sin otra fila para el mismo `endpoint` + `event_key` ya `sent` o `pending`.
- Reprograma **la misma fila** actualizando solo `next_attempt_at`; no inserta filas nuevas (`duplicateRowsCreated: 0`) y es idempotente en una segunda ejecución (`sin cambios`).
- Respeta el modo de despacho vigente: si el despacho está deshabilitado, informa que las entregas quedan reprogramadas sin enviarse hasta habilitarlo; si el Worker está activo, las tomará en su próximo ciclo.
- No expone endpoints ni credenciales push en la respuesta.

### Diagnóstico de conectividad externa
Nueva operación `diagnose_connectivity`:
- Consulta desde el servidor **solo URLs públicas fijas y autorizadas** (Ministerio de Educación de Tucumán feed, Comunicación Tucumán educación, INFoD/AulaS-TIC feed, CeNET/INET, SIME y FDCI), con `GET`, rango máximo de 1 KiB, sin seguir redirecciones (`redirect: "manual"`), timeout de 6 s por fuente y sin descargar el contenido.
- No acepta hosts, URLs ni parámetros de red del navegador.
- Informa por fuente: responde o no, código HTTP, tipo de error controlado (`TIMEOUT`, `NETWORK_ERROR`, `HTTP_*`) y latencia.
- Integra cada fuente sin respuesta correcta como incidencia del **Centro de incidencias** (clasificación externa, causa pendiente) y guarda la operación en el historial.
- En la verificación local respondieron 4 de 6 fuentes; los dos fallos de red/TLS observados desde el entorno local se registraron de forma realista como advertencia e incidencias externas, sin inventar causas.

### Integración con Centro de incidencias e historial
- Fallos de ejecuciones manuales/reintentos se integran como incidencias (`automation-run:<automatización>`): requieren configuración si el código es de credencial/configuración HTTP 401/403/404, o programación en otros casos; incluyen evidencias, acciones sugeridas y enlace a Automatizaciones + informe técnico.
- Fallos de conectividad externa se integran como incidencias externas con causa pendiente.
- El historial de Automatizaciones muestra las últimas operaciones con tipo, estado, fecha, actor, modo sintético local, contadores, progreso y detalle técnico; las operaciones que resuelven incidencias aparecen también en el Centro de incidencias.
- Accesos cruzados desde Automatizaciones a cada sección relacionada, al Centro de incidencias y desde Fuentes y automatizaciones a Automatizaciones.

## 2. Seguridad, confirmación y concurrencia
- Autenticación real de administrador (`authorizedAdmin`) y rol `admin` verificados en servidor; rutas nuevas soportan 401 sin sesión y 403 para moderador no admin.
- `isSameOriginMutation` en mutaciones, cuerpo JSON acotado a 12 KiB (413 si excede), lista blanca estricta de acciones y de `automationId`; rechazo 400 de acciones o identificadores arbitrarios, rutas o inyecciones.
- Confirmación explícita en el navegador para sincronizaciones, reintentos y recuperación push. Verificado que cancelar no crea ni ejecuta la operación.
- Clave de idempotencia única por operación en `admin_operations`; repetir la misma clave devuelve el resultado registrado sin reejecutar.
- **Bloqueo de ejecuciones simultáneas**: nueva migración aditiva `migrations/0041_admin_automation_lock.sql` crea el índice único parcial `idx_admin_operations_active_automation` sobre `admin_operations(target)` para operaciones `running` de tipo `trigger_automation_sync`/`retry_automation`. Se suma a la comprobación previa en `runAdminOperation` y devuelve `409 OPERATION_IN_PROGRESS`. Un diagnóstico en curso no bloquea la automatización.
- No se ejecutan comandos, código, SQL ni URLs arbitrarias desde el navegador. Las credenciales de GitHub, secretos de sesión, endpoints push y códigos de acceso no se devuelven en respuestas ni se registran en logs de la interfaz.
- El proxy privado de Tailscale y la cookie de vista previa se mantienen sin exponer la cookie firmada de Better Auth al navegador.

## 3. Migraciones y compatibilidad Turso
- `migrations/0041_admin_automation_lock.sql`: índice parcial único aditivo, compatible con SQLite/libSQL/Turso.
- `turso/private-migrations/0004_private_runtime_state.sql`: restaurado a su contenido aplicado en producción.
- `turso/private-migrations/0006_admin_operations.sql`: migración aditiva nueva para Turso privado ya inicializado, con la tabla `admin_operations` y sus tres índices (compatibilidad y rollback verificados en prueba libSQL/Turso). No aplicada en producción.
- `config/production-release.json`: manifiesto actualizado (`migrationCount=40`, `migrationDigest=36a1f1e6f2fa31175c781d5cf8dc61d68ba2c36aaa7af5a5a21326fb38b6adab`, adición `migrations/0041_admin_automation_lock.sql` con SHA-256 `ee9f38aeb737c32b10d5f8b18a96158cc0d32f59b9081bf9d0d08a1760fb48ad`).
- Prueba `lib/admin-operations-turso.test.ts` con `@libsql/client` sobre archivo local verifica: columnas, checks, índices únicos, idempotencia con claves nulas múltiples permitidas, bloqueo parcial de automatización, rechazo de fila duplicada en ejecución, convivencia con diagnóstico activo, integridad de checks y `ON DELETE SET NULL` al eliminar el actor.
- **Procedimiento seguro de migración/recuperación**: las migraciones son aditivas; antes de aplicar en un destino se recomienda copia/backup verificable (la prueba usa copia del archivo y comprueba que las tablas existentes conservan datos). Revertir solo requiere retirar el índice nuevo y, si se desea, la tabla aditiva `admin_operations`, sin tocar tablas de negocio; la prueba de recuperación valida que las tablas previas mantienen sus filas. **No se aplicó ninguna migración a producción ni a Turso de producción.**

## 4. Vista previa privada y datos sintéticos
- URL: `http://100.81.144.98:8080/admin` (ingreso privado por Tailscale).
- Worker local en `127.0.0.1:8787` con `PUBLIC_APP_BACKEND=d1`, `PUBLIC_APP_CACHE_ENABLED=false`, `AUTOMATION_EXECUTION_MODE=local_synthetic`, autenticación local sintética y `BETTER_AUTH_URL=https://docentetuc.com.ar`.
- Estado sintético previo a la demostración (restaurado al finalizar la verificación): Noticias con última corrida fallida, 2 candidatas sintéticas, publicación automática desactivada, bloqueo de importación vencido, 2 entregas push fallidas (1 recuperable con 1 intento/503 y 1 bloqueada con 3 intentos) y despacho push deshabilitado. Sin operaciones en el historial. Los datos son 100 % sintéticos; no se consulta Turso de producción.

Al finalizar la verificación se detuvo el Worker, se restauró la semilla sintética previa a la demostración y se reinició la vista previa con `AUTOMATION_EXECUTION_MODE=local_synthetic`. Comprobación final a través del proxy Tailscale: 0 operaciones en historial, Noticias en estado fallido con sincronización manual y reintento habilitados, 2 entregas push fallidas (1 recuperable y 1 bloqueada), despacho push deshabilitado y sin diagnóstico previo (`admin-3.0-final-preview-state.json`).

## 5. Verificación realizada
- **TypeScript:** `tsc --noEmit` OK.
- **ESLint:** `npm run lint` OK — 0 errores y 9 advertencias preexistentes (las mismas del baseline; ninguna en archivos nuevos).
- **Build:** `npm run build` OK.
- **Pruebas específicas (admin, automatizaciones, noticias, comunidad, navegación, migración/exportación):** 159/159 OK, incluyendo 10/10 de `lib/automation-control.test.ts` (cron/Tucumán, próxima ejecución, sincronización sintética con contadores nuevos/actualizados/rechazados/duplicados, idempotencia, reintento solo tras fallo, bloqueo concurrente, despacho GitHub con fetch simulado sin fuga de token ni cuerpo de error, seguimiento con progreso/resultados y URL permitida, recuperación push segura sin insertar filas, diagnóstico con hosts fijos, integración de incidencias y marcadores de interfaz) y 2/2 de `lib/admin-operations-turso.test.ts` (compatibilidad libSQL/Turso y migración/recuperación aditiva).
- **Pruebas de exportación/migración D1:** `d1-export-migration.test.mjs` 16/16 y `audit-d1-sql-export.test.mjs` 6/6 OK.
- **Production release guard:** 4/4 OK sobre commit limpio (`ADMIN-3.0` incluye migración 0041 en `HEAD` y manifiesto conciliado).
- **Suite completa:** 954 pruebas, **940 OK y 14 fallos preexistentes no relacionados** (superficies de lectura, paginación de avisos, compuertas FDCI y extracción batch), coincidentes con el baseline previo; las 2 fallas de release guard del baseline desaparecen al validar sobre el commit limpio de esta candidata.
- **Navegador funcional (Firefox real, login por formulario y código privado, sin inyección de cookies):** 27/27 OK — navegación a Automatizaciones, horarios/programación en Tucumán, modo sintético local informado, límites de SIME/Juntas/FDCI/INFoD visibles, Noticias fallida ofrece reintento y sincronización manual, `retry_automation` resuelve incidencia y muestra contadores reales (1 nueva, 0 actualizadas, 1 rechazada, 0 duplicadas), Noticias queda correcta y el reintento se deshabilita, sincronización manual siguiente informa 0 nuevas/0 actualizadas/1 rechazada/1 duplicada, recuperación push reprograma 1 entrega segura (0 recuperables, 2 fallidas totales), diagnóstico de conectividad de 6 hosts reales, integración de fallos en Centro de incidencias, historial y resultado técnico sin secretos, rechazo de automatización arbitraria 400, móvil sin desborde y navegación móvil a Centro de incidencias.
- **Seguridad de API:** 32/32 OK — 401 sin sesión, 403 para moderador no admin en operaciones y automatizaciones, 403 sin Origin/Origin ajeno, 400 acción arbitraria/automatización fuera de lista blanca/ruta inyección/idempotencyKey inválida, 413 cuerpo excesivo, SIME bloqueada sin simular y sin cambios de estado, diagnóstico con URL/comando arbitrarios en el cuerpo ignorado y limitado a 6 hosts fijos, cabeceras `no-store, private`, idempotencia sin duplicar, proxy Tailscale 200 sin exponer secretos/cookies/endpoints.
- **Accesibilidad axe WCAG 2.1 AA:** 0 violaciones en 5 escenarios (Automatizaciones escritorio claro, escritorio oscuro, móvil claro, Centro de incidencias con fallos de conectividad y detalle de incidencia de conectividad), sin desborde horizontal.
- **Confirmación:** verificado en navegador que el diálogo aparece y que cancelar no crea ni ejecuta la operación (`opsBefore=opsAfter`).
- **Evidencia:** `evidencia-1.3/admin-3.0-e2e.json`, `admin-3.0-security.json`, `admin-3.0-axe.json`, `admin-3.0-targeted-tests.log`, `admin-3.0-full-tests.log`, `admin-3.0-release-guard.log`, `admin-3.0-final-preview-state.json`, `admin-3.0-production-check.json`, `admin-3.0-tsc.log`, `admin-3.0-lint.log` y capturas `admin-3.0-automations-desktop-light.png`, `admin-3.0-automations-results-desktop-light.png`, `admin-3.0-automations-desktop-dark.png`, `admin-3.0-automations-mobile-light.png`, `admin-3.0-incidents-connectivity-desktop-light.png`, `admin-3.0-incident-connectivity-desktop-light.png`.
- **Producción:** verificada por HTTP 200 con los mismos assets públicos (`index.NZNvNF0z.css`, `docente-app-C5DR4Nz6.js`); sin despliegue ni cambios.

## 6. Operativo vs. limitaciones reales
**Operativo y verificado en esta candidata:**
- Visualización y control de las 6 automatizaciones con horarios Tucumán, próxima ejecución nominal, última ejecución y resultado.
- Sincronización manual y reintento real de Noticias en la vista previa sobre base sintética local, con contadores de nuevos/actualizados/rechazados/duplicados, idempotencia, auditoría e integración de incidencias.
- Despacho y seguimiento GitHub Actions implementado y probado con fetch simulado para `news`, `infd` y `cenet`, incluido el bloqueo de ejecuciones active y la ausencia de fuga de token; **no se ejecutó contra producción** por no usar credenciales ni modificar producción.
- Recuperación de notificaciones push solo para filas que cumplen criterios de no duplicación; en vista previa el despacho push está deshabilitado, por lo que quedan reprogramadas sin envío.
- Diagnóstico de conectividad externa con hosts fijos e integración en Centro de incidencias.
- Confirmación, autorización real, mismo origen, idempotencia, auditoría, bloqueo por índice único en base y sin comandos/URLs arbitrarias.

**Limitaciones que se mantienen deliberadamente:**
- La recuperación manual de **SIME**, **Juntas** y **FDCI** sigue requiriendo GitHub/programación o aprobación específica según las protecciones existentes; el panel lo informa y genera informe técnico, pero no las ejecuta ni simula.
- En la vista previa sintética solo Noticias puede ejecutarse realmente; INFoD, CeNET, SIME, Juntas y FDCI no se simulan.
- El control real de `news`/`infd`/`cenet` en producción requiere configurar `GITHUB_AUTOMATION_TOKEN` como secreto del Worker y aprobación explícita para desplegar/probar; no se agregó ninguna credencial.
- Las ejecuciones programadas de GitHub Actions pueden demorarse respecto del horario nominal y así se muestra.
- La recuperación push no envía notificaciones si el despacho está deshabilitado; no se reinventa el transporte ni se duplican filas.
- No hay acciones para modificar roles, suspender usuarios, editar credenciales, infraestructura o monetización; siguen fuera de alcance como en etapas previas.
- El diagnóstico de conectividad depende de la red/TLS del entorno donde corre el Worker; un fallo de red/TLS se informa como tal (externo, causa pendiente) y no como caída confirmada de la fuente.

## 7. Alcance exacto de archivos
- Nuevos:
  - `lib/automation-control.ts`: definiciones, cron/Tucumán, ejecución sintética local de Noticias, adaptador GitHub Action, recuperación push, diagnóstico de conectividad, panel de automatizaciones.
  - `components/admin/admin-automations-section.tsx`: interfaz de Automatizaciones.
  - `migrations/0041_admin_automation_lock.sql`: índice único parcial de bloqueo.
  - `lib/automation-control.test.ts`: pruebas de automatizaciones y seguridad asociada.
  - `lib/admin-operations-turso.test.ts`: compatibilidad libSQL/Turso y recuperación aditiva.
- Modificados:
  - `lib/admin-operations.ts`: nuevas acciones, validaciones, bloqueo, integración con incidencias e historial.
  - `app/api/admin/data/route.ts`: sección `automations`.
  - `app/api/admin/operations/route.ts`: mapeo de `AUTOMATION_NOT_FAILED`.
  - `components/admin-panel.tsx`: navegación y sección Automatizaciones.
  - `components/admin/admin-sections.tsx`: acceso a Automatizaciones desde Fuentes y automatizaciones.
  - `components/admin/admin-incidents-section.tsx`: etiquetas de nuevas operaciones.
  - `config/production-release.json`: manifiesto de migración 0041.
  - `turso/private-migrations/0004_private_runtime_state.sql`: restaurado al contenido ya aplicado en producción.
  - `turso/private-migrations/0006_admin_operations.sql`: tabla e índices aditivos para Turso privado existente.
  - `scripts/run-d1-turso-migration.mjs` y pruebas de migración asociadas: incorporan `0006` para inicialización/actualización aditiva.
  - `lib/automation-control.ts`: validación canónica de allowlist en el despacho (solo `news`, `infd`, `cenet`; `AUTOMATION_NOT_ALLOWED` para definiciones no autorizadas).
- **No modifica** workflows de GitHub, secretos, bindings, crons, `wrangler.cloudflare.jsonc`, la experiencia pública 1.3, Turso como autoridad productiva ni datos de producción. **No desplegar sin aprobación explícita.**


## Actualización de preparación final de producción (misma fecha)
Se verificó la arquitectura real de Turso en solo lectura y se detectó que el privado de producción ya tenía aplicado `0004` sin `admin_operations`. Por eso se restauró `0004` y se trasladó la creación de `admin_operations` + sus índices a `turso/private-migrations/0006_admin_operations.sql`, con prueba de compatibilidad, respaldo, preservación de datos y rollback selectivo. También se endureció el despacho GitHub para aceptar únicamente definiciones canónicas autorizadas. La publicación automática real de Noticias permanece activada (`auto_publish_enabled=1`) y no se trasladó ningún dato o configuración sintética. El procedimiento completo de publicación, secreto mínimo, migración y rollback está en `docs/ADMIN-3.0-PUBLICACION-PRODUCCION-2026-12-15.md`. No se modificó producción.
