# Etapa 6 — registro histórico de preparación

> Este documento conserva el estado registrado al cierre de Etapa 6. Para el estado vigente del candidato consolidado, las capacidades nuevas y los bloqueos operativos consultar [Etapa 7](./TURSO_STAGE7_CANDIDATE.md). Los SHA y runs de cuotas citados aquí son evidencia histórica; no autorizan una operación nueva.

## Estado

Esta rama implementa preparación y pruebas locales; no transfiere todavía la propiedad de los datos. D1 sigue siendo la fuente canónica y Turso sigue siendo una réplica sintética/experimental. No se aplicaron migraciones remotas, se leyeron datos productivos, se exportaron datos, se desplegó código ni se activaron cron/importadores.

El relay nuevo es aditivo y permanece deshabilitado por defecto. Las importaciones existentes escriben en D1; triggers transaccionales guardan eventos públicos con el mismo ID. El consumidor aplica operaciones idempotentes a Turso y recién después confirma eventos en D1. Si falla el acuse, el evento se vuelve a aplicar con el mismo ID/contenido; si falla Turso, la cola permanece. Una concesión con vencimiento evita dos consumidores simultáneos. La cola aún necesita backfill inicial acotado y una política de límites/retención antes de producción.

## Cobertura preparada

- `publications`: SIME, FDCI, INFoD, CeNET, capacitaciones, Padrones, Comunicados y Juntas, conservando IDs existentes, cambios y tombstones.
- Noticias: solo notas publicadas y sus fuentes; borradores, autores, aprobadores y auditoría no salen de D1. Publicar, editar, retirar o borrar produce upsert/tombstone.
- Padrones/Comunicados: revisiones públicas y resumen de checkpoints; los cursores, leases y errores internos quedan en D1.
- Estado de fuentes: solo marcas de frescura/estado, sin texto de error.
- FDCI: resumen del último ciclo; `after_key`, `upper_key`, errores, fallos y controles de automatización quedan en D1.
- Favoritos, agenda, perfiles, usuarios, sesiones y relaciones persona-publicación siguen privados en D1. Las APIs combinan IDs públicos de Turso con las relaciones privadas existentes sin copiarlas.

Las migraciones `turso/migrations/0002_full_public_catalog.sql` y `0003_public_catalog_source_health.sql` definen los destinos; el script de upgrade sigue siendo manual y exige `--apply`. El 0003 añade el estado público reducido de FDCI. La migración D1 `0037_turso_public_catalog_outbox.sql` evita colisión con el candidato 0036 de recuperación de Noticias. Solo se probó sobre SQLite local sintético.

## Frescura, propiedad y reversibilidad

Los triggers producen el evento en la misma transacción que cada escritura D1 y cubren publicaciones, noticias, fuentes, revisiones, checkpoints y estado de sincronización. El transporte no es síncrono con la transacción fuente: hasta vaciar el outbox hay desfase. No hay activador de producción ni frecuencia configurada; no se promete SLA de inscripciones inmediatas. Para vacantes/capacitaciones, el requisito previo es drenar el lote al final de cada importación y demostrar el desfase p95/p99 bajo carga antes de cambiar el lector. No usar una copia cada seis horas.

La carga inicial requiere una pasada consistente/cursorizada por catálogo, presupuesto D1 aprobado, identificadores duplicados en cero, comparación de recuentos y hashes por fuente, y drenaje de eventos concurrentes hasta que cola y diferencias queden en cero. Ese export/backfill real está prohibido en esta etapa y no está automatizado todavía. No cambiar el propietario de lectura mientras falte ese mecanismo o la protección combinada de cuotas.

El rollback preparado para el primer corte es cambiar el lector por catálogo a D1 y conservar Turso como réplica; eso solo es seguro mientras D1 siga actualizada. Después de hacer Turso propietario, no se puede volver a D1 solo con una variable: primero hay que detener entradas, reproducir un journal inverso/reconciliar IDs en D1, comparar hashes y recién entonces cambiar el lector. Este relay no implementa todavía un journal inverso, por lo que no autoriza una migración de propiedad productiva.

## Cuotas y bloqueos reales

La guarda Turso del consumidor consulta uso organizacional, plan Free/Starter y sobrecuotas antes de leer D1 y bloquea ante 403, métricas ausentes o margen menor al 25 %. El workflow encadena los jobs Cloudflare y Turso (`needs`) bajo el mismo grupo de concurrencia y solo valida el canary si ambos pasan; se conserva la política de environment de GitHub.

**Corrección posterior de Etapa 7:** el diagnóstico anterior usó evidencia ya superada. `2026-12-02-turso-stage4-readcombo-validation.json` valida el token organizacional de lectura `org:read` + `read`; el run 46880704947 aprobó el guard Turso (uso y suscripción HTTP 200) y 46882073295 aprobó su job Turso luego de revocar los tokens anteriores. No volver a investigar el 403 ni solicitar permisos nuevos. Esta evidencia es histórica del 2 de diciembre, no un preflight fresco para una futura operación.

Cloudflare sigue bloqueado operativamente: el canary 46882073295 no ejecutó el job Cloudflare por la política del environment `juntas-production`; el informe de solo lectura 46881556101 marcó `ANALYTICS_STALE` (17.961.077 ms frente a máximo 1.800.000 ms) y no consultó SQL de D1. No repetir ni eludir ese guard. Para iniciar una operación, ambas evidencias deben ser frescas y correlacionadas con el mismo SHA/operation ID bajo el grupo de concurrencia compartido.

## Conciliación de ramas candidatas

La rama de recuperación de Noticias `origin/release/news-recovery-consolidation-20261202` agrega `migrations/0036_news_sync_status.sql`, por eso el outbox queda numerado como 0037. Su diff también elimina los artefactos Turso al venir de otra base consolidada; no se debe fusionar completa ni aceptar esas eliminaciones. El candidato `origin/candidate/comunicados-quota-guard-20261202`, `origin/fix/sime-recovery-integral-20261202` y `origin/recovery/capacitaciones-20261202` muestran el mismo patrón: conservan cambios fuente propios pero eliminan la integración Turso heredada ausente de su base. La referencia `origin/release/production-consolidated-20261202-final` también no contiene la integración. Ninguna de esas ramas fue modificada.

Al conciliar, conservar los commits funcionales de cada candidato por revisión/cherry-pick selectivo sobre la referencia consolidada vigente, mantener `0036_news_sync_status.sql` y el outbox 0037, y resolver cualquier cambio concurrente de receptores antes de aplicar triggers. Verificar el hash de esquema y volver a correr la suite local. No hacer merge de borrados de `workers/turso-*`, workflows Turso ni migraciones por ausencia en una rama base.

## Consumo y capacidad

No se repitió benchmark remoto. La medición sintética remota previa cubrió 10.000 publicaciones y 100 Noticias; reportó p50 de 118,53 ms para búsqueda de capacitaciones, 398,84 ms para página de cursor 2, 119,92 ms para detalle, 122,17 ms para llamados y 124,97 ms para Comunicados. Es latencia desde el runner, no CPU facturable ni perfil de tráfico de usuarios. El test de la base remota está en `docs/evidence/2026-12-02-turso-public-catalog-remote.json`.

El benchmark local sintético de 10.000 publicaciones serializó aproximadamente 2.164.177 bytes; extrapolar linealmente da ~10,8 MB por 50.000 publicaciones, ~0,22 % del límite Free de 5 GB antes de índices, News, revisiones, réplicas e historial. No extrapolar filas leídas/escritas desde bytes: cada consulta y cada upsert se factura por filas y el coste depende de índices, cardinalidad y número de cambios. Límites documentados: 500 M filas leídas, 10 M escritas, 5 GB, 3 GB de sincronización al mes. La base sintética mostraba ~90 KB almacenados, pero son contadores compartidos/acumulados, no una atribución por ejecución.

Control recomendado: guardar snapshot org-wide antes/después de cada operación autorizada, calcular deltas por métrica y parar al 70 % para revisión (la guarda operativa bloquea al 75 %); no habilitar sobrecuotas. La primera carga es una escritura única; el costo recurrente debe medirse como eventos que cambian + lecturas reales de cada query pública. El 50.000-row límite del lector es técnico y no debe truncar resultados: las búsquedas siguen paginadas y ninguna selección de 440 filas define el catálogo.

## Validaciones de esta etapa

- SQLite local: triggers y tombstones por cambios, News publicada y retirada, estado de fuentes, checkpoint privado de Juntas filtrado, checkpoint de FDCI sin cursor/errores: ver pruebas `workers/turso-public-catalog-outbox-schema.test.mjs`.
- Consumidor: upsert/idempotencia, commit remoto antes del acuse D1, reintento ante fallo de acuse, guardia previa, rechazo de payload privado, Noticias/estado de fuentes y checkpoint FDCI: ver `workers/turso-public-catalog-outbox.test.mjs`.
- DDL local: migraciones Turso 0001–0003 y ausencia de tablas de usuario: `workers/turso-public-target-schema.test.mjs`.
- Interfaz privada: diez pruebas enfocadas pasan. HTTP 503/error de red conserva datos privados ya autorizados y la sesión; solo 401 se clasifica como no autenticado. Mensaje de reintento sin pedir volver a registrarse.
- No se repitieron pruebas remotas ya concluyentes ni se consultaron datos productivos.

La suite general conserva un guard de release que rechaza migraciones no autorizadas en esta rama. Ese bloqueo es intencional y debe seguir rojo hasta aprobación del SHA/migración por el proceso productivo; no se desactiva ni se cambia para forzar verde.

## Procedimiento para la primera migración controlada

1. No ejecutar hasta tener autorización de migración por catálogo, presupuesto D1 vigente y dos preflights recientes para la misma operación y SHA. Cloudflare debe salir `safeToStart=true`; Turso debe devolver métricas org-wide, Free/Starter y `overages=false`. Cualquier 403, métrica vieja o environment bloqueado cancela el paso.
2. Resolver por el mecanismo normal de GitHub la política de ramas de ambos environments; no ampliar allowlists ni usar bypass. La primera rama autorizada debe ser explícita y el SHA de código inmutable.
3. Confirmar destino Turso gratuito, sobrecuotas desactivadas, token SQL read-write limitado a esa base y token de lectura separado. No reutilizar credenciales de inicialización/admin.
4. Revisar y aplicar primero las migraciones aditivas de Turso (0002/0003) y D1 0037 en la base/cuenta autorizada; validar versión de esquema y respaldos. No ejecutar en este SHA sin autorización de datos reales.
5. Hacer backfill consistente y paginado de un solo catálogo, con límite de filas/bytes por lote, preservando IDs. Mantener lector en D1; cargar cambios concurrentes por outbox.
6. Comparar conteo, IDs únicos, conteos de tombstones, hashes y cobertura por fuente; exigir diferencia cero y desfase dentro del SLA acordado. Probar lectura y fallo de Turso usando datos sintéticos y confirmar que las rutas privadas aún viven en D1.
7. Medir deltas de cuota, latencias p50/p95/p99, CPU si la API lo informa, bytes y comportamiento ante errores/timeout. La guarda debe fallar cerrada; no fallback automático a D1 en una cuota agotada.
8. Activar lector de un solo catálogo con rollback probado y monitoreo; el importador sigue actualizando owner actual + relay hasta demostrar estabilidad. Terminar escrituras duplicadas solo después de verificar reconciliación y mecanismo de rollback inverso.
9. Expandir por fuente/catálogo, priorizando los más estáticos. SIME y capacitaciones requieren publicación incremental en el mismo run de importación y un límite explícito de desfase para inscripción inmediata.

Autorizaciones todavía necesarias: uso acotado de lectura de D1 productiva para el backfill con cuota confirmada; escritura del catálogo público en un destino Turso aprobado; aplicación de migraciones remotas; y una ejecución de preflight Cloudflare desde una referencia permitida por su environment con métricas vigentes. La cuota Turso organizacional sí quedó validada en Actions; esta evidencia no sustituye el próximo preflight fresco. Ninguna migración ni operación productiva ocurrió en Etapa 6.
