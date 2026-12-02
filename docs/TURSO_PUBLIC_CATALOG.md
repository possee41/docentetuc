# Turso como proyección pública de lectura

## Decisión

El primer corte mantiene `GET /api/public-app` como respuesta pequeña para el inicio (hasta 440 filas), pero la proyección de Turso ya no se limita a ese subconjunto: copia todas las publicaciones públicas elegibles, para que el límite del inicio no defina el catálogo navegable. La selección total tiene una protección técnica fail-closed de 50.000 filas por corrida, alineada con el presupuesto máximo de lecturas D1; si se supera, la sincronización no actualiza la proyección. No se mueven autenticación, perfiles, sesiones, agenda, guardados, recordatorios, notificaciones ni seguimiento personal.

La tabla `publications` del proyecto actual mezcla fuentes públicas de SIME, capacitaciones, noticias e información de las Juntas. Los sincronizadores, las búsquedas completas y las acciones autenticadas siguen dependiendo de D1. La integración conserva D1 como fuente de verdad de esas importaciones; Turso recibe una proyección explícita y de solo lectura para esta ruta. No se copia ninguna tabla de usuario ni se hacen escrituras desde solicitudes web.

Si `PUBLIC_APP_BACKEND=turso`, la ruta consulta Turso. Si falta una credencial o falla el servicio, devuelve 503 y no reintenta en D1. Si la variable no está seleccionada, se conserva la ruta D1 existente. La clave de Cache API incluye proveedor y versión del catálogo, para que un cambio de proveedor no reutilice por error una respuesta guardada del otro.

## Datos que se copian

`turso/migrations/0001_public_catalog.sql` define solo las columnas públicas necesarias de `publications` y cinco campos de `sync_state`. Se incluyen índices para la selección del inicio. Se excluyen perfiles, cuentas, sesiones, favoritos, relaciones persona-publicación, preferencias y datos de agenda.

La inicialización requiere una base Turso vacía, un JSON revisado de versión 1 y el indicador `--apply`. El importador acepta hasta 50.000 publicaciones y 64 fuentes; rechaza otras columnas, filas retiradas, IDs duplicados y nombres de metadatos que podrían contener datos personales. El chequeo automatizado reduce errores accidentales, pero no reemplaza la revisión humana de los valores públicos antes de importar.

## Sincronización y límites actuales

Los sincronizadores existentes siguen escribiendo D1 y no se modificaron. Un Worker nuevo e independiente proyecta todas las filas públicas elegibles, con `TURSO_SYNC_ENABLED=false` y sin cron configurado. Obtiene una concesión antes de sincronizar, compara hash por publicación y divide cambios en transacciones de hasta 100 sentencias/1 MB; una interrupción puede dejar una corrida parcial, pero una corrida posterior converge. Antes de consultar D1, el Worker reserva presupuesto de lecturas en Turso; mide los `rows_read` reales informados por D1 y permite como máximo 50.000 por corrida y 200.000 en un día UTC. Si una consulta supera el presupuesto, cierra el presupuesto diario y no escribe la proyección. Aún no hay activación ni despliegue. Volver a inicializar una base Turso no vacía se bloquea deliberadamente.

La ruta de inicio conserva la caché de 60 segundos y su proyección de 440 filas; la lectura del catálogo Turso admite hasta 50.000 filas como protección de memoria. La respuesta remota usa una consulta HTTP al cliente web de libSQL. No se afirma que esta lectura masiva deba usarse en cada carga de inicio. El costo real por filas leídas, escritura y sincronización se medirá contra el contador mensual de Turso en la cuenta aislada antes de proponer tráfico real; el código no tiene una fuente de métricas remotas de Turso y por eso no puede imponer todavía un presupuesto mensual fiable. `PUBLIC_APP_BACKEND=d1` revierte la proyección, pero solo si el margen D1 lo permite.

El presupuesto incremental del sincronizador está limitado a 200.000 filas leídas por día en D1 (4% de su cuota diaria indicada), más cualquier exceso de una única consulta que supere los 50.000 y haga que el Worker cierre su presupuesto diario. El plan de consulta en una SQLite local sintética de 50.000 publicaciones usa el índice compuesto para `informacion`, usa el índice `(kind, ends_at)` para el resto y ordena los candidatos por prioridad en B-trees temporales. Ese orden dinámico puede leer muchas filas candidatas; el Worker lo mide con `meta.rows_read` y se detiene si excede el límite. El ahorro real depende del tráfico, centros de datos, aciertos de caché e índices y se calcula con telemetría de producción, que no se consultó ni exportó.

La protección centralizada de Cloudflare está conectada mediante el reusable workflow publicado, fijado al SHA `c1d3b679fc2d57ad8af01548f5b8b744eff1e9e9`; el preflight de canary es manual, comparte el lock de la cuenta y reserva 50.000 lecturas D1. No ejecuta sincronización, crea bases D1 ni despliega. El presupuesto local del Worker es una segunda barrera. No se configura ni activa cron en esta entrega.

## Compatibilidad y límites SQLite

La consulta de inicio existente usa `json_valid`, `json_extract`, `datetime`, ordenamientos y `LIMIT`; el esquema conserva los nombres y tipos SQLite que esa consulta necesita. D1 y Turso usan SQLite/libSQL, pero no son intercambiables en transacciones operativas, extensiones, cuotas, índices, latencia ni APIs de acceso. El endpoint evita transacciones de escritura. La instalación usa la API web de `@libsql/client`, que depende de HTTP y es compatible con el runtime de Workers. No se trasladan Drizzle ni las migraciones de D1: el catálogo tiene su propia migración SQL.

La interfaz de inicio usa todavía su selección existente; las búsquedas completas de `app/api/search` y los chequeos autenticados continúan en D1. Así D1 sigue siendo fuente de verdad hasta que los importadores escriban una proyección pública con frescura medida y se añada una ruta paginada de búsqueda en Turso. Las relaciones privadas permanecen en D1 y pueden hidratarse solo por IDs al adoptar una ruta pública Turso; no se exportan ni mezclan.

## Frescura y ampliación gradual

En la referencia consolidada, las ejecuciones de fuentes no forman una cadencia uniforme que permita prometer un refresco cada seis horas: el workflow SIME tiene el `schedule` comentado y es manual; FDCI recibe corridas manuales; el registro de fuentes diarias también es solo una guía manual. Una copia periódica de seis horas no es adecuada para vacantes ni capacitaciones con inscripción inmediata. La transición debe disparar una publicación incremental a Turso al terminar cada importación de fuente y, además, hacer una reconciliación completa en una ventana aprobada. Cada API debe exponer `last_successful_sync_at`; el corte requiere un máximo de desfase acordado y medido por fuente. Hasta implementar ese disparador y una invalidación coherente de la caché, D1 permanece como fuente de verdad y los datos públicos de Turso son solo réplica.

La ampliación va en pasos: (1) catálogo completo sintético en la base aislada y prueba de compatibilidad/errores; (2) proyección de fuentes reales solo después de autorizar presupuesto y habilitar la guarda central de cuenta antes de lecturas D1; (3) búsqueda pública paginada en Turso, dejando las relaciones personales en D1 y cargando por IDs solo los campos privados necesarios; (4) transición de cada importador público para escribir en el mismo flujo a la fuente de verdad elegida y su proyección, con reconciliación, desfase y rollback medidos. El catálogo de Turso permite mantener la portada cuando D1 no responde, pero `/api/search`, entrenamientos bajo demanda y operaciones autenticadas aún dependen de D1, así que la cobertura de disponibilidad es parcial.

## Preparación de una prueba aislada

1. Crear manualmente una base vacía en Turso Free llamada `docentetuc-public-catalog-canary`, en una región cercana a `gru` o al principal tráfico. Crear tokens restringidos a esa base: uno temporal SQL de lectura/escritura para inicialización (revocarlo al terminar), uno de solo lectura para la API, y otro para sincronización con acceso de lectura a `publications`/`sync_state`, cambios a `publications` y `sync_state`, más cambios a las tablas de lock y budget. El nombre de base es sugerido; comprobar en el panel que permanezca en Free y que los sobrecargos estén deshabilitados. No compartir ni copiar aquí los tokens.
2. Preparar una instantánea pública, sintética o revisada, con el esquema descrito por el importador. No exportar D1 productivo para esta prueba.
3. En el worktree, configurar `TURSO_DATABASE_URL` y `TURSO_SYNC_AUTH_TOKEN` como variables de entorno del proceso de inicialización y ejecutar:

   ```powershell
   node scripts/initialize-turso-public-catalog.mjs --input .\fixtures\turso-public-catalog.json --apply
   ```

4. Guardar `TURSO_DATABASE_URL`, `TURSO_READ_AUTH_TOKEN` y `TURSO_SYNC_AUTH_TOKEN` como secretos del entorno aislado de canary; no escribirlos en los JSONC versionados. Ningún cron está configurado.
5. Inicializar con fixture exclusivamente sintética y revisar conteo/hash/respuesta, luego medir latencia p50/p95/p99, filas leídas/escritas, bytes sincronizados y uso de almacenamiento desde la cuenta Turso aislada. Todavía no se pudo hacer una medición cloud real porque no hay URL ni token de Turso en el entorno de trabajo. Ningún canary está desplegado por este candidato.
6. Antes de solicitar cualquier sincronización contra D1, ejecutar `Turso isolated canary preflight` en GitHub Actions. El reusable gate falla cerrado si las métricas de Cloudflare son insuficientes, incompletas o antiguas. Ese flujo solo prepara la validación sintética; el acceso real al origen requiere diseñar un paso explícitamente autorizado y no se activa desde este repositorio.

Para controlar la cuota mensual sin habilitar gastos, dejar deshabilitados los overages en el panel, registrar al inicio de cada prueba los contadores Free de lecturas, escrituras, almacenamiento y sincronización y detener el canary al alcanzar el presupuesto interno acordado. La documentación oficial publica para Free 500 millones de filas leídas, 10 millones escritas, 5 GB de almacenamiento y 3 GB de sincronización mensual; los límites y los contadores del panel deben verificarse antes de cada etapa. El código actual tiene presupuesto defensivo de D1 por corrida/día y límites de filas/respuesta, pero todavía no hace un hard-stop mensual basado en métricas de uso de Turso. No habilitar tráfico amplio hasta que el operador pueda leer el contador real del proveedor y se incorpore/valide ese kill switch.

## Rollback

La reversión de código es quitar `PUBLIC_APP_BACKEND=turso` (o desplegar la revisión anterior); el endpoint vuelve a D1 en la siguiente solicitud y la caché queda separada por versión. Esto solo es seguro si el presupuesto D1 permite el tráfico: no se hace fallback automático ante errores Turso. La base Turso contiene una proyección recreable y puede dejarse fuera de servicio; no hay migración inversa ni datos privados que restaurar.

## Datos del plan verificados el 2 de diciembre de 2026

Turso Free figura con 100 bases, 5 GB de almacenamiento, 500 millones de filas leídas al mes, 10 millones de filas escritas al mes y 3 GB de sincronización mensual. El pedido mencionaba las primeras cuatro cifras, y omitía los 3 GB de sincronización. Cloudflare D1 Free figura con 5 millones de filas leídas y 100.000 filas escritas por día; exceder los límites diarios detiene las consultas hasta el siguiente reinicio UTC. La disponibilidad gratuita no sustituye el presupuesto operativo ni el monitoreo.

Fuentes oficiales: [precios de Turso](https://turso.tech/pricing), [límites y métricas de D1](https://developers.cloudflare.com/d1/platform/pricing/), [exportación de D1](https://developers.cloudflare.com/d1/best-practices/import-export-data/), [cliente web de libSQL y transacciones batch](https://docs.turso.tech/sdk/ts/reference) y [permisos granulares de tokens SQL](https://docs.turso.tech/sdk/authorization/fine-grained-permissions).
