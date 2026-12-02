# Etapa 3: catálogo público Turso

## Estado de esta rama

`PUBLIC_APP_BACKEND=turso` ahora selecciona Turso para las consultas públicas de publicaciones: buscador (detalle, filtros y cursor), listados de Juntas, comunicados, padrones y revisiones, noticias (lista, filtros, detalle y fuentes), portada y capacitaciones bajo demanda. Las búsquedas conservan el SQL y los cursores existentes; el límite de 440 sigue siendo solo el conjunto inicial de la portada. El buscador consulta la tabla completa y las capacitaciones tienen un endpoint completo.

El adaptador es solo de lectura. Al elegir Turso, un error remoto responde con indisponibilidad; no abre D1 como fallback. Las rutas privadas de perfiles, sesiones, agenda, guardados, comunidad, recordatorios y relaciones de identidad continúan en D1. La proyección conserva los IDs de publicaciones usados por esas relaciones, sin copiar las relaciones ni tablas de cuenta.

La migración `0002_full_public_catalog.sql` agrega proyecciones para noticias publicadas, sus fuentes públicas, revisiones públicas de Juntas y estado de cobertura de padrones. Excluye borradores, eventos editoriales, autores/aprobadores, leases y JSON interno del importador. Es aditiva. `upgrade-turso-public-catalog.mjs` aplica esa migración a la base de prueba ya inicializada; `initialize-turso-public-catalog.mjs` la incluye para una base vacía.

El Worker aislado sigue apagado por `TURSO_SYNC_ENABLED=false` y no tiene cron configurado. Su sincronización de catálogo verifica metadatos de lectura D1, tiene un límite por ejecución y por día, aplica hashes para omitir filas sin cambios y proyecta únicamente columnas públicas. Ningún sincronizador productivo se modificó.

## Actualidad de los datos y fuente de verdad

La fuente de verdad propuesta para los registros públicos es el proceso oficial que obtiene/normaliza cada fuente; Turso debe recibir esos mismos cambios y tombstones en la misma etapa de confirmación de cada importación. D1 conserva los registros privados y las relaciones por los IDs estables de publicación. Mientras no se conecten esos productores, la proyección desde D1 es solo una réplica de transición y depende de que D1 esté disponible al sincronizar.

El Worker actual es un reconciliador completo de preparación, no una solución de sincronización cada seis horas ni una garantía de tiempo real. No hay cron, hook de importación ni escritura doble productiva activados. Para vacantes e inscripciones inmediatas, cada importador debe publicar en Turso los upserts y eliminaciones después de validar la importación, con una revisión/`updated_at` monotónica por registro. La aplicación de delta debe ser idempotente; si falla, se reintenta desde un outbox/checkpoint por origen y se alerta la antigüedad. La interfaz debe exponer la última sincronización por fuente. Activar esa ruta requiere un cambio separado por sincronizador y una ventana de prueba con rollback.

## Cuotas y costo cero

No se automatizó el corte mensual contra el contador facturable. El token `TURSO_READ_AUTH_TOKEN` solo sirve para SQL de lectura y no entrega el contador de la organización; no se imprimieron ni solicitaron credenciales nuevas. La organización debe mantener el plan Free y las sobrecuotas deshabilitadas. Antes de habilitar escrituras de catálogo en producción, revisar el saldo mensual de lecturas, escrituras, almacenamiento y transferencia en el panel. Si se exige automatizarlo, crear un token de la Platform API limitado a la organización `possee41` y solo lectura sobre uso; no reutilizar un token de base de datos ni uno de administración completa. Hasta confirmar que Turso ofrece ese scope de uso de solo lectura en la cuenta, el control operativo sigue siendo manual y es una condición previa a producción.

Los límites Free publicados por Turso son 500 millones de filas leídas, 10 millones de filas escritas, 5 GB de almacenamiento y 3 GB de sincronización mensuales. La página de precios indica que las unidades excedentes se cobran cuando se habilitan las sobrecuotas; por eso el requisito USD 0 exige dejarlas deshabilitadas. Estos valores deben volver a revisarse antes de la puesta en producción.

## Validación y mediciones

Las verificaciones remotas previas del SHA `e7b457e` siguen siendo la única medición live citada aquí: conexión, permiso read-only y consulta sintética de una publicación. En esta etapa no se escribió en la base remota: no había un saldo del panel verificado para autorizar la ampliación. La prueba de indisponibilidad remota simulada tampoco equivale a una caída real del servicio.

El benchmark local ejecutado sobre 10.000 publicaciones sintéticas balanceadas (2.500 por tipo) ocupó ~2,16 MB en JSON de columnas representativas; p50/p95 fueron 0,80/1,35 ms para búsqueda de capacitaciones, 0,55/1,04 ms para SIME, 1,46/1,88 ms para llamados, 4,81/5,30 ms para comunicados, y 0,69/2,01 ms para lista+detalle de Noticias. El proceso de carga y consultas usó ~313 ms CPU de usuario y ~15 ms CPU de sistema. Evidencia: `docs/evidence/2026-12-02-turso-public-catalog-local-benchmark.json` y script reproducible `scripts/benchmark-turso-public-catalog.mjs`. Son medidas de SQLite local: no equivalen a latencia remota, CPU Turso, transferencia ni filas facturables.

La reducción de D1 se cuantifica para estas rutas como **100% de las lecturas por solicitud** una vez seleccionado el backend Turso: búsqueda, juntas, comunicados, padrones, noticias, portada y capacitaciones no llaman D1. El cálculo del porcentaje sobre el total mensual de D1 queda pendiente porque aquí no se consultaron métricas productivas; se estima como `filas D1 evitadas por esas solicitudes / total de filas D1 mensuales`. Durante la fase de réplica, el reconciliador todavía consume un presupuesto explícito de D1; el objetivo posterior es que cada importador publique el delta a Turso y elimine esa lectura completa.

Las pruebas locales cubren ambas migraciones, lectura de catálogo, tolerancia de 10.000 filas más allá de 440, capacitaciones sin abrir D1 y manejo fail-closed. Antes de migrar producción falta una corrida remota sintética, posterior a revisar el saldo, con consultas representativas y lectura de contadores en el panel antes/después.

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
