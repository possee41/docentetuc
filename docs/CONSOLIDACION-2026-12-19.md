# Consolidación y estabilización del código — 2026-12-19

**Rama de integración local:** `integration/consolidacion-20261219` (merge local de la rama predeterminada completado en `43be7475`; no enviada a remoto ni desplegada).  
**Base:** `stabilization/estabilizacion-20261219` (`29236a12`), que contiene el linaje desplegado `ae17d2cf` y las correcciones de estabilización con 906 pruebas aprobadas.  
**Objetivo:** base coherente y compatible con los componentes desplegados, sin modificar la rama predeterminada, secretos, variables, cron, reglas, ledgers ni bases de datos.

## 1. Estrategia elegida

1. **Conservar el linaje productivo como base**, no fusionar la rama predeterminada de forma indiscriminada. El linaje desplegado contiene 500+ commits de aplicación (Admin 3.0, Turso, retención News 48 h, SIME, reloj/clima, PWA, comunidad, etc.) que la rama predeterminada no tiene.
2. **Auditar los 48 commits exclusivos de la rama predeterminada** (`34` no-merge + `14` merge) y portar únicamente las correcciones operativas, de seguridad, ledger, receptores, workflows y configuración que siguen vigentes en producción.
3. **Mantener las versiones más nuevas del linaje desplegado** cuando la rama predeterminada tiene una variante anterior o un cambio incompatible (por ejemplo retención News 48 h, comunidad con premoderación, UI 1.3, Admin 3.0, `daily-sources` con ciclos coordinados).
4. **Alinear los workflows activos y los workflows D1 legacy exactamente con el contrato vigente de la rama predeterminada**, porque son los que hoy ejecutan las aprobaciones inmutables, los ledgers y los gates de freeze.
5. **No tocar** variables, secretos, reglas, cron remotos, ledgers ni bases. Las pruebas se ejecutaron sobre SQLite/libSQL locales y el build local.

## 2. Línea base y grafo

| Referencia | Commit | Relación |
|---|---|---|
| Rama predeterminada remota | `3968ba63d83b14cfd73ed68511582e61033f113e` | Protegida; no modificada. |
| Web desplegada | `ae17d2cfa27d8b89712b49886dcf6445a1c8cf6b` (tag `ae17d2cf`) | Ancestro de la rama de integración. |
| Candidata de estabilización | `29236a128c77eb96a96dc0cf98e1b37d67230e93` | Ancestro de la rama de integración. |
| Base común default/linaje | `200533a3c05786a6caf0da15bbedef37a8c91c78` (30/11) | Punto de divergencia. |
| Integración de código | `c13dc7e9` + `d17fb1c8` | Cambios auditados de consolidación. |

Divergencia original: `48` commits exclusivos de default y `499` del linaje desplegado respecto de `200533a3`. `main` local es ancestro lejano y no existe rama remota `main`. La rama de integración es descendiente de `ae17d2cf` y `29236a12`; **no** es descendiente de `3968ba63` porque no se realizó ninguna fusión.

### Resolución local de integración con default

El merge local `43be7475` tiene padres `eee35f59` (candidata de consolidación) y `3968ba63` (rama predeterminada). Los 15 conflictos se resolvieron individualmente y `git merge-tree --write-tree HEAD origin/fix/navigation-community-1.1` ahora termina con código 0 y sin conflictos. La rama predeterminada remota no fue modificada, no hubo push ni despliegue. El detalle de cada resolución está en la sección 8.

### Conflicto original de integración (histórico)

`git merge-tree` previo al merge detectó **15 conflictos esperados**, todos en archivos donde se conserva deliberadamente la variante más nueva del linaje desplegado:

`.github/workflows/turso-public-catalog-migrate.yml`, `app/docente-app.tsx`, `lib/news-discovery.ts`, `lib/news-editorial.ts`, `lib/official-publication.ts`, `lib/sime-publications.ts`, `lib/training.ts`, `scripts/check-d1-free-budget.mjs`, `scripts/check-d1-free-budget.test.mjs`, `scripts/cloudflare-resource-analytics-report.mjs`, `scripts/daily-sources.mjs`, `scripts/news-html-extractor.mjs`, `scripts/news-via-receiver.mjs`, `scripts/reminders-worker.test.mjs`, `workers/news-source-receiver.mjs`.

Se ejecutó únicamente el merge local autorizado; no se modificó la rama predeterminada remota y no se desplegó. La resolución final está documentada en la sección 8.

## 3. Inventario individual de los 48 commits exclusivos de default

### 3.1 Commits no-merge (34)

| Commit | Asunto | Decisión en integración |
|---|---|---|
| `7684c580` | `ci(comunicados): disable daily schedule` | **Preservado.** El calendario de Comunicados sigue deshabilitado; archivo final alineado a default. |
| `c0fbb918` | `ci: gate production syncs on account quota` | **Integración selectiva.** Se agregan `cloudflare-quota-gate.yml` y `cloudflare-account-analytics-read.yml` y el gate de Comunicados; se conservan los scripts de presupuesto/analítica más nuevos del linaje desplegado. |
| `d4d38218` | `feat: enforce per-run Cloudflare resource ceilings` | **Integrado.** Se agrega `scripts/cloudflare-quota-runtime-guard.mjs`, su test y documentación; Comunicados lo usa. |
| `00211198` | `fix: meter direct D1 REST operations` | **Integrado** dentro de la versión final del guard de cuotas. |
| `ae16d8d5` | `ci: gate FDCI gateway automation on account quotas` | **Superado por 84196be7.** El workflow final de FDCI no tiene gate de cuota D1; se copia el estado final vigente de default (Turso, deshabilitado por variable). |
| `6129fe1b` | `fix: block unbounded direct D1 queries` | **Integrado** en la versión final del guard y documentación. |
| `de0e56cf` | `ci: use shared quota gate for Comunicados` | **Integrado** en el workflow final de Comunicados. |
| `1acf3f76` | `fix: allow bounded Juntas health reads` | **Integrado** en la versión final del guard. |
| `2e962b7b` | `fix: cap daily SIME recovery at 50k reads` | **Superado por 84196be7.** El tope pertenecía al gate D1 del workflow diario, retirado al pasar a Turso; no se altera SIME ni su aprobación. |
| `14c513c3` | `Register manual Turso news canary workflow` | **Integrado el estado final de default**, con verificación de SHA revisado y `candidate_sha`; reemplaza la variante anterior del linaje. |
| `a0d0313b` | `Register bounded catalog migration workflow` | **Se conserva la versión más completa del linaje desplegado** (`turso-public-catalog-migrate.yml` con modos adicionales D1/Turso). No se retrocede a la versión corta de default. |
| `2de0bb43` | `Gate D1 workflows and retain partial analytics` | **Integrado selectivamente:** endurecimiento de freeze en workflows D1 legacy, alta de workflows manuales, gates de canary; se conservan scripts analíticos más nuevos del linaje y pruebas compatibles. |
| `84196be7` | `Port Turso source automations to the default branch` | **Base ya presente/equivalentes en el linaje desplegado.** Se portan las correcciones posteriores faltantes; no se sobrescriben app, comunidad, retención News, `daily-sources` con ciclos ni pruebas/scripts más nuevos. |
| `9f55f259` | `Keep the default community module unchanged` | **No integrado.** Revertiría la comunidad con premoderación y cambios publicados del linaje desplegado. |
| `2d3f05d6` | `Use manual redirects in Worker control-plane identity check` | **Ya presente** en `workers/turso-target-identity.mjs` y configs equivalentes; verificado idéntico. |
| `8cfd1e38` | `Complete Turso automation restoration safeguards` | **Integrado:** `saveTransition` en ledger Git, `apply-daily-runtime-transition`, `reconcile-daily-halt-cli` y pruebas; `workers_dev: true` en Juntas; test de persistencia de estado News. Se conserva la retención 48 h y el estado News del linaje. |
| `a3bcda4f` | `Retry one transient SIME metadata read` | **Integrado** en `scripts/import-sime.mjs` y su test (solo lectura de metadatos; nunca reintenta escrituras). |
| `e5709052` | `Enable gated daily Juntas schedule` | **Ya presente** y preservado: el calendario de Juntas queda activo pero condicionado por variables; workflow final igual a default. |
| `e9f66599` | `Cache Turso platform checks per isolate` | **Integrado** en `workers/source-import-gateway.mjs` (caché de 60 s solo para verificaciones exitosas, fallos nunca cacheados). |
| `95aa8fc7` | `Fix duplicate Juntas authorization header` | **Integrado** en `scripts/juntas-production.mjs` (Headers.set evita duplicar Bearer). |
| `705c1757` | `Complete the official ministry TLS chain for News` | **Ya presente** idéntico en `config/zerossl-rsa-dv-ssl-ca-2.pem`, README y workflow News. |
| `f52f837b` | `Enable daily Juntas maintenance and document outbox cron` | **Integrado:** se agrega `wrangler.turso-outbox-production.jsonc` con la configuración vigente del outbox. No se modificó cron remoto. |
| `0570fc10` | `Fix outbox cron binding and redact private contacts in Juntas payloads` | **Integrado:** redacción de contactos privados en `lib/public-source-import.ts`, fix `randomUUID` del outbox, documentación y test de redacción; se conserva la variante más nueva del worker de outbox. |
| `b242c57f` | `Use focused regression test for contact redaction` | **Integrado:** `lib/private-contact-redaction.test.ts`. |
| `a3efe18d` | `Retry transient Juntas receiver failures in production` | **Integrado** en `scripts/import-juntas-checkpoint.mjs` y `scripts/juntas-production.mjs` (solo errores transitorios 502/503/504 o red; nunca ACK ambiguo). |
| `8b00259c` | `Allow four retries for public lock contention` | **Integrado** en los mismos archivos (máximo 4 reintentos acotados). |
| `da36a2c6` | `Probe CeNET before import and skip while the source is unavailable` | **Ya presente** y preservado en el workflow diario final. |
| `b68c963f` | `Restore Turso identity check for Juntas production` | **Integrado** en `scripts/juntas-production.mjs` (backend `turso`, DB privada `01a2452c…`). |
| `a1127c14` | `Fix duplicated Authorization header in Juntas gateway calls` | **Integrado** en `scripts/juntas-production.mjs`, junto con `95aa8fc7`. |
| `c41ef6b1` | `fix(news): evita que un despacho manual bloquee las ejecuciones programadas` | **Integrado** en el workflow News final (concurrencia separada por evento). |
| `1d6844d3` | `feat(automations): coordina ciclos programados con guardas y dedupe` | **Integrado/preservado** en los workflows diarios y de Juntas/News finales (cycle guards, dedupe, entradas internas). |
| `8b6d60cc` | `fix(workflows): evidencia de sincronización completa y guarda de ledger` | **Integrado/preservado** en workflows activos y pruebas de workflow; exige evidencia completa y valida `codeSha` del ledger. |
| `52018eca` | `fix(workflows): acepta lote Juntas PARTIAL válido con evidencia y lease cerrado` | **Integrado** en el workflow de Juntas final. |
| `af206454` | `fix(workflows): restaura automatizaciones Turso sin levantar freeze D1` | **Integrado** en los workflows activos y prueba de workflow: las automatizaciones Turso no dependen de `D1_TURSO_MIGRATION_FREEZE`; los workflows D1 legacy sí lo exigen. |

### 3.2 Commits merge (14)

`21c26250` (#5), `29bc97ab` (#11), `7a55f2a3` (#35), `573d5f05` (#37), `333d9900` (#38), `5a85390e` (#39), `f9434394` (#40), `59a390c7` (#41), `3e411ee6` (#43), `1f58fcf8` (#44), `a0451be5` (#49), `7d2877eb` (#52), `3968ba63` (#53): **merges de PR sin cambios propios** (29bc, 21c2, etc. combinaciones de commits ya evaluados; se conserva su efecto final).

`5b4d2752` (#42, merge de CeNET auto-recovery): tiene una resolución propia en `scripts/juntas-production.mjs`; su resultado está incluido en la versión final copiada de default.

## 4. Evidencia de que no se pierde funcionalidad publicada

1. **Ancestros verificados:** `ae17d2cf` y `29236a12` son ancestros de `HEAD`; la rama incluye todos los commits desplegados y las 4 correcciones de estabilización + documentación.
2. **Cero archivos eliminados respecto de la versión desplegada:** `git diff --diff-filter=D --name-only ae17d2cf..HEAD` devuelve 0. Los 58 archivos modificados/agregados son exclusivamente: workflows y guards de consolidación, correcciones de ledger/reintentos/redacción, configuración de Workers, y los cambios de estabilización ya auditados (SIME, FDCI, clima, superficies, tests).
3. **Componentes publicados intactos:** no se modificaron `app/admin/**`, `components/admin*`, `lib/admin*.ts`, `app/api/admin/**`, `lib/news-retention.ts`, `workers/news-source-receiver.mjs`, `workers/turso-public-owner.mjs`, `lib/community.ts` ni las rutas públicas/Admin 3.0. La retención News 48 h y la comunidad con premoderación se conservan en su versión del linaje desplegado.
4. **Workflows activos/D1 legacy idénticos a default:** `daily-production-sources.yml`, `news-discovery.yml`, `juntas-maintenance-production.yml`, `comunicados-daily-production.yml`, `fdci-gateway-import.yml`, `notices-reminders.yml`, `cenet-import.yml`, `fdci-import.yml`, `fdci-static-catalog-pilot.yml`, `infd-import.yml`, `juntas-import.yml`, `materialize-notifications.yml`, `push-dispatch-external.yml`, `sime-import.yml`, `turso-news-canary.yml` y `cloudflare-quota-gate.yml` tienen contenido idéntico a la rama predeterminada actual.
5. **Únicos archivos ausentes respecto de default:** 7 assets antiguos de logo/favicon (`public/docentetuc-logo.*`, `public/favicon.*`, iconos antiguos) reemplazados en el linaje desplegado por `/brand/*` (con pruebas `lib/pwa-brand.test.ts` aprobadas), y el test antiguo `scripts/cloudflare-resource-analytics-report.test.mjs` incompatible con la versión más nueva del reporte del linaje desplegado. No son funcionalidades de producción.
6. **Referencia de publicados:** `app/docente-app.tsx` solo difiere de `ae17d2cf` por la mejora de estabilización FDCI (`fdciCatalogSummary`, aviso y contexto de vacío), no por una regresión de la rama default.
7. **Pruebas de compatibilidad de workflows:** `pnpm test` incluye `daily-production-workflow`, `d1-writer-workflow-freeze`, `verify-d1-writer-freeze`, `turso-batch-workflow`, `workflow-turso-targets` y `import-sime`; todas aprobadas.

## 5. Compatibilidad con SHA aprobados, ledgers y Workers

### 5.1 SHA aprobados y ledgers (solo lectura; no modificados)

| Fuente / flujo | SHA aprobado vigente | Ledger actual | Relación con integración |
|---|---|---|---|
| SIME diaria | `8ea15df8d30c742f63204ddbd48d8321c3dfd055` | `sime.json`: `codeSha` igual, gen. 1413, `pending=1`, `lastSuccessAt=2026-12-16T04:15:14.922Z`, `halted=false` | Workflow idéntico a default; script se ejecuta desde el SHA aprobado, no se intervino SIME. |
| INFoD diaria | `088b1dc8abf248d9c93d56157f797154b14deefa` | `infd.json`: `codeSha` igual, gen. 236, `pending=0`, `lastSuccessAt=2026-12-19T15:26:32.995Z` | Workflow idéntico a default; compatible. |
| CeNET diaria | `7a55f2a3926c16a9143326b9d692ef1002c1d1fb` | `cenet.json`: `codeSha` igual, gen. 247, `pending=0`, último éxito `2026-12-18T16:27:52.356Z` | Workflow idéntico a default; probe HTTP 500 omite importación sin escribir. |
| Noticias | `02d1e2d898996c83018393cfd8fe7700a9024b60` | `news.json`: `codeSha` igual, gen. 334, `pending=0`, último éxito `2026-12-19T16:03:51.080Z` | SHA es ancestro de la integración; se conserva retención y receptor News. |
| Juntas mantenimiento | `bc877a675fae8897733549f17aa21af18c9bb2c5` | checkpoints Juntas en Turso privado; `JUNTAS_PRODUCTION_ENABLED=true`, `JUNTAS_DAILY_ENABLED=true` | Workflow idéntico a default; scripts de Juntas portan los reintentos y chequeo de identidad finales. |
| FDCI gateway | variable `FDCI_IMPORT_APPROVED_SHA` no modificada; `FDCI_WORKFLOW_ENABLED=true`, `FDCI_AUTOMATION_ENABLED=false` | control FDCI `HALTED` en Admin | Workflow final default; no se tocó FDCI ni su variable. |
| Comunicados legacy | `COMUNICADOS_APPROVED_SHA=b6d2864e…`, `COMUNICADOS_DAILY_ENABLED=false` | no se modificó | Workflow final default con freeze D1 y quota gate. |

**Compatibilidad:** los workflows activos de integración son byte-equivalentes a los de default, por lo que continúan aceptando exactamente los SHA actuales y sus guardas de ledger (`state.data.codeSha === APPROVED_SHA`). Los scripts locales más nuevos del linaje no se usan hasta que el propietario apruebe un SHA nuevo; en ese caso el procedimiento de transición usa `saveTransition` y no reinicia colas. No se cambió ninguna variable, secreto ni ledger.

### 5.2 Workers y configuraciones

| Worker / componente | Versión desplegada / referencia | Evidencia de preservación |
|---|---|---|
| Web `docentetuc` | `d3df7142…`, tag `ae17d2cf` | Ancestro directo de la rama; sin archivos eliminados; build local OK. |
| News Worker `docentetuc-news-production-1-2` | versión `ac8c5808…`, tag `02d1e2d8…` | `02d1e2d8` es ancestro; `workers/news-source-receiver.mjs` conserva retención 48 h y estado; no se sobrescribió con la variante default más vieja. |
| Sources Worker `docentetuc-sources-1-2` | versión `8b9392d3…` | Se conserva contrato de bindings; se agrega cache de identidad/cuota de default, sin cambios de variables ni deploy. |
| Juntas Worker | `wrangler.juntas-production.jsonc` | `workers_dev: true`, necesario para el endpoint `docentetuc-juntas-1-2.possee41.workers.dev`; bindings Turso privados y gates preservados. |
| Outbox Worker | `wrangler.turso-outbox-production.jsonc` + `workers/turso-public-catalog-outbox.mjs` | Configuración de producción copiada; conserva `TURSO_OUTBOX_SYNC_ENABLED=true` y cron `*/10`; fix `randomUUID` aplicado. |
| Fuentes / infraestructura | `wrangler.cloudflare.jsonc`, migraciones, `turso/**` | No modificados en consolidación; Turso sigue siendo autoridad productiva. |

## 6. Resultados de pruebas

| Comprobación | Resultado |
|---|---|
| `pnpm test` (suite del proyecto: `lib/*.test.ts` + scripts de migración/automatización/Workers) | **1.033/1.033 aprobadas**, 0 fallos |
| `node --test workers/*.test.mjs` | **63/63 aprobadas**, 0 fallos |
| `node --experimental-strip-types --test lib/*.test.ts` | **845/845 aprobadas**, 0 fallos |
| `pnpm exec tsc --noEmit` | OK |
| ESLint focalizado de archivos modificados | OK |
| `pnpm build` | OK |
| Pruebas de estabilización previas | 906/906 preservadas (844 lib + 62 workers antes de sumar 2 pruebas de regresión nuevas) |

Logs: `.wrangler/consolidation-pnpm-test-final.log`, `.wrangler/consolidation-workers-final.log`, `.wrangler/consolidation-lib-tests.log`, `.wrangler/consolidation-focused-tests.log`, `.wrangler/consolidation-build.log`, `.wrangler/consolidation-merge-preview.txt`.

## 7. Dictamen GO / NO-GO

- **GO técnico** para `integration/consolidacion-20261219` como candidata de integración auditada: contiene el linaje publicado, las mejoras de estabilización, las correcciones vigentes de default evaluadas individualmente y todas las pruebas/build en verde.
- **NO-GO para push, fusión remota o despliegue** sin autorización independiente: no se modificó default remoto, no hubo push ni deploy, no se cambiaron secretos/variables/cron/reglas/bases/ledgers. El merge local autorizado quedó completado en `43be7475`.
- **Pendiente antes de un futuro despliegue autorizado:** ejecutar la verificación autenticada con el propietario según `docs/PROTOCOLO-VERIFICACION-AUTENTICADA-2026-12-19.md`; mantener el congelamiento de nuevos despliegues y la recuperación automática de SIME; revisar la matriz de workflows de la sección 8.5.
- **Presupuesto adicional:** USD 0; solo consultas GitHub/Turso de solo lectura y pruebas locales.

## 8. Cierre de integración local (merge y conflictos)

**Merge local:** `43be7475` (padres `eee35f59` y `3968ba63`). **Rama:** `integration/consolidacion-20261219`.  
**Commits de cierre:** `43be7475` (merge), `83872b4e` (incluye test de reporte en `pnpm test`) y el commit documental de este informe.  
**Estado remoto:** sin push, sin modificación de default, sin despliegue.

### 8.1 Resolución individual de los 15 conflictos

Todos los conflictos se resolvieron tomando la versión del linaje desplegado/candidata (`ours`), salvo dos archivos donde además se incorporaron mejoras vigentes de default sin perder la versión más nueva:

| # | Archivo en conflicto | Resolución y justificación |
|---|---|---|
| 1 | `.github/workflows/turso-public-catalog-migrate.yml` | **Ours.** Workflow ampliado del linaje (D1/Turso, batch, export, diagnóstico, rollback, inventario) es superconjunto del flujo acotado de default. Se mantienen gates, SHA y entradas. |
| 2 | `app/docente-app.tsx` | **Ours.** UI 1.3, Admin/navegación, FDCI, clima/reloj, cuentas y búsqueda del linaje. La mejora de orden `SIN_CUPO` de default ya está incorporada en la versión más nueva. |
| 3 | `lib/news-discovery.ts` | **Ours.** Ventana de retención de 48 h y defensa contra reinserción de artículos antiguos; default conservaba 45 días. |
| 4 | `lib/news-editorial.ts` | **Ours.** Incluye activos internos del banco editorial de noticias; default no los tenía. |
| 5 | `lib/official-publication.ts` | **Ours.** Vigencia por fechas exactas SIME, multi-cargo, horas y etiquetas oficiales; default mantenía lógica antigua basada en `abierto`. |
| 6 | `lib/sime-publications.ts` | **Ours.** Normalización de fechas oficiales, multi-cargo y estado; default conservaba la variante anterior. |
| 7 | `lib/training.ts` | **Ours.** Es superconjunto: conserva todo lo de default más inscripciones, cupo cero, FDCI y recordatorios del linaje. |
| 8 | `scripts/check-d1-free-budget.mjs` | **Ours.** Política más nueva con reservas por brechas no observadas, recibos previos y picos por intervalo; default era la versión base de diciembre 2. |
| 9 | `scripts/check-d1-free-budget.test.mjs` | **Ours.** Pruebas de la política más nueva y fail-closed. |
| 10 | `scripts/cloudflare-resource-analytics-report.mjs` | **Ours + mejora default.** Se conserva presupuesto por brechas, diagnóstico, escritura de archivo y Workers/DO/storage; se agrega `d1.status` (`OK`/`UNAVAILABLE`), `groups/byDatabase` explícitos y `safeToStart` condicionado, preservando la semántica de analítica parcial de `2de0bb43`. |
| 11 | `scripts/daily-sources.mjs` | **Ours.** Incluye ciclos automáticos coordinados, disposición de reintentos y deduplicación de SIME; default no tenía el coordinador. |
| 12 | `scripts/news-html-extractor.mjs` | **Ours.** Ventana de retención 48 h; default usaba 45 días. |
| 13 | `scripts/news-via-receiver.mjs` | **Ours.** Acepta ACK de retención de artículo antiguo y conserva validaciones de creación/actualización; default no lo contemplaba. |
| 14 | `scripts/reminders-worker.test.mjs` | **Ours + mejora default.** Conserva prueba de configs production y canary; agrega aserciones de default: producción con `AUTH_DATABASE_BACKEND=turso` y sin binding D1. |
| 15 | `workers/news-source-receiver.mjs` | **Ours.** Incluye estado News, retención física de 48 h y propagación de fallo de purga; default no tenía la retención. |

**Archivo autoincorporado desde default:** `scripts/cloudflare-resource-analytics-report.test.mjs` (6 pruebas) se conserva y se agregó a `pnpm test` en `83872b4e`. Las pruebas de estado parcial y D1 del reporte pasan con la versión combinada.

### 8.2 Evidencia de resolución

- `git diff --stat eee35f59..HEAD` (excluyendo documentación): solo `scripts/cloudflare-resource-analytics-report.mjs` (+5/−2), `scripts/cloudflare-resource-analytics-report.test.mjs` (nuevo), `scripts/reminders-worker.test.mjs` (+4) y `package.json` (+1 línea de test). Ningún otro archivo cambió respecto de la candidata auditada.
- `git ls-files -u` vacío; `git merge-tree --write-tree --name-only HEAD origin/fix/navigation-community-1.1` termina en 0 y sin conflictos.
- `origin/fix/navigation-community-1.1` es ahora ancestro de `HEAD`; `eee35f59`, `29236a12` y `ae17d2cf` siguen siendo ancestros.
- Cero archivos eliminados respecto de `ae17d2cf`.
- Pruebas focalizadas de conflictos (reporte, presupuesto, reminders, workflow safety, freeze, SIME/Juntas): todas verdes.

### 8.3 Reconciliación final de los 48 commits

El inventario completo, uno por uno, está en `docs/INVENTARIO-CONSOLIDACION-48.json` (48 entradas únicas; 34 no-merge + 14 merge; sin hashes faltantes ni duplicados). Resumen contable:

| Resultado | Cantidad |
|---|---:|
| `integrated` (portado/preservado) | 20 |
| `integrated_selective` (portado selectivamente) | 4 |
| `preserved` (calendario Comunicados deshabilitado) | 1 |
| `already_present` (ya presente/equivalente) | 5 |
| `superseded` (superado por versión más nueva/default posterior) | 3 |
| `rejected` (regresión de comunidad) | 1 |
| **Subtotal no-merge** | **34** |
| `merge_no_own_changes` | 13 |
| `merge_resolution_preserved` | 1 |
| **Subtotal merge** | **14** |
| **Total** | **48** |

### 8.4 Verificación final ejecutada sobre el resultado

| Comprobación | Resultado |
|---|---|
| `pnpm test` | **1.039/1.039**, 0 fallos (incluye `lib/*.test.ts`, scripts de migración/automatización/Workers y nuevo test de reporte) |
| `node --test workers/*.test.mjs` | **63/63**, 0 fallos |
| Suite focalizada de seguridad/automatización (cuotas, freeze, reporte, workflow, SIME, privacidad, release guard) | **71/71**, 0 fallos |
| `pnpm exec tsc --noEmit` | OK |
| ESLint focalizado | 0 errores (4 advertencias preexistentes de variables sin usar en `sime-publications.ts` y reporte) |
| `pnpm build` | OK |
| Base de estabilización | 906/906 preservadas y ampliadas |

Logs: `.wrangler/consolidation-final-pnpm-test.log`, `.wrangler/consolidation-final-workers-tests.log`, `.wrangler/consolidation-final-security-tests.log`, `.wrangler/consolidation-final-build.log`, `.wrangler/consolidation-merge-preview-final.txt`.

### 8.5 Estrategia de incorporación remota y workflows que podrían activarse

**Orden propuesto (requiere autorización independiente; no ejecutado):**

1. **Push autorizado de la rama local** `integration/consolidacion-20261219` (sin force) a un remoto/PR de revisión.
2. **CI automática esperada en el push de la rama:** `d1-independence-audit.yml` y `turso-automation-audit.yml` (ambas `contents: read`, sin secretos, sin deploy; corren tests/build/tsc/lint). `turso-automation-audit.yml` también corre en PR hacia default. Si no se desea consumo de Actions, la alternativa es revisar el diff local antes del push; no se propone desactivar workflows.
3. **Workflows inertes en push a esta rama:** los que filtran `feat/1.2-sync-integration`, `feat/turso-secondary-db`, `codex/cloudflare-analytics-check-20261202` o `candidate/turso-stage7-consolidated-20261202` no se disparan. Los `workflow_dispatch` (incluidos FDCI, Comunicados legacy, canary News, migración, owner preflight y recordatorios) requieren ejecución manual y no se activan.
4. **Automatizaciones productivas existentes:** `daily-production-sources` (`7 9`, `7 10`, `37 10` UTC), `juntas-maintenance-production` (`7 11` UTC) y `news-discovery` (`47 11,23` UTC) corren desde la rama predeterminada. Al fusionar, su contenido queda idéntico al de default actual y sus variables/aprobaciones/ledgers no cambian, por lo que SIME, INFoD, CeNET, Juntas y News continúan sin interrupción. No hay `schedule` nuevo en la integración.
5. **Merge a default mediante PR protegido** (sin force, con revisión y checks). Como default ya es ancestro, no hay conflictos de merge; se preserva la historia con merge commit o fast-forward autorizado según reglas de rama.
6. **Después del merge, recién con autorización separada:** desplegar la versión web con build del commit final, `keep_vars`, verificación de bindings y promoción controlada; no aplicar migraciones (no hay cambios de esquema en esta consolidación).

**Rollback del código/workflows:** mantener registrados los SHA previos (`3968ba63` en default y `ae17d2cf`/versiones activas de Workers). Antes de desplegar, conservar la versión web actual `d3df7142-56e5-4562-9e24-d1e38e9282d1` y su deployment como rollback; un rollback de Worker es promover la versión previa al 100 %, sin tocar bases. Un rollback de rama se hace con un commit de reversión autorizado (nunca force-push ni reescritura), manteniendo automatizaciones y ledgers intactos. No hay cambios de datos/ledgers que revertir.

### 8.6 Verificación autenticada con el propietario

Queda preparada en `docs/PROTOCOLO-VERIFICACION-AUTENTICADA-2026-12-19.md`: sesión Google del propietario, 16 secciones Admin y públicas, evidencia sanitizada, paridad Noticias posterior a purga, sin compartir cookies/secretos, sin escrituras reales no autorizadas. Debe ejecutarse después de la publicación autorizada y antes de cerrar la etapa de estabilidad de 7 días.
