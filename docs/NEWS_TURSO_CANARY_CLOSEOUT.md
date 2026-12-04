# Cierre operativo del canario de Noticias en Turso

## Diagnóstico de Cloudflare del 4 de diciembre

En Actions, el run 47227672091 devolvió 8 grupos con 283.768 lecturas y 11 escrituras el 3 de diciembre UTC. El 47261032803 terminó a las 03:42 UTC del día siguiente con `ANALYTICS_NO_DATA`. Su versión agrupaba bajo ese código tanto un arreglo vacío como un campo ausente. El informe previo 46813388656 del 2 de diciembre tenía 22 grupos en tres bases. Los contadores de esos días pertenecen a presupuestos UTC distintos.

El despacho de diagnóstico usa `operation_id=cloudflare-diagnostics`, `execute=false`, el SHA revisado y el environment Cloudflare de lectura. El artefacto `preflight-cloudflare/cloudflare-usage.json` se guarda aun con presupuesto denegado. Incluye la ventana corriente por cuarto de hora, el agregado diario de cuenta, siete fechas por base, la primera parte del día del incidente hasta las 03:42 UTC, Workers y almacenamiento. Verificar por separado el estado de cada consulta. Si aparecen filas en la ventana histórica que estaba vacía, hay evidencia de disponibilidad posterior. Si solo el agregado diario contiene filas, comparar si corresponden a actividad posterior o a una diferencia de cobertura. Una ventana vacía con histórico legible acredita acceso al dataset pero deja indeterminados tráfico y retraso. Los resultados de diagnóstico por sí solos nunca habilitan el traslado.

El presupuesto conserva sus reservas para tráfico web, concurrencia, retrasos y huecos diarios. Antes de transferir, el ejecutor consulta el historial del workflow y suma los recibos de consumo físico de las páginas previas del día, incluso si Analytics ya las incluyó. Un intento fallido de costo desconocido, un recibo ausente o un historial incompleto bloquean el siguiente. La exclusión mutua de Actions cubre la revisión y el traslado. El límite previo al HTTP es una consulta D1 hacia Turso o seis solicitudes D1 en recuperación, con hasta 201 sentencias por lote inverso. Siguen vigentes 100 filas lógicas por página, 500 por operación y 10 MiB. D1 comunica las filas físicas después de cada respuesta: una sola consulta puede superar la reserva. En ese caso se detienen las solicitudes posteriores. Un error después de confirmar una escritura requiere revisar el checkpoint.

Como alternativa sin SQL productivo, un respaldo existente puede prepararse fuera de línea si tiene fecha, origen, hash, IDs editoriales estables, estados de publicación y vínculos de fuentes verificables. No se identificó un respaldo editorial con esos atributos en los artefactos inventariados. Las fuentes públicas permiten reconstruir candidatos para revisión, pero por sí solas no acreditan aprobaciones, retiros ni IDs existentes. Mantener el lector y el propietario editorial hasta conciliar una proyección verificable. Time Travel sobre producción requiere otra autorización.

Referencias: [Billing de D1](https://developers.cloudflare.com/d1/observability/billing/) y [métricas y datasets](https://developers.cloudflare.com/d1/observability/metrics-analytics/). El panel y GraphQL comparten datos. Los metadatos de una consulta miden esa operación y el límite Free del proveedor se aplica a toda la cuenta.

Este procedimiento se agrega al candidato de Etapa 7. No autoriza por sí mismo acceso productivo, DDL, importación, despliegue, cron ni cambio de propietario.

## Componentes implementados

- `scripts/run-news-turso-canary-page.mjs` es el ejecutor explícito. Acepta una entidad y dirección, el SHA revisado, el mismo `operation_id`, evidencias de cuota de ambos proveedores del mismo run, y el entorno protegido aprobado. Sin alguno de ellos termina antes de abrir conexiones.
- `turso-news-canary.yml` genera preflights de solo lectura y, si pasan, requiere una aprobación separada del environment de aplicación. Los reportes se atan por operación, SHA, repositorio, ref, run y antigüedad; el SHA debe coincidir además con `TURSO_NEWS_CANARY_REVIEWED_SHA`.
- Cada despacho procesa como máximo una página de 100 filas. El ejecutor productivo solo admite el ID fijo `news-prod-canary-v1`; así no se puede resetear el límite lanzando otra operación. Esa transferencia suma `news_items` y `news_sources` y se detiene en 500 filas o 10 MiB agregados. El cursor y hash son durables; repetir la operación reanuda la página pendiente. No se cambia la autoridad editorial de D1.
- La reconciliación inversa de Noticias copia solo la proyección pública y archiva en D1 las publicaciones presentes en D1 pero ausentes en Turso. El cambio de estado y un evento editorial de sistema quedan en una transacción D1, con IDs privados, autoría, aprobaciones y fuentes preservados. La reconciliación también lleva cursor y hash persistentes, y procesa hasta 100 IDs por despacho.
- El endpoint `/api/news` puede elegir `PUBLIC_NEWS_BACKEND` independientemente de `PUBLIC_APP_BACKEND`. `PUBLIC_NEWS_BACKEND=d1` deja intactos los demás catálogos; `turso` lleva únicamente noticias, detalle, filtros, paginación y vistas de portada a Turso. Ante falla Turso devuelve 503 sin fallback a D1; la interfaz ofrece reintento y no altera sesión.
- `scripts/d1-rest.mjs` usa la modalidad transaccional del API batch para que una página de recuperación inversa y su cursor se confirmen juntos. Solo la recuperación inversa requiere una credencial Cloudflare D1 Write.

## Límite de acceso del workflow

GitHub limita environments por rama, no por SHA inmutable. Por eso los tres environments de preflight/apply deben exigir una aprobación humana y el job compara el SHA del run con `TURSO_NEWS_CANARY_REVIEWED_SHA`. No se debe habilitar bypass ni ampliar los environments productivos existentes.

Crear estos environments dedicados en **Settings → Environments** antes de invocar el workflow:

1. `turso-news-canary-cloudflare-read`: permitir solo la rama `candidate/turso-stage7-consolidated-20261202`, requerir al menos un reviewer autorizado y evitar bypass. Secreto `CLOUDFLARE_API_TOKEN` con lectura de Account Analytics; variable `TURSO_NEWS_CANARY_REVIEWED_SHA` con el SHA completo revisado.
2. `turso-news-canary-turso-read`: misma regla exacta de rama/reviewer/no-bypass. Secreto `TURSO_PLATFORM_READ_TOKEN` con scopes organizacionales de lectura ya validados; variable `TURSO_NEWS_CANARY_REVIEWED_SHA` idéntica.
3. `turso-news-canary-apply`: misma regla exacta y reviewers de operación; protegerla con aprobación independiente y no bypass. Variables `TURSO_NEWS_CANARY_REVIEWED_SHA`, `D1_ACCOUNT_ID`, `D1_DATABASE_ID`, `TURSO_DATABASE_URL`, `TURSO_CANARY_APPLY_APPROVED=true`. Secretos `D1_READ_TOKEN` solo con permiso `D1 Read`, y `TURSO_SYNC_AUTH_TOKEN` limitado a la nueva base Turso productiva. No crear ahora `D1_WRITE_TOKEN`; solo sería necesario para una recuperación inversa ya aprobada y con margen Cloudflare confirmado.

Los reviewers deben inspeccionar que el SHA del run sea exactamente el valor acordado antes de aprobar cada job. Si el SHA cambia, actualizar los tres valores de variable tras revisar el nuevo commit y volver a pedir todas las aprobaciones. El token D1 Read es de alcance de cuenta en Cloudflare; el código limita las consultas a la proyección pública de Noticias. El job ejecutor nunca imprime tokens ni URLs.

## Preparación de base Turso

La base productiva debe ser separada de `docentetuc-public-test`: organización `possee41`, nombre propuesto `docentetuc-public-prod`, plan Free, región `sa-east-1` (São Paulo, consistente con la base de prueba), sobrecuotas deshabilitadas. No crearla ni aplicar DDL hasta contar con aprobación operativa y confirmar en el panel que queda dentro de USD 0. Al crearla, preparar un token DB-scoped de escritura para la sincronización inicial/outbox y uno DB-scoped de lectura para el runtime; no reutilizar el token de plataforma org-read como SQL token. Las migraciones Turso de catálogo deben revisarse y aplicarse por el procedimiento remoto separado, nunca desde el canario.

La app debe mantener `PUBLIC_NEWS_BACKEND=d1` hasta completar backfill de todos los registros publicados/fuentes y conciliación de IDs/conteos/hash. El tope de 500 es un canario de traslado, no el tamaño funcional del catálogo. Con ese tope no se habilita lectura Turso pública; se medirá contra una base productiva separada antes de habilitar Turso como lector. Antes de ese cambio, configurar el Worker con `TURSO_READ_AUTH_TOKEN` DB-scoped de solo lectura y `PUBLIC_NEWS_BACKEND=turso`; el token runtime no se guarda en el environment de backfill.

## Estado operativo al 2 de diciembre de 2026

No se iniciaron nuevas consultas SQL D1, importaciones, cambios de credenciales, migraciones remotas ni despliegues. El responsable del incidente informó que a las 20:55 UTC las métricas D1 más recientes estaban atrasadas aproximadamente 2 h 56 min, con 8.056.286 lecturas en D1 productiva y 8.591.495 lecturas agregadas de la cuenta; `safeToStart=false`. El presupuesto después del siguiente reinicio UTC aún debe comprobarse de nuevo; no se heredará la muestra vieja. Los flags diarios están pausados y no había workflows activos/encolados en la última lectura del coordinador. No ejecutar preflight/backfill D1 hasta un reporte nuevo con margen suficiente.

La referencia productiva consolidada es `6344ff06d01d6fa101295e30de06f48a7e4bdfa1`; incluye como padre la corrección urgente `9cd708d35c249241c1c6d068cfe85d610f785ac1` y la recuperación de Capacitaciones `992e43bb66d3af875ab8b95031f15b612db20f0f`. La rama candidata parte de esa referencia y no cambia esos refs. Reconcilié `config/production-release.json` para declarar las 37 migraciones del candidato y el SHA-256 reproducible `7e5b506fe2e9db48c10fbcdd9c35596cbebf72ea49beaddf44f199a19ad88ce2`. La guarda de release queda activa; el manifiesto y migraciones deben pasar la revisión normal de código antes de autorizar acciones productivas. No se aplicó `0101_public_snapshot_revision.sql` ni se activó PublicSnapshot.

## Invocación cuando estén satisfechos los bloqueos

1. Crear la base separada y aplicar las migraciones remotas solo después de su aprobación y de superar ambos preflights de cuota. Confirmar tablas de Noticias y `turso_catalog_transfer_state` en ambos lados. Mantener el lector en D1 y detener cualquier proceso que duplique una publicación editorial durante el backfill.
2. En GitHub Actions, ejecutar `Turso Noticias canary page` sobre la rama candidata exacta. Usar `operation_id=news-prod-canary-v1`, el SHA completo revisado, entidad `news_item`, dirección `d1-to-turso`, y `execute=false` primero. Revisar que ambos preflights sean frescos, Free/sobrecuotas deshabilitadas y budget Cloudflare aprobado.
3. Para copiar una página, repetir el dispatch con el mismo ID/SHA, la misma entidad y `execute=true`. Cada run approval se realiza en el environment `turso-news-canary-apply`. Repetir hasta que el estado quede `complete`. Después repetir con `news_source`; nunca transferir fuentes antes de completar artículos. Detenerse si el preflight queda viejo, el reporte niega presupuesto, falla una escritura/consulta, el hash cambia tras reanudar, hay más de 500 filas o se proyectan más de 10 MiB.
4. Comparar IDs/conteos/hash y muestrear detalle, filtro y paginación usando credencial RO; no cambiar `PUBLIC_NEWS_BACKEND` con un canario parcial. La primera migración de lector requiere transferencia completa y autorización distinta.
5. Para rollback del canario de datos solamente, seleccionar dirección `turso-to-d1`, transferir primero `news_item`, luego `news_source` y por último `news_reconcile`, siempre el mismo ID. El apply environment debe tener una autorización de rollback separada y un `D1_WRITE_TOKEN` temporal con permiso mínimo necesario; no prepararlo ni guardarlo hoy. La reconciliación limita cada ejecución a 100 filas, agrega eventos de archivo en D1 y conserva identidad editorial.

Ejemplo manual que no se ejecutó:

```sh
gh workflow run turso-news-canary.yml --ref candidate/turso-stage7-consolidated-20261202 \
  -f operation_id=news-prod-canary-v1 -f candidate_sha=<SHA_REVISADO> \
  -f entity=news_item -f direction=d1-to-turso -f execute=false
```

## Recuperación y disponibilidad

El primer canario solo llena una proyección en Turso; no cambia lector ni propiedad editorial. Su rollback inmediato es cancelar la corrida y mantener `PUBLIC_NEWS_BACKEND=d1`; D1 no necesita reconciliación en esa fase. Una vez que se autorice Turso como lector, `PUBLIC_NEWS_BACKEND=d1` vuelve las rutas e interfaz de Noticias a D1. La operación `turso-to-d1` más `news_reconcile` restaura los campos públicos y archiva ausentes, con outbox/importador Turso pausado y lease libre.

Después de cambiar el lector a Turso, la lista y detalle públicos siguen respondiendo durante una caída o cuota agotada de D1, siempre que Turso esté disponible y su catálogo no haya superado su freshness SLA. La edición, aprobación y la entrega del outbox siguen dependiendo de D1; por eso una falla prolongada de D1 conserva lo ya publicado, pero frena cambios editoriales nuevos. Una caída de Turso devuelve 503 y retry; no hay fallback que consuma cuota D1 inesperadamente.

La sincronización canónica de Noticias no se modifica ni se programa aquí. Antes del cambio de propietario se debe medir demora de outbox desde cada publicación y satisfacer el SLA editorial. Esta implementación no activa cron ni afirma una latencia productiva.

## Corrección del guard de Analytics — 3 de diciembre de 2026

El run Cloudflare `47227672091` consultó Analytics pero el código anterior tomó el inicio del último bucket con actividad como frescura de ingestión. Reportó `ANALYTICS_STALE` con 283.768 lecturas, 11 escrituras y edad de 12.697.461 ms; Turso aprobó y no se transfirió dato alguno. En D1 Analytics el timestamp de grupos acredita actividad en ese intervalo, no prueba cuándo se ingirieron buckets posteriores vacíos.

El guard ahora separa `queryCompletedAt` (respuesta de Analytics obtenida en esta consulta) de `latestActivityAt` (bucket más reciente con actividad). Cada bucket de 15 minutos posterior sin observación suma una reserva igual al mayor entre el pico agregado observado por bucket y 1/96 de la cuota diaria. La reserva se acumula con las reservas previas de retraso, tráfico web, consumidores concurrentes y operación. Un gap mayor a 6 horas, respuesta sin grupos, reloj futuro, cálculo inválido o presupuesto proyectado insuficiente sigue denegando el preflight. La antigüedad de actividad queda visible como dato diagnóstico, no como una prueba de frescura de ingestión.

Para los datos informados en ese run, 12.697.461 ms equivalen a 14 buckets finales sin observación después de cerrar el bucket de actividad. La reserva mínima basada en cuota diaria es 729.176 lecturas y 14.588 escrituras. Si el pico observado por bucket es mayor, el guard reserva esa cifra mayor. Bajo la reserva mínima, las proyecciones serían 4.112.944 lecturas y 74.599 escrituras; esto es un cálculo local a partir de los agregados provistos, no una autorización vigente ni una medición del pico por intervalo. Falta ejecutar el preflight actualizado desde el environment protegido para verificar el pico real y volver a acreditar Workers, storage, cuotas y margen total. No se repitió la consulta remota ni se ejecutó SQL D1.

## Corrección final de atestaciones — 4 de diciembre de 2026

La corrida `47258246996` en `bf7a2b5f4b557c886930eb5979e92132f8502553` confirmó ambos environments con el SHA correcto y la respuesta Turso 200, plan `starter`, `freePlanConfirmed=true`, `overages=false` y `organizationBudgetEnforced=true`. La atestación rechazaba `starter` porque esperaba solo `free`. La comprobación de metadatos también tenía como default el nombre de un token revocado; ahora usa `docentetuc-analytics-org-readcombo-20261202`, y el workflow de canario lo declara explícitamente. No se cambió ningún secreto ni environment.

Cloudflare respondió `ANALYTICS_NO_DATA`. Esta condición continúa denegando el preflight; no se interpreta como consumo cero ni permite generar una atestación aprobada. Cuando existen grupos, el presupuesto compara el agregado acumulado del día UTC con todos los intervalos diarios ausentes, no solo los posteriores a la última actividad. Cada hueco suma el mayor entre el pico observado por intervalo y 1/96 de la cuota diaria. El máximo de seis horas se aplica al hueco final; los huecos acumulados también reducen el presupuesto. El verificador del par comprueba la reserva mínima acumulada.

Las pruebas locales reproducen el caso con los agregados reportados de 283.768 lecturas y 11 escrituras: 10 intervalos observados de 52 dejan 42 sin observación, reservan 2.187.528 lecturas y 43.764 escrituras y deniegan la proyección (5.571.296 lecturas / 103.775 escrituras). Es una proyección sintética conservadora, no una medición nueva de Analytics. `ANALYTICS_NO_DATA` sigue bloqueando hasta que haya métricas utilizables.
