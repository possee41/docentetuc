# Turso como proyección pública de lectura

## Decisión

El primer conjunto elegido es la respuesta anónima `GET /api/public-app`. Esa ruta ya devuelve solo publicaciones públicas recientes (hasta 440 filas) y estado de sincronización. Se puede servir esa selección desde una base Turso dedicada sin mover autenticación, perfiles, sesiones, agenda, guardados, recordatorios, notificaciones ni seguimiento personal.

La tabla `publications` del proyecto actual mezcla fuentes públicas de SIME, capacitaciones, noticias e información de las Juntas. Los sincronizadores, las búsquedas completas y las acciones autenticadas siguen dependiendo de D1. La integración conserva D1 como fuente de verdad de esas importaciones; Turso recibe una proyección explícita y de solo lectura para esta ruta. No se copia ninguna tabla de usuario ni se hacen escrituras desde solicitudes web.

Si `PUBLIC_APP_BACKEND=turso`, la ruta consulta Turso. Si falta una credencial o falla el servicio, devuelve 503 y no reintenta en D1. Si la variable no está seleccionada, se conserva la ruta D1 existente. La clave de Cache API incluye proveedor y versión del catálogo, para que un cambio de proveedor no reutilice por error una respuesta guardada del otro.

## Datos que se copian

`turso/migrations/0001_public_catalog.sql` define solo las columnas públicas necesarias de `publications` y cinco campos de `sync_state`. Se incluyen índices para la selección del inicio. Se excluyen perfiles, cuentas, sesiones, favoritos, relaciones persona-publicación, preferencias y datos de agenda.

La inicialización requiere una base Turso vacía, un JSON revisado de versión 1 y el indicador `--apply`. El importador limita el catálogo a 440 filas y el estado a 64 fuentes; rechaza otras columnas, filas retiradas, IDs duplicados y nombres de metadatos que podrían contener datos personales. El chequeo automatizado reduce errores accidentales, pero no reemplaza la revisión humana de los valores públicos antes de importar.

## Sincronización y límites actuales

Los sincronizadores existentes siguen escribiendo D1 y no se modificaron. Un Worker nuevo e independiente lee cada seis horas la misma selección pública acotada y la proyecta en Turso. Tiene una bandera `TURSO_SYNC_ENABLED=false` por defecto, obtiene una concesión antes de sincronizar, calcula un hash por publicación y aplica los cambios en una transacción atómica. Una corrida puede cambiar como máximo 440 publicaciones, 60 estados y 440 bajas. La respuesta batch se limita a 4 MB. Antes de consultar D1, el Worker reserva presupuesto en Turso; mide los `rows_read` reales que informa D1 y permite como máximo 50.000 por corrida y 200.000 en un día UTC. Si una consulta supera el presupuesto de corrida, la proyección se deja como estaba y no vuelve a leer D1 hasta el día siguiente. La cuota diaria agregada tolera así unas cuatro corridas con el peor caso presupuestado, y el cron las espacia seis horas. La nueva configuración de cron apunta a una base D1 ficticia; no se activó ni desplegó. Volver a inicializar una base Turso no vacía se bloquea deliberadamente.

El endpoint limita el resultado a 500 filas y conserva la caché de 60 segundos. La respuesta remota usa una sola consulta HTTP al cliente web de libSQL. Con cuatro corridas por día, 30 días y el máximo de 944 operaciones de fila por corrida (cambios, estados, bajas, bloqueo y presupuesto), el límite modelado es aproximadamente 113.000 escrituras Turso al mes, antes de medir el contador real del proveedor. El endpoint limita las filas devueltas por respuesta, pero no el total de filas que el motor escanea ni el agregado mensual según tráfico. La cuota del proveedor debe monitorizarse por separado; el kill switch del sincronizador y `PUBLIC_APP_BACKEND=d1` apagan la ruta de proyección, aunque el cambio a D1 solo es seguro con presupuesto suficiente.

El presupuesto incremental del sincronizador está limitado a 200.000 filas leídas por día en D1 (4% de su cuota diaria indicada), más cualquier exceso de una única consulta que supere los 50.000 y haga que el Worker cierre su presupuesto diario. El plan de consulta en una SQLite local sintética de 50.000 publicaciones usa el índice compuesto para `informacion`, usa el índice `(kind, ends_at)` para el resto y ordena los candidatos por prioridad en B-trees temporales. Ese orden dinámico puede leer muchas filas candidatas; el Worker lo mide con `meta.rows_read` y se detiene si excede el límite. El ahorro real depende del tráfico, centros de datos, aciertos de caché e índices y se calcula con telemetría de producción, que no se consultó ni exportó.

El workspace también tiene una guarda de cuota de cuenta basada en Cloudflare Analytics en el worktree aislado `DocenteTuc-comunicados-candidate`. No la copié ni modifiqué. La nueva proyección tiene su presupuesto local por corrida/día, pero aún no consume el resultado de esa guarda central. El cron permanece apagado; antes de habilitarlo en una cuenta real, una ejecución debe requerir tanto el preflight central fresco como su margen suficiente y después aplicar el presupuesto local.

## Compatibilidad y límites SQLite

La consulta de inicio existente usa `json_valid`, `json_extract`, `datetime`, ordenamientos y `LIMIT`; el esquema conserva los nombres y tipos SQLite que esa consulta necesita. D1 y Turso usan SQLite/libSQL, pero no son intercambiables en transacciones operativas, extensiones, cuotas, índices, latencia ni APIs de acceso. El endpoint evita transacciones de escritura. La instalación usa la API web de `@libsql/client`, que depende de HTTP y es compatible con el runtime de Workers. No se trasladan Drizzle ni las migraciones de D1: el catálogo tiene su propia migración SQL.

Las consultas completas de búsqueda de `app/api/search` y los chequeos autenticados de publicación continúan en D1. Esto evita romper las relaciones que siguen almacenadas allí y limita el primer corte a una interfaz que ya es públicamente serializable.

## Preparación de una prueba aislada

1. Crear manualmente una base vacía en Turso Free. Para inicializar el esquema una vez, crear un token SQL temporal de esa base con permisos de lectura y escritura y revocarlo al terminar. El endpoint web usa otro token de solo lectura, por ejemplo `turso db tokens create docentetuc-public-read --read-only`. El Worker de sincronización usa un tercer token, restringido a la misma base: `all:data_read`, `publications:data_add,data_update,data_delete`, `sync_state:data_add,data_update`, `turso_catalog_sync_lock:data_update` y `turso_catalog_sync_budget:data_update`. No usar tokens de plataforma ni organización en los Workers. Mantener los tres como secretos. No habilitar un plan pago.
2. Preparar una instantánea pública, sintética o revisada, con el esquema descrito por el importador. No exportar D1 productivo para esta prueba.
3. En el worktree, configurar `TURSO_DATABASE_URL` y `TURSO_SYNC_AUTH_TOKEN` como variables de entorno del proceso de inicialización y ejecutar:

   ```powershell
   node scripts/initialize-turso-public-catalog.mjs --input .\fixtures\turso-public-catalog.json --apply
   ```

4. Guardar `TURSO_DATABASE_URL` y `TURSO_READ_AUTH_TOKEN` solo en `wrangler.turso-canary.jsonc`. Guardar el URL y `TURSO_SYNC_AUTH_TOKEN` en `wrangler.turso-sync-canary.jsonc`; el Worker de sync tiene cron a las 00:00, 06:00, 12:00 y 18:00 UTC, pero su kill switch queda apagado hasta crear una base D1 de canary real.
5. Activar primero el Worker de sincronización en un canary con fixture y revisar `d1RowsRead`, hashes, bytes y desfase máximo. Después, activar `PUBLIC_APP_BACKEND=turso` en un canary separado y medir `rows_read`, bytes y latencia. Ningún canary está desplegado por este candidato.

## Rollback

La reversión de código es quitar `PUBLIC_APP_BACKEND=turso` (o desplegar la revisión anterior); el endpoint vuelve a D1 en la siguiente solicitud y la caché queda separada por versión. Esto solo es seguro si el presupuesto D1 permite el tráfico: no se hace fallback automático ante errores Turso. La base Turso contiene una proyección recreable y puede dejarse fuera de servicio; no hay migración inversa ni datos privados que restaurar.

## Datos del plan verificados el 2 de diciembre de 2026

Turso Free figura con 100 bases, 5 GB de almacenamiento, 500 millones de filas leídas al mes, 10 millones de filas escritas al mes y 3 GB de sincronización mensual. El pedido mencionaba las primeras cuatro cifras, y omitía los 3 GB de sincronización. Cloudflare D1 Free figura con 5 millones de filas leídas y 100.000 filas escritas por día; exceder los límites diarios detiene las consultas hasta el siguiente reinicio UTC. La disponibilidad gratuita no sustituye el presupuesto operativo ni el monitoreo.

Fuentes oficiales: [precios de Turso](https://turso.tech/pricing), [límites y métricas de D1](https://developers.cloudflare.com/d1/platform/pricing/), [exportación de D1](https://developers.cloudflare.com/d1/best-practices/import-export-data/), [cliente web de libSQL y transacciones batch](https://docs.turso.tech/sdk/ts/reference) y [permisos granulares de tokens SQL](https://docs.turso.tech/sdk/authorization/fine-grained-permissions).
