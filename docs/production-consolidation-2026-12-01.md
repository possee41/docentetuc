# Consolidación productiva única — 30/11/2026

**Estado: aceptada como referencia productiva el 30/11/2026 a las 22:14 UTC.
Commit desplegado `3b55490`; versión `d3afb2c1-a22e-436b-817c-9914a44157a4`.
No requiere nuevo despliegue. Sin migraciones aplicadas, sin Durable Objects
nuevos y sin reactivar Noticias.**

## 1. Base y estrategia

La versión productiva `d3bba697` se construyó desde el commit `200533a`, que no
contenía Noticias, Comunicados recientes, Padrones ni la línea 1.2 completa. La
línea 1.2 (`789d6aa`) sí las contenía, pero no incluía las mejoras de IA/búsqueda
y el tablero paginado de Comunicados del commit productivo.

Se consolidó una sola rama:

- Rama: `release/production-consolidated-20261130`
- Base funcional 1.2: `789d6aa`
- Merge del commit productivo: `200533a`
- Merge commit: `f465e04`

No se reemplazó la app por una versión parcial: se fusionaron ambas líneas y se
resolvieron los conflictos preservando IA, Noticias, Comunicados y Padrones.

## 2. Funcionalidades recuperadas

| Área | Estado |
|---|---|
| Noticias públicas y panel editorial | Recuperados desde `f6d2f36` |
| Publicación automática News-only | Incluida (`lib/news-auto-publish.ts`, gateway optimizado) |
| 13 noticias publicadas | Intactas en D1; automatización sigue suspendida |
| Comunicados | Tablero paginado + filtros recientes + dos días |
| Padrones | Cuatro tarjetas oficiales (`components/padrones-section.tsx`) |
| IA | Búsqueda web productiva + contexto de Noticias editoriales |
| Comunidad / navegación | Conservadas del commit productivo |
| Capacitaciones / SIME | Comportamiento de la línea 1.2 conservado |

### SIME

La mejora `d120885` (catálogo SIME refactorizado) **no se aplicó**: su cherry-pick
reescribía bloques completos de `app/docente-app.tsx` y entraba en conflicto con
la app consolidada. No es una regresión respecto de la versión base 1.2; queda
como integración posterior si se autoriza. No se introdujo código muerto.

## 3. Auditoría de Comunicados: 48 vs 232

Consulta de solo lectura a `docentetuc-db`:

| Categoría | Filas |
|---|---:|
| Comunicados | **48** |
| Padrones | 3.454 |
| Llamados abiertos | 1.288 |
| Actos de designación | 11 |
| Clasificación pendiente | 6 |
| Resoluciones | 2 |

Los 48 son los Comunicados efectivamente almacenados y accesibles. De ellos, 44
tienen fecha y se muestran como avisos; los otros 4 son filas contenedoras legacy
`padrones:com-*` sin fecha que el tablero omite por diseño. Los 232
informados no están materializados en `publications`: corresponden al listado
upstream (archivos/carpetas, duplicados o entradas sin entidad de aviso
reconocida). El importador solo persiste avisos oficiales parseables.

Conciliación segura (no ejecutada): inventario de solo lectura del Drive de
Juntas, comparación por `external_id`/`normalized_url` contra los 48 y reporte de
faltantes; cualquier importación masiva requiere autorización y no debe crear
filas duplicadas.

## 4. PublicSnapshot — auditoría y recuperación segura

- `0bc583a` introdujo snapshots públicos con Durable Object `PublicSnapshot`.
- El commit productivo `200533a` agregó
  `deleted_classes: ["PublicSnapshot"]` a `wrangler.cloudflare.jsonc`.
- La versión activa `d3bba697` no expone el handler `PublicSnapshot`.
- La configuración consolidada **elimina** `durable_objects` y `migrations`: así
  un deploy no crea ni borra clases DO automáticamente. `keep_vars: true` conserva
  secretos y variables.

Procedimiento seguro para recuperarlo (requiere autorización separada y ventana
controlada):

1. Verificar en Cloudflare el estado del namespace/clase y que no haya objetos
   activos.
2. Restaurar el código y binding `PUBLIC_SNAPSHOT -> PublicSnapshot`.
3. Desplegar **una vez** con una migración `new_sqlite_classes`/`new_classes`
   explícita; nunca combinar `deleted_classes` y `new_classes`.
4. Repoblar snapshots desde D1 con el procedimiento de la funcionalidad original.
5. Verificar handler, lectura y rollback; no borrar la clase automáticamente.

No se ejecutó ninguno de estos pasos.

## 5. Control previo de release

`scripts/verify-production-release.mjs` + `config/production-release.json`:

```powershell
node scripts/verify-production-release.mjs --deploy-sha <sha>
```

Falla ante:

- endpoint o archivo de funcionalidad faltante;
- cambio no autorizado en migraciones (hash del conjunto completo);
- cambio de binding D1, `keep_vars`, crons o aparición de DO/migraciones;
- workflow con `wrangler deploy` sin `concurrency`;
- `--deploy-sha` que no descienda de la rama de integración.

Resultado actual: `PRODUCTION_RELEASE_OK 24 files, 34 migrations`.

## 6. Configuración web consolidada

`wrangler.cloudflare.jsonc`:

- `keep_vars: true`, `preview_urls: false`.
- D1 `docentetuc-db` (`baaf5886…`).
- Crons de mantenimiento `1 * * * *` y `2-57/5 * * * *`.
- Sin `durable_objects` ni `migrations`.
- Variables de IA, push y legacy preservadas.

## 7. Verificación

| Control | Resultado |
|---|---|
| `lib/*.test.ts` | **599/599** |
| Suites de Noticias | **30/30** |
| `tsc --noEmit` | 0 |
| Build + prepare-worker | 0 |
| Control de release | OK (24 archivos, 34 migraciones) |

## 8. Entrega final de Comunicados

Se integró el commit `5c9faf1` de `local/comunicados-final-paginacion` (y su guía
`bcdf254`):

- `/api/boards/comunicados` ahora pagina de verdad: `LIMIT 21` con cursor de 20.
- Se elimina el endpoint de 200 registros y el filtro histórico incorrecto.
- `app/docente-app.tsx` usa paginación de servidor, rango 7/30/todos, Junta y
  búsqueda; se eliminó la sección cliente duplicada.
- `lib/comunicado-documents` y pruebas asociadas quedan incluidas.

Resultado D1: 48 Comunicados reales; el endpoint ya no promete 200.

Se incorporaron además `cfd4f61` (paginación real y eliminación del filtro
reciente obligatorio), `0455f79` (diagnóstico de sincronización) y `d0b4c29`
(fechas publicadas en encabezados inline). La reparación de `d0b4c29` se concilió
con la implementación avanzada de `lib/junta-notices.ts`: se conservaron título,
clave estable y compatibilidad de IDs, agregando la extracción de fecha inline
solo como fallback. No se reemplazó el archivo.

Verificación: `/api/boards/comunicados?range=all` pagina de 20 en 20 y recorre las
48 filas; la UI muestra 44 avisos con fecha (mínimo 28/10/2026) y omite las 4
filas contenedoras legacy sin fecha. Las pruebas usan la consulta real y el cursor.

## 9. Auditoría de workflows

Workflows incorporados por el merge, sin activar ninguno nuevo:

| Workflow | Estado |
|---|---|
| `news-discovery.yml` | Activo de producción; Cron 08:47; Noticias sigue suspendida por variable |
| `comunicados-daily-production.yml` | Activo de producción; 08:07 |
| `daily-production-sources.yml` | Activo de producción; 06:07/07:07/07:37 SIME/INFoD/CeNET |
| `daily-public-sources.yml` | Manual |
| `fdci-gateway-import.yml` | Manual; Cron comentado |
| `juntas-maintenance-production.yml` | Manual; Cron comentado |
| `fdci-static-catalog-pilot.yml` | Manual |
| `materialize-notifications.yml`, `notices-reminders.yml` | Manual; Cron comentado |
| `cenet/infd/juntas-import.yml` | Manual; Cron comentado |
| `build/lint/official-source-check` | Solo push a rama aislada; sin deploy |
| `news-candidates.yml` | **Eliminado**: flujo legacy con D1 directo, ausente en producción |

No se activó ni alteró ningún horario. El único cron activo es el transicional
`*/5 * * * *` que ya tenía producción; con `LEGACY_SYNC_PAUSED=true` y
`PUSH_DISPATCH_MODE=disabled` se resuelve como `push-disabled`, sin retención ni
despacho real. No se agregaron `1 * * * *` ni `2-57/5 * * * *`.

## 10. Variables de IA, push y mantenimiento

La versión desplegada expone `AI_PROVIDER=gemini`,
`AI_MODEL=gemini-3.5-flash-lite`, `AI_WEB_SEARCH_ENABLED=0`,
`LEGACY_SYNC_PAUSED=true` y `PUSH_DISPATCH_MODE=disabled`; los secretos de
IA/push no se tocaron. La configuración usa `keep_vars: true` para no sobrescribir
secretos ni variables ajenas al release.

El config conserva el cron transicional `*/5 * * * *` de producción, con
`LEGACY_SYNC_PAUSED=true` y `PUSH_DISPATCH_MODE=disabled`. `runScheduledTask` lo
mapea a `push-disabled`; no activa retención ni despacho real. No se agregaron los
crons `1 * * * *` ni `2-57/5 * * * *` para no alterar automatizaciones.

## 11. Control previo reforzado

`verify-production-release.mjs` ahora exige además:

- `HEAD` exacto al SHA autorizado;
- árbol de trabajo limpio (archivos rastreados);
- actualización y existencia de `origin/release/production-consolidated-20261130`;
- crons exactos y binding D1 exacto;
- inventario no vacío de `dist/server/worker-entry.mjs`, `dist/server/index.js` y
  `dist/client/_next/static`;
- pruebas funcionales de Noticias, admin, público, padrones y recuperación;
- ausencia de workflows de deploy sin `concurrency`;
- SHA de deploy descendiente de la rama de integración.

## 13. Despliegue ejecutado

- Fecha: 30/11/2026, 22:14 UTC (19:14 ART).
- Commit desplegado: `3b554900e2289d20804b2d193f2438994f2ade78`.
- Etiqueta: `production-web-2026-11-30`.
- Versión: `d3afb2c1-a22e-436b-817c-9914a44157a4`.
- Config: `wrangler.cloudflare.jsonc`, solo web; sin Durable Objects ni migraciones.
- Guard: `HEAD = SHA autorizado = SHA de deploy = 3b55490`; artefacto no vacío;
  34 migraciones inventariadas; pruebas funcionales OK.

Artefacto construido y desplegado:

| Archivo | Bytes | SHA-256 |
|---|---:|---|
| `dist/server/worker-entry.mjs` | 1.264 | `4cf910bbce2246ad54acacd9af69aaf39625abb1860bdcdba93384d2e57f80c1` |
| `dist/server/index.js` | 258.837 | `56b09c216d6bd71ca7182d2b309d4bcd2bf15802b7ea8749e888b00d2bf1c27f` |
| `dist/client/_next/static` (28 archivos) | 1.411.059 | `6e41023ea9baf9d85f4cef7c94cba6fc6d25cc65c1fac5e523caa83a74895731` |

Paridad remota comprobada: dos chunks descargados desde
`https://docentetuc.com.ar` coinciden byte a byte con el artefacto local
(`index-UQGRNbke.js` → `b6489a96…`; `app-elements-H_Dr48wG.js` → `d8ccfb80…`).

Comandos ejecutados:

```powershell
node scripts/run-framework.mjs build
node scripts/prepare-worker.mjs
node scripts/verify-production-release.mjs --authorized-sha 3b55490 --deploy-sha 3b55490 --fetch
node node_modules/wrangler/bin/wrangler.js deploy -c wrangler.cloudflare.jsonc
```

### Incidente controlado del primer intento

El primer despliegue (22:06 UTC) usó una versión intermedia del config que
agregaba los crons `1 * * * *` y `2-57/5 * * * *`. Se detectó de inmediato y se
reemplazó a las 22:14 UTC por la configuración definitiva, que conserva solo el
cron transicional `*/5 * * * *` con `LEGACY_SYNC_PAUSED=true` y
`PUSH_DISPATCH_MODE=disabled`. No se ejecutó retención (su próxima ventana era
23:01). El cron de push de las 22:10 produjo una excepción
(`scriptThrewException`), sin crear notificaciones ni entregas: `notifications`
siguió en 4.712, `push_deliveries` en 92 y la última entrega registrada es del
28/09/2026. Después de las 22:14 no hubo errores ni `exceededResources`.

## 14. Verificación productiva

| Comprobación | Resultado |
|---|---|
| Inicio `/` | 200; bloque “Últimas noticias” con 3 tarjetas |
| Noticias | 13 publicadas; página 0 = 12, página 1 = 1 |
| Panel admin | `/api/admin/news` = 401; `/admin` = 404 sin sesión (protegido) |
| Comunicados API | 20 + 20 + 8 = 48; cursor real |
| Comunicados UI | 20 + 20 + 4 = 44 avisos con fecha; mínimo 28/10/2026; 21 anteriores al 20/11 |
| Padrones | 200; 50 por página con cursor; 3.454 en D1 |
| SIME / Capacitaciones | Cargan con aviso de fuente desactualizada y 0 resultados actuales; es estado de datos, no fallo de deploy |
| Comunidad | 200; sin conversaciones todavía |
| IA | Panel abre; `/api/ai` = `configured:true`; `/api/ai/chat` = 401 sin sesión |
| Búsqueda | `/api/search?q=docente` = 200, 20 resultados |
| App pública | `/api/public-app` = 200, 400 publicaciones |
| Errores post-deploy | 0 en la ventana 22:29–22:44 UTC |
| CPU post-deploy | 93 solicitudes; p50 3,7 ms; p99 171,9 ms; sin 1102 |
| Noticias automáticas | `NEWS_PRODUCTION_ENABLED=false`, `auto_publish_enabled=0`, gateway 503 |
| D1 | 34 migraciones; `juntas_import_applied=0`; `import_gate_lease=0`; snapshots=1 |

Uso diario y cuotas Free (30/11/2026):

| Métrica | Uso | Límite Free |
|---|---:|---:|
| Solicitudes Worker | 2.878 | 100.000/día |
| Filas D1 leídas | 1.448.355 | 5.000.000/día |
| Filas D1 escritas | 683 | 100.000/día |
| Almacenamiento D1 | 19,3 MB | 5 GB |
| Errores | 6, todos antes de las 22:14 | — |

Los 6 errores diarios fueron 5 `exceededResources` a las :00 entre 17:00 y 21:00
(comportamiento previo al release) y 1 `scriptThrewException` a las 22:10 durante
el primer intento. La ventana posterior al deploy no registra errores. El p99 de
CPU es alto y conviene vigilarlo, aunque no produjo 1102 ni `exceededResources`
después de las 22:14.

## 15. Rollback y continuidad

Rollback de código, sin tocar D1:

```powershell
node node_modules/wrangler/bin/wrangler.js rollback d3bba697-4634-4ee0-b3b6-6696511d7ab9 --name docentetuc
```

La versión anterior es `d3bba697-4634-4ee0-b3b6-6696511d7ab9` (commit `200533a`).
El rollback restaura el código, no los datos. Mantener el cron `*/5` con
`PUSH_DISPATCH_MODE=disabled` y `LEGACY_SYNC_PAUSED=true`; no restaurar D1 ni
aplicar migraciones.

Estado para el siguiente LLM:

- Rama: `release/production-consolidated-20261130`.
- Commit desplegado: `3b55490` (etiqueta `production-web-2026-11-30`).
- Versión activa: `d3afb2c1-a22e-436b-817c-9914a44157a4`.
- Documento posterior al deploy: el commit que contiene esta sección; no cambia
  el código desplegado.
- Pendientes independientes: mejora SIME `d120885`; recuperación de
  PublicSnapshot con migración explícita; reparación de sincronización de
  Comunicados; decisión sobre reactivar Noticias (hoy bloqueada).
- No hacer: migraciones, importaciones masivas, cambios de Durable Objects,
  activar `1 * * * *`/`2-57/5 * * * *`, ni desplegar sin repetir el guard con
  `HEAD = SHA autorizado = SHA de deploy`.

## 16. Referencia productiva aceptada

La release consolidada fue aceptada como nueva referencia productiva. Queda
fijada, sin nuevos despliegues:

| Referencia | Valor |
|---|---|
| Commit de código desplegado | `3b554900e2289d20804b2d193f2438994f2ade78` |
| Etiqueta | `production-web-2026-11-30` (apunta al commit desplegado) |
| Versión Cloudflare | `d3afb2c1-a22e-436b-817c-9914a44157a4` |
| Config | `wrangler.cloudflare.jsonc`; solo web |

Reglas de continuidad:

1. El código de producción es `3b55490`; los commits posteriores solo pueden
   aportar documentación y no se redespliegan por sí solos.
2. Cualquier trabajo pendiente parte de esta base consolidada, en una rama
   independiente y con autorización explícita de release.
3. No se aplican migraciones, importaciones, cambios de Durable Objects ni de
   automatizaciones como parte de esta tarea.
4. Noticias sigue suspendida: `NEWS_PRODUCTION_ENABLED=false`,
   `auto_publish_enabled=0` y gateway 503.
5. Antes de un futuro deploy, repetir build limpio, `prepare-worker`, guard con
   `HEAD = SHA autorizado = SHA de deploy`, hashes del artefacto y verificación
   productiva completa.
