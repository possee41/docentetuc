# Etapa 3: catálogo público Turso

Esta página conserva las mediciones y decisiones de Etapa 3. El estado de consumo, los permisos de la Platform API y la protección de cuotas vigentes se actualizan en [`TURSO_STAGE4.md`](./TURSO_STAGE4.md).

## Estado de esta rama

`PUBLIC_APP_BACKEND=turso` ahora selecciona Turso para las consultas públicas de publicaciones: buscador (detalle, filtros y cursor), listados de Juntas, comunicados, padrones y revisiones, noticias (lista, filtros, detalle y fuentes), portada y capacitaciones bajo demanda. Las búsquedas conservan el SQL y los cursores existentes; el límite de 440 sigue siendo solo el conjunto inicial de la portada. El buscador consulta la tabla completa y las capacitaciones tienen un endpoint completo.

El adaptador es solo de lectura. Al elegir Turso, un error remoto responde con indisponibilidad; no abre D1 como fallback. Las rutas privadas de perfiles, sesiones, agenda, guardados, comunidad, recordatorios y relaciones de identidad continúan en D1. La proyección conserva los IDs de publicaciones usados por esas relaciones, sin copiar las relaciones ni tablas de cuenta.

La migración `0002_full_public_catalog.sql` agrega proyecciones para noticias publicadas, sus fuentes públicas, revisiones públicas de Juntas y estado de cobertura de padrones. Excluye borradores, eventos editoriales, autores/aprobadores, leases y JSON interno del importador. Es aditiva. `upgrade-turso-public-catalog.mjs` aplica esa migración a la base de prueba ya inicializada; `initialize-turso-public-catalog.mjs` la incluye para una base vacía.

El Worker aislado sigue apagado por `TURSO_SYNC_ENABLED=false` y no tiene cron configurado. Su sincronización de catálogo verifica metadatos de lectura D1, tiene un límite por ejecución y por día, aplica hashes para omitir filas sin cambios y proyecta únicamente columnas públicas. Ningún sincronizador productivo se modificó.

## Actualidad de los datos y fuente de verdad

La fuente de verdad propuesta para los registros públicos es el proceso oficial que obtiene/normaliza cada fuente; Turso debe recibir esos mismos cambios y tombstones en la misma etapa de confirmación de cada importación. D1 conserva los registros privados y las relaciones por los IDs estables de publicación. Mientras no se conecten esos productores, la proyección desde D1 es solo una réplica de transición y depende de que D1 esté disponible al sincronizar.

El Worker actual es un reconciliador completo de preparación, no una solución de sincronización cada seis horas ni una garantía de tiempo real. No hay cron, hook de importación ni escritura doble productiva activados. Para vacantes e inscripciones inmediatas, cada importador debe publicar en Turso los upserts y eliminaciones después de validar la importación, con una revisión/`updated_at` monotónica por registro. La aplicación de delta debe ser idempotente; si falla, se reintenta desde un outbox/checkpoint por origen y se alerta la antigüedad. La interfaz debe exponer la última sincronización por fuente. Activar esa ruta requiere un cambio separado por sincronizador y una ventana de prueba con rollback.

## Cuotas y costo cero

El SDK de base no expone los contadores de facturación; la Platform API oficial sí ofrece `GET /v1/organizations/{organizationSlug}/usage`. Se preparó `scripts/check-turso-free-usage.mjs`: muestra el uso mensual de filas leídas/escritas y sincronización, el almacenamiento, y devuelve error al llegar al 75% por defecto. Supone Free; si se cambia el plan o los límites publicados, hay que actualizar el script. La comprobación remota aún no se ejecutó porque las credenciales presentes son tokens de base de datos.

Para habilitarla, hace falta un token de Platform API **limitado a la organización `possee41` y con scope `org:read`**. Turso documenta ese scope para API tokens de organización y la ruta de consulta de uso. No alcanza con un token SQL read-only; tampoco hace falta un token con permiso de escritura o administración completa. Se debe guardar como `TURSO_PLATFORM_READ_TOKEN` en el environment aislado. La organización debe mantener Free y las sobrecuotas deshabilitadas; comprobar ese ajuste en el panel sigue siendo una condición aparte para el costo USD 0.

Referencias oficiales: [Organization Usage](https://docs.turso.tech/api-reference/organizations/usage) y [API Tokens y scopes](https://docs.turso.tech/api-reference/tokens/create). La página de [precios](https://turso.tech/pricing) publica los límites Free usados por el preflight.

Los límites Free publicados por Turso son 500 millones de filas leídas, 10 millones de filas escritas, 5 GB de almacenamiento y 3 GB de sincronización mensuales. Las unidades excedentes se cobran cuando están habilitadas; por eso el requisito USD 0 exige dejarlas deshabilitadas. Estos valores deben volver a revisarse antes de producción.

## Validación y mediciones

La conexión y el permiso read-only validados en `e7b457e` no se repitieron. Con el saldo Free confirmado antes de la prueba y el costo mensual de USD 0, el workflow aislado ejecutó una validación sintética en `docentetuc-public-test`: run `46835342820`, código `ff4a975`. La migración fue aditiva; se insertaron y luego eliminaron 10.000 publicaciones balanceadas (2.500 por tipo), 100 noticias, 100 fuentes y una revisión de padrón. El cleanup previo no halló residuos y el posterior confirmó cero filas pendientes para el prefijo del run. No hubo D1, exportación ni despliegue.

Desde GitHub Actions (runner `eastus2` hacia la base de prueba en São Paulo), las medianas/p95 observadas fueron: búsqueda de capacitaciones 118,53/136,23 ms; segunda página con cursor 398,84/413,77 ms; detalle 116,69/119,92 ms; llamados 122,17/123,74 ms; comunicados filtrados 124,97/127,20 ms; padrones y cobertura 235,56/244,02 ms; historial de padrón 231,42/232,64 ms; noticias lista+detalle 346,47/696,41 ms. Las respuestas incluyeron las páginas máximas esperadas (50 o 21 filas, incluido el lookahead). Se observaron 162 solicitudes y 3.363.869 bytes de respuesta; el wrapper no expone el cuerpo saliente. Aproximadamente 20.402 cambios de fila corresponden a inserción y limpieza de este fixture; es una estimación de DML, no el contador facturable de Turso.

La latencia incluye ida y vuelta desde un runner de Actions y no equivale al tiempo de CPU de la base. El cliente libSQL no expone CPU ni contadores mensuales facturables, por lo que esos dos valores quedan pendientes de lectura del panel posterior a la prueba. El uso real por fila/mes tampoco se deduce de este fixture; no se reporta una cifra de facturación. Evidencia remota: `docs/evidence/2026-12-02-turso-public-catalog-remote.json`; workflow: https://github.com/possee41/docentetuc/actions/runs/46835342820.

El benchmark local ejecutado sobre 10.000 publicaciones sintéticas balanceadas (2.500 por tipo) ocupó ~2,16 MB en JSON de columnas representativas; p50/p95 fueron 0,80/1,35 ms para búsqueda de capacitaciones, 0,55/1,04 ms para SIME, 1,46/1,88 ms para llamados, 4,81/5,30 ms para comunicados, y 0,69/2,01 ms para lista+detalle de Noticias. El proceso de carga y consultas usó ~313 ms CPU de usuario y ~15 ms CPU de sistema. Evidencia: `docs/evidence/2026-12-02-turso-public-catalog-local-benchmark.json` y script reproducible `scripts/benchmark-turso-public-catalog.mjs`. Son medidas de SQLite local: no equivalen a latencia remota, CPU Turso, transferencia ni filas facturables.

La reducción de D1 se cuantifica para estas rutas como **100% de las lecturas por solicitud** una vez seleccionado el backend Turso: búsqueda, juntas, comunicados, padrones, noticias, portada y capacitaciones no llaman D1. El cálculo del porcentaje sobre el total mensual de D1 queda pendiente porque aquí no se consultaron métricas productivas; se estima como `filas D1 evitadas por esas solicitudes / total de filas D1 mensuales`. Durante la fase de réplica, el reconciliador todavía consume un presupuesto explícito de D1; el objetivo posterior es que cada importador publique el delta a Turso y elimine esa lectura completa.

Las pruebas locales cubren ambas migraciones, lectura de catálogo, tolerancia de 10.000 filas más allá de 440, capacitaciones sin abrir D1 y manejo fail-closed. La prueba remota cubre consultas representativas contra una tabla sintética de 10.000 filas; no prueba una caída física de Turso ni un catálogo extraído de producción. El usuario vio uso Free y próxima factura USD 0,00 antes de la ejecución. Para cerrar la medición de consumo efectivo falta comparar en el panel los contadores facturables antes/después y CPU; no están disponibles por el token SQL.

## Activación y reversión

1. Revisar el panel de la base `docentetuc-public-test` y confirmar saldo/plan Free y sobrecuotas apagadas.
2. Con el token de inicialización ya guardado en el entorno aislado, ejecutar `node scripts/upgrade-turso-public-catalog.mjs --apply`. Esta migración solo agrega tablas e índices; verificar tabla/índices y dejar el token fuera de logs.
3. Cargar un fixture sintético representativo (sin exportar D1 productiva), ejecutar el benchmark y consultar en el panel lecturas, escrituras, CPU, transferencia y almacenamiento antes/después.
4. Probar filtros, cursores, detalles y consultas de cada catálogo; forzar URL no disponible y comprobar 503 sin abrir D1.
5. Para cualquier prueba de Worker, utilizar solo el archivo de canary aislado, sin rutas públicas, binding D1 productivo, cron ni despliegue.
6. Revertir una prueba de lectura cambiando `PUBLIC_APP_BACKEND` a `d1`; no se modifican las tablas privadas ni los IDs. No borrar ni recrear la base de prueba.

## Criterios previos a la primera migración productiva

- Presupuesto confirmado y sobrecuotas deshabilitadas; medición por consulta y proyección mensual con margen de seguridad.
- Volumen real validado por catálogo mediante artefacto sintético, sin extracción D1 productiva en esta etapa.
- Migración aditiva probada, reconciliación completa y deltas idempotentes verificados, incluidos tombstones y recuperación tras corte a mitad de lote.
- Cada fuente escribe a Turso al confirmar su sincronización, con frecuencia adecuada para aperturas/vacantes inmediatas; alertas por atraso y cola de reintentos.
- Failover público validado con D1 inaccesible, y autenticación privada devuelve indisponibilidad temporal (503), conserva cookie/caché local y nunca borra sesiones ni datos por un fallo de D1.
- Runbook de vuelta a D1 solo para lecturas públicas, sin cambiar escrituras privadas o identidad.
