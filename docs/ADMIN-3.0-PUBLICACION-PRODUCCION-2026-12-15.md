# DocenteTuc Admin 3.0 — Preparación final de producción

**Fecha de verificación:** 2026-12-15 (UTC-3)
**Candidata previa:** `f95f250` (`feat/docentetuc-1.3-experience`)
**Corrección de integración final:** commit siguiente en la misma rama (restaura `0004` privado y agrega `0006_admin_operations.sql`, más endurecimiento de allowlist de despacho).
**Estado de producción:** sin cambios. **No se aplicaron migraciones, no se configuraron secretos, no se despacharon automatizaciones y no se desplegó nada.**

## Decisión

- **Preparación técnica:** **GO condicionado** a ejecutar la ventana autorizada con los pasos de este documento.
- **Publicación inmediata:** **NO-GO** mientras no exista aprobación explícita para: (1) aplicar `0006_admin_operations.sql` en Turso privado con respaldo, (2) configurar el secreto `GITHUB_AUTOMATION_TOKEN`, (3) subir/promocionar la versión del Worker. Además debe confirmarse que no aparezca un commit visual más nuevo que el ya integrado.

## 1. Línea base real de producción (solo lectura)

- **Worker:** `docentetuc`.
- **Deployment activo:** `e5dc511a-7e00-450d-8c04-e6ae479554b9` (100 %).
- **Versión activa:** `4552d485-5585-4df5-bbc5-c018a2b0b84c` (`#191`), tag `4d77c07f2dbe6e3e97275574417ea1cd60e85726`.
- **Estado visual:** `4d77c07` es ancestro directo de la candidata. La candidata no modifica archivos visuales/públicos (`app/docente-app.tsx`, `app/docentetuc.css`, componentes públicos, assets); solo agrega/cambia archivos administrativos, manifiesto de release, migraciones y scripts de migración. El otro worktree no fue tocado.
  - Si el otro chat entrega un commit visual posterior a `4d77c07`, debe integrarse primero sobre la candidata preservando ese commit y verificarse que el diff final no sobrescriba sus archivos. Al momento de esta verificación no se encontró un commit visual más nuevo en `feat/docentetuc-1.3-experience` ni en el worktree de producción.
- **Bindings activos relevantes:** `AUTH_DATABASE_BACKEND=turso`, `PUBLIC_APP_BACKEND=turso`, `PUBLIC_NEWS_BACKEND=turso`, `TURSO_PRODUCTION_ENABLED=true`, `DOCENTETUC_MAINTENANCE_MODE=false`, `PUSH_DISPATCH_MODE=disabled`, `LEGACY_SYNC_PAUSED=true`, `AI_WEB_SEARCH_ENABLED=0`; binding D1 legado `DB` → `docentetuc-db`; secretos existentes de Better Auth, Google, Turso y VAPID. **No existe todavía `GITHUB_AUTOMATION_TOKEN`.**
- **Publicación automática de Noticias (Turso privado):** `auto_publish_enabled=1`, `policy_version=news-auto-v1`, `updated_at=2026-12-15T11:03:19.436Z`. Debe permanecer así; la candidata no traslada datos ni flags de la preview sintética.
- **Estado de Noticias:** `news_sync_status` éxito, última ejecución `2026-12-15T08:57:23.638Z`, 0 candidatas pendientes.
- **Turso privado (`docentetuc-private-prod`, SQLite 3.47.0):** posee 0001..0005, `d1_migration_runs` con 1 `cutover`, `d1_migration_receipts=15769`, tablas de negocio y `news_automation_control`. **No existe `admin_operations` ni sus índices.** Esto es un bloqueo real de esquema para la nueva funcionalidad administrativa.
- **Turso público (`docentetuc-public-prod`):** `admin_operations` no existe, como corresponde; el catálogo público y `news_sync_status` permanecen en su lugar.
- **Autenticación real de producción (sin sesión):**
  - `GET /api/auth/status` → 200 `{ "configured": true, "authenticated": false, "isAdmin": false }`, `Cache-Control: no-store, private`.
  - `GET /api/admin/data?section=users|dashboard|automations` → **401** `Iniciá sesión con Google para continuar.` con `no-store, private` (la ruta actual valida Better Auth + rol admin en servidor).
  - `GET /api/admin/news` → 401 `no-store, private`.
  - `GET /admin` y `/api/admin/operations` aún no existen en la versión activa (404): la nueva superficie todavía no está desplegada.
- **Tokens read-only viejos de archivos locales:** vencidos/revocados (401). La inspección real de Turso se hizo con la sesión CLI vigente (`turso auth whoami` → `possee41`), solo lectura, sin crear tokens ni escribir. La sesión CLI vence el **2026-12-16 05:02 UTC**; si la ventana se abre después, ejecutar `turso auth login` antes.

## 2. Bloqueo de migración resuelto en la candidata

La candidata anterior había modificado en el lugar `turso/private-migrations/0004_private_runtime_state.sql` para agregar `admin_operations`. En producción `0004` ya estaba aplicado con su contenido anterior y el inicializador considera el esquema `already-ready`; por lo tanto, esa modificación **no se aplicaría** en la base real.

Corrección aplicada en la candidata final:
- `turso/private-migrations/0004_private_runtime_state.sql` vuelve exactamente a su contenido aplicado en producción.
- Nueva migración aditiva **`turso/private-migrations/0006_admin_operations.sql`** con:
  - tabla `admin_operations` (columnas, checks, FK `actor_user_id` → `"user"(id) ON DELETE SET NULL`, `result_json <= 16000`);
  - índices `idx_admin_operations_idempotency`, `idx_admin_operations_created`, `idx_admin_operations_active_automation`;
  - DDL `IF NOT EXISTS`, idempotente y sin tocar tablas existentes.
- `scripts/run-d1-turso-migration.mjs` incorpora `0006` en inicialización nueva y en actualización aditiva de destinos existentes (sin ejecutarse contra producción en esta preparación).
- Las migraciones D1 locales `0040_admin_operations.sql` y `0041_admin_automation_lock.sql` siguen para preview/local; `config/production-release.json` no cambia porque el manifiesto D1 mantiene 40 migraciones.
- Prueba nueva en `lib/admin-operations-turso.test.ts`: crea un archivo privado con `0001..0005`, datos existentes y `auto_publish_enabled=1`; toma respaldo; aplica `0006` dos veces; verifica preservación de datos, publicación automática, columnas/índices/checks/idempotencia/bloqueo parcial; ejecuta rollback selectivo (`DROP TABLE admin_operations`) y verifica que todo lo previo sigue intacto y el respaldo restaura el estado sin `admin_operations`.

## 3. `GITHUB_AUTOMATION_TOKEN`: permisos mínimos y allowlist

### Permisos mínimos indispensables
Usar un **fine-grained personal access token** (no un PAT clásico con `repo`/`workflow` amplios), con:
- **Repository access:** solo `possee41/docentetuc` (no “All repositories”, sin acceso a organizaciones ni otros repos).
- **Repository permissions:**
  - **Actions: Read and write** (listar ejecuciones y crear `workflow_dispatch`).
  - **Metadata: Read-only** (obligatorio; lectura de metadatos del repositorio para obtener la rama por defecto).
  - **Ningún otro permiso**: sin Contents, Workflows, Secrets, Variables, Environments, Administration, Checks, Issues, PRs, etc.
- Expiración corta (≤30 días según política local; rotar antes de vencer) y rotación coordinada.
- Guardar únicamente como **secreto del Worker** `GITHUB_AUTOMATION_TOKEN` (nunca en `vars`, repo, logs, preview ni respuestas). Se recomienda `wrangler versions upload --secrets-file <archivo-temporal-0600>` para que el secreto nazca solo con la versión candidata; borrar el archivo temporal al terminar.

### Llamadas exactas que hace el código
1. `GET /repos/possee41/docentetuc` → Metadata read (rama por defecto).
2. `GET /repos/possee41/docentetuc/actions/workflows/{workflow}/runs?per_page=10` → Actions read.
3. `POST /repos/possee41/docentetuc/actions/workflows/{workflow}/dispatches` → Actions write.

El adaptador usa `Authorization: Bearer` solo del lado servidor, timeout de 15 s, `redirect: "manual"`, no devuelve el token ni cuerpos de error crudos, y solo arma URLs con workflows canónicos de la allowlist.

### Allowlist y protecciones preservadas
- **Únicos workflows despachables manualmente:** `news-discovery.yml` (`news`) y `daily-production-sources.yml` (`infd`, `cenet`). Cualquier definición no canónica o no autorizada devuelve `AUTOMATION_NOT_ALLOWED` antes de hacer red (endurecido en `lib/automation-control.ts`, con prueba).
- `SIME`, `Juntas` y `FDCI` siguen con `githubManualAllowed: false` y botones deshabilitados con motivo; no se ejecutan ni simulan.
- Workflows remotos inspeccionados en la rama por defecto `fix/navigation-community-1.1` (sin modificar):
  - `news-discovery.yml`: `workflow_dispatch` acepta `target` (`production`) y `dry_run` (`false`), conserva flags `NEWS_*`, entornos y concurrencia `daily-public-source-writes`.
  - `daily-production-sources.yml`: `workflow_dispatch` acepta `source` (`infd`/`cenet`) y `confirm_sime_recovery=false`; SIME sigue exigiendo `source=sime`, `confirm_sime_recovery`, actor autorizado y `SIME_PRODUCTION_RECOVERY_ENABLED=true`; INFoD/CeNET conservan sus flags por fuente.
  - `juntas-maintenance-production.yml`: conserva aprobación del propietario, entorno `juntas-production`, política de rama y reconocimiento de corrida fallida.
  - `fdci-gateway-import.yml`: sigue manual/deshabilitado y con su flag `FDCI_WORKFLOW_ENABLED`.
- `GITHUB_AUTOMATION_TOKEN` no se usa para leer ni escribir contenido, variables, secretos ni entornos.

## 4. Procedimiento de publicación (solo tras aprobación explícita)

Todos los comandos que modifican producción quedan **bloqueados hasta recibir aprobación**. No ejecutar `wrangler deploy`; usar versiones y tráfico controlado.

### Fase 0 — Preflight de solo lectura
1. Confirmar commit final revisado, árbol limpio, build/tests y que el diff desde `4d77c07` no incluye archivos visuales/públicos ajenos a Administración. Si el otro chat agregó un commit visual nuevo: integrarlo sin sobrescribir y repetir pruebas; no continuar con un árbol sucio.
2. Releer estado activo y registrar el recibo privado fuera del repo (sin valores secretos):
   - `wrangler deployments list --name docentetuc --json`
   - `wrangler versions view <VERSION_ACTIVA> --name docentetuc --json` → confirmar `4552d485-5585-4df5-bbc5-c018a2b0b84c` / deployment `e5dc511a-7e00-450d-8c04-e6ae479554b9` o registrar el nuevo baseline si cambió.
   - Confirmar variables: `TURSO_PRODUCTION_ENABLED=true`, `PUBLIC_*_BACKEND=turso`, `AUTH_DATABASE_BACKEND=turso`, `DOCENTETUC_MAINTENANCE_MODE=false`, `PUSH_DISPATCH_MODE=disabled`, `DB` D1 legado.
3. Turso (CLI con sesión vigente; solo lectura):
   - `turso auth whoami` (renovar login si venció).
   - Registrar cuota/uso del plan gratuito/Starter y confirmar sobrecuotas desactivadas.
   - Confirmar que `admin_operations` no existe (o si existe, detenerse y revisar; no recrear).
   - Registrar `auto_publish_enabled` (debe ser `1`), `news_sync_status`, conteos de `d1_migration_receipts`, `"user"`, `news_items`, `notifications` y `PRAGMA foreign_key_check`.
4. Confirmar que ningún workflow de sincronización esté corriendo (si hay uno activo, esperar; no solapar operaciones). No disparar ninguna automatización.

### Fase 1 — Migración privada `0006` (requiere aprobación)
1. Crear directorio seguro local (fuera del repo, `chmod 700`) para respaldo:
   ```sh
   umask 077
   BACKUP_DIR="$HOME/backups-docentetuc/migracion-admin3-$(date -u +%Y%m%dT%H%M%SZ)"
   mkdir -p "$BACKUP_DIR"
   turso db export docentetuc-private-prod --output-file "$BACKUP_DIR/private-pre-0006.db" --with-metadata
   sha256sum "$BACKUP_DIR"/private-pre-0006.db* > "$BACKUP_DIR/sha256.txt"
   ```
   Conservar el `.db` y, si existe, `.db-wal`. Verificar integridad localmente (si hay `sqlite3`: `sqlite3 "$BACKUP_DIR/private-pre-0006.db" 'PRAGMA integrity_check;'`; si no, abrir con `node:sqlite` en solo lectura). No subir el respaldo a chats, repos ni servicios externos. Si el export falla, **detener** y no aplicar la migración.
2. Aplicar únicamente el archivo versionado `0006_admin_operations.sql` (idempotente):
   ```sh
   turso db shell docentetuc-private-prod < turso/private-migrations/0006_admin_operations.sql
   ```
   No alterar el SQL en la ventana. Si falla a mitad, revisar primero; es DDL `IF NOT EXISTS` y puede reintentarse solo tras verificar que no creó objetos parciales.
3. Validar en solo lectura:
   - `PRAGMA table_info(admin_operations)` → 11 columnas esperadas.
   - `PRAGMA index_list(admin_operations)` → 3 índices (`idx_admin_operations_idempotency`, `idx_admin_operations_created`, `idx_admin_operations_active_automation`).
   - `SELECT COUNT(*) FROM admin_operations` → 0.
   - Confirmar que `auto_publish_enabled=1`, `news_sync_status` y los conteos registrados en Fase 0 no cambiaron; `PRAGMA foreign_key_check` sin filas.
   - Registrar recibo privado con timestamp y cuota posterior. La tabla vacía y sus índices no agregan filas de negocio ni gasto; el plan sin sobrecuotas no genera cargos.
4. **Rollback de esta fase antes de desplegar código:** si se necesita revertir la DDL:
   ```sql
   DROP INDEX IF EXISTS idx_admin_operations_active_automation;
   DROP INDEX IF EXISTS idx_admin_operations_idempotency;
   DROP INDEX IF EXISTS idx_admin_operations_created;
   DROP TABLE IF EXISTS admin_operations;
   ```
   No toca ninguna otra tabla. Si el respaldo se necesita para una recuperación mayor, restaurar solo con una ventana y aprobación separadas; no sobrescribir producción automáticamente.

### Fase 2 — Subida de versión sin tráfico + secreto (requiere aprobación)
1. Crear el fine-grained PAT con los permisos mínimos del punto 3 y guardarlo en un archivo temporal `0600` con formato `.env`/JSON aceptado por Wrangler (`GITHUB_AUTOMATION_TOKEN=...`). No pegarlo en la conversación ni en el repositorio.
2. Generar un config de subida que **no reescriba** variables, rutas ni crons: solo identidad, entrypoint, compatibilidad, assets, reglas, binding D1 legado y `keep_vars: true`; omitir `vars`, `triggers`, `routes`, `preview_urls`. Rutas absolutas al `dist/` recién construido. Ejemplo (archivo temporal fuera del repo o en `.wrangler/`, nunca commitear):
   ```json
   {
     "name": "docentetuc",
     "main": "/ruta/al/repo/dist/server/worker-entry.mjs",
     "compatibility_date": "2026-05-15",
     "compatibility_flags": ["nodejs_compat"],
     "no_bundle": true,
     "keep_vars": true,
     "rules": [{ "type": "ESModule", "globs": ["**/*.js", "**/*.mjs"] }],
     "assets": { "directory": "/ruta/al/repo/dist/client" },
     "d1_databases": [{ "binding": "DB", "database_name": "docentetuc-db", "database_id": "baaf5886-0123-4948-96da-aa7106424549" }]
   }
   ```
3. Construir y probar el commit final (`npm run build`, `tsc`, lint, pruebas). Subir **sin cambiar tráfico**:
   ```sh
   wrangler versions upload \
     --config "$UPLOAD_CONFIG" --keep-vars \
     --secrets-file "$SECRETS_FILE" \
     --tag "$FINAL_SHA" --message "DocenteTuc Admin 3.0 $FINAL_SHA"
   ```
   Anotar el `VERSION_ID` devuelto. Confirmar que `wrangler deployments list` sigue apuntando al deployment/versión anterior al 100 % (la subida no promociona).
4. Verificar metadatos de la nueva versión sin imprimir secretos:
   - `wrangler versions view "$VERSION_ID" --name docentetuc --json`.
   - Tag `workers/tag = FINAL_SHA`; handlers `fetch, scheduled`; compatibilidad `2026-05-15` + `nodejs_compat`.
   - **Todos** los bindings/vars previos conservados con mismos nombres/tipos/valores no secretos (incluido `DB` D1 legado y los `TURSO_*`, `PUBLIC_*`, `AUTH_DATABASE_BACKEND`, `PUSH_DISPATCH_MODE=disabled`).
   - Nuevo binding `GITHUB_AUTOMATION_TOKEN` de tipo `secret_text`; nunca mostrar su valor.
   - Si falta o cambia cualquier binding previo, **no promocionar**; borrar el archivo temporal del secreto.

### Fase 3 — Promoción controlada (requiere aprobación separada)
1. Asegurarse de que Fase 1 y Fase 2 pasaron y que el respaldo está íntegro.
2. Crear config temporal solo tráfico (`{"name":"docentetuc"}`) y promocionar el `VERSION_ID` verificado al 100 %:
   ```sh
   wrangler versions deploy "$VERSION_ID@100" --config "$TRAFFIC_CONFIG" --yes
   ```
3. Verificar de inmediato:
   - `wrangler deployments list --name docentetuc --json` → nuevo deployment 100 % en `$VERSION_ID`; registrar deployment anterior (`e5dc511a...`/`4552d...`) para rollback.
   - `GET /` y páginas públicas 200 con assets nuevos; `/api/app` sin sesión 401; `/api/auth/status` `configured=true`.
   - `GET /admin` sin sesión: 404/no expone panel (la página valida sesión y rol admin en servidor; no debe renderizar datos). `GET /api/admin/operations` y `/api/admin/data?section=automations` sin sesión: 401 con `no-store, private`.
   - **Prueba autenticada real con el propietario:** iniciar sesión con Google en el dominio canónico, abrir `/admin`, verificar rol admin, carga de Automatizaciones, Centro de incidencias e historial; confirmar en `/api/auth/status` `authenticated=true, isAdmin=true`. No usar cookies de terceros ni compartir credenciales.
   - Turso privado: `admin_operations` existe y las primeras operaciones de lectura/escritura se registran correctamente; `auto_publish_enabled` sigue en `1` y `news_sync_status` se conserva. Revisar que no se trasladó nada de la preview sintética.
   - Probar una operación administrativa segura de solo lectura (`run_diagnostics`) si el propietario lo autoriza, y comprobar auditoría; **no disparar sincronizaciones reales** hasta autorización específica y verificación de que no hay corridas activas.
   - Presupuesto/cuotas: verificar Turso/Cloudflare/GitHub sin sobrecuotas; las operaciones administrativas son manuales, no hay nuevos crons ni servicios pagos. El diagnóstico externo solo hace GET acotado con timeout y no descarga cuerpos.

### Rollback de publicación
- **Código (inmediato, sin tocar datos):** volver a la versión activa previa registrada:
  ```sh
  wrangler versions deploy 4552d485-5585-4df5-bbc5-c018a2b0b84c@100 \
    --config "$TRAFFIC_CONFIG" --yes
  ```
  Confirmar deployment/versión activos al 100 % y salud pública. La versión anterior ignora `admin_operations`; la tabla y su auditoría pueden permanecer sin afectar la app. El secreto nuevo solo existe en la versión candidata; al volver atrás no queda expuesto al código anterior.
- **Migración `0006`:** es aditiva; no es necesario revertirla para volver el código. Si se decide retirarla antes de que haya uso administrativo, ejecutar el `DROP INDEX/DROP TABLE` del punto 1.4 con aprobación y respaldo. Si ya hay filas de auditoría, conservarlas salvo decisión expresa tras respaldo.
- **Respaldo completo:** solo para recuperación ante corrupción; no restaurar automáticamente ni tocar Turso público. Cualquier restauración mayor requiere aprobación separada y nueva verificación de identidad de bases.

## 5. Costos y cuotas (USD 0)
- La migración `0006` crea una tabla vacía y tres índices en el Turso privado existente; no crea bases ni Workers ni crons.
- Las operaciones administrativas son manuales y escriben como máximo una fila acotada (`result_json <= 16000`) por operación en `admin_operations`; no hay escrituras periódicas nuevas ni llamadas a APIs pagas.
- El diagnóstico de conectividad solo usa 6 GET acotados con `Range: bytes=0-1023`, timeout 6 s, sin descargar ni almacenar contenido.
- El despacho manual reutiliza los workflows y Workers existentes sujetos a sus presupuestos; no se agregaron workflows, secretos de pago ni servicios. Mantener sobrecuotas de Turso desactivadas y verificar uso antes/después de la ventana.
- La preview sintética y sus datos no se migran ni se copian a producción.

## 6. Pruebas y evidencia de esta preparación
- **TypeScript:** OK.
- **Pruebas focalizadas finales:** 176/176 OK (incluye 11/11 automatizaciones con allowlist canónica, 3/3 Turso/libSQL con `0006` sobre esquema 0001..0005, migraciones D1/exportación, admin, noticias, comunidad y navegación).
- **14 fallos de suite completa:** reproducidos exactamente en el commit de producción `4d77c07` (worktree temporal) en los mismos archivos (`background-legibility`, `recent-comunicados`, `workflow-safety`, `d1-batch-extraction`); son preexistentes y no tocan las nuevas operaciones administrativas, cuyas pruebas pasan. Log: `admin-3.0-baseline-4d77c07-failing-tests.log`.
- **Inspección productiva real:** solo lectura (Cloudflare API vía Wrangler, Turso CLI sin escrituras, HTTP público sin sesión). Evidencia: `admin-3.0-production-readiness.json`, `admin-3.0-production-baseline.json`.
- **Documentos:** `docs/ADMIN-3.0-CANDIDATA-2026-12-15.md` actualizado con la corrección de migración privada y allowlist.
