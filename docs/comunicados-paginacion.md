# Comunicados — paginación real y sincronización

## Estado

- Rama: `local/comunicados-final-paginacion`
- Commit: `5c9faf19d0212eb84b4bf3b76603c0d04a5f8420`
- Despliegue: no realizado.
- Escrituras D1: no realizadas.

## Archivos modificados

- `app/api/boards/comunicados/route.ts`
- `app/docente-app.tsx`
- `lib/board-view.ts`
- `lib/comunicado-documents.ts`
- `lib/comunicados-documents.ts`
- `lib/comunicado-documents.test.ts`

## Cambios

- `/api/boards/comunicados` ahora devuelve 20 registros por página.
- Orden por `COALESCE(source_published_at, '') DESC, id DESC`.
- Cursor estable con formato `source_published_at|id`.
- Filtros aplicados en servidor:
  - período: `7`, `30`, `all`
  - Junta, incluyendo `portalPlacements`
  - búsqueda por título, resumen y Junta
- Se eliminó el bucle que descargaba todas las páginas en cliente.
- La interfaz usa paginación por cursor (Anterior/Siguiente).
- Se conservan referencias oficiales y la distinción entre sincronización incompleta y ausencia de novedades.

## Sincronización

- Producción reportó `Comunicados` en estado `PARTIAL`, con 48 registros.
- La base local de verificación contenía 232 registros.
- La comparación mostró 4 IDs comunes y 0 títulos comunes.
- Diagnóstico: la sincronización permanece incompleta; no se importó masivamente la base local.

## Métricas locales

- Consulta: `SEARCH publications USING INDEX idx_publications_source_external (source=?)` + `USE TEMP B-TREE FOR ORDER BY`.
- Registros por página: 20.
- Pruebas: 317 pasando, 0 fallos.
- Build: completo.

## Activación futura

1. Revisar el commit en la rama publicada.
2. Integrar únicamente los archivos listados.
3. No aplicar migraciones pendientes.
4. No modificar `PublicSnapshot`.
5. Verificar D1 productiva en solo lectura antes de cualquier despliegue.
6. Ejecutar validación visual y de filtros en entorno de prueba.
