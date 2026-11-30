# Consolidación productiva única — 30/11/2026

**Estado: preparada y publicada para revisión. No desplegada, sin escrituras D1,
sin migraciones y sin cambios de Durable Objects.**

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

Los 48 son los Comunicados efectivamente almacenados y accesibles. Los 232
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

No se desplegó, no se escribió D1, no se aplicaron migraciones y no se tocaron
Durable Objects ni automatizaciones.
