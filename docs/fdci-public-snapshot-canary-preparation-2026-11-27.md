# Canary integrado FDCI: preparación cerrada

No se ha desplegado ni escrito en D1. El único destino permitido para este ensayo es
`docentetuc-web-juntas-canary-1-2`, D1 `0979f2c2-0e96-4b5c-811b-adcccc2dbd6d`,
namespace SQLite `fd5a575222df418ca357f59e87ab3183`. El otro Canary web de FDCI
no tiene binding `PUBLIC_SNAPSHOT` y no sirve para esta medición. El Worker de
producción `docentetuc` y D1 `baaf5886-0123-4948-96da-aa7106424549` quedan fuera.
El tag de migración original del Worker Canary es `public-snapshot-canary-v1`;
se conserva exactamente para reutilizar la clase y namespace existentes.

## Preparación local y preflight remoto de solo lectura

1. Ejecutar el build integrado y `node scripts/prepare-public-snapshot-canary.mjs`.
   El Wrangler del ensayo arranca cerrado, sin rutas, Cron ni FDCI automática.
   La clase de cierre sólo existe en el bundle Canary; la compilación productiva
   sigue usando `lib/public-snapshot.ts`.
2. Antes de cualquier despliegue, comprobar por API el nombre efectivo, binding
   D1 exacto, namespace exacto, versión previa, ausencia de Cron y rutas, y los
   flags FDCI cerrados. `scripts/fdci-canary-config-inspector.mjs` hace esta
   comprobación con endpoints REST fijos, sigue toda la paginación y archiva las
   respuestas fuera de Git. Si una respuesta está incompleta o difiere, detenerse.
   Esta comprobación todavía debe ejecutarse con autorización de lectura remota.
   El namespace pertenece al
   Worker Canary y sus dos objetos históricos no tienen datos almacenados.
3. Exportar **la D1 Canary** a `.wrangler/fdci-public-canary/before.sql` y guardar
   versión, lista de objetos, definiciones de los tres triggers históricos,
   conteos y hashes ordenados de publicaciones, revisiones, checkpoints y firmas.
   Confirmar que no existen `public_snapshot_revision` ni `fdci_import_checkpoint`,
   que no hay publicaciones FDCI ni IDs con prefijo `fdci:canary:snapshot:20261127:`.
   Estos hechos se observaron el 27/11/2026 y deben revalidarse antes de escribir.

   ```powershell
   node node_modules/wrangler/bin/wrangler.js d1 export docentetuc-sources-canary-1-2 --remote --config wrangler.1.2-public-snapshot-canary.jsonc --output .wrangler/fdci-public-canary/before.sql
   ```

## Escrituras Canary que requerirán autorización específica

### Ejecutor, bitácora y recuperación parcial

Las fases SQL se ejecutan solo mediante `runCanarySql()` en
`scripts/public-snapshot-canary-db.mjs`, con el config fijo y el handle D1
efectivamente enlazado al Worker Canary. La alternativa REST local preparada en
`scripts/public-snapshot-canary-d1-rest.mjs` fija cuenta, endpoint y UUID; admite
solo las consultas de baseline y las sentencias de la fase solicitada. No acepta
SQL ni endpoint alternativos, conserva `results` y `meta` de D1, rechaza redirects
y errores HTTP/envelope/resultado. No reintenta operaciones ambiguas. Las pruebas
usan transporte simulado: no se enviaron solicitudes. El token vive solo en
memoria y no se incluye en errores ni registros; el alcance real del token sigue
siendo el definido por Cloudflare.

El ejecutor consulta la identidad desde ese mismo destino antes de cada sentencia;
no acepta una identidad interna aportada por el operador. Antes del baseline,
ejecutar en Miniflare/workerd local ambas migraciones autorizadas y obtener el
inventario resultante de `sqlite_master` (`type`, `name`, `sql`) como
`expectedMigrationObjects`. `captureCanaryBaseline()` guarda esas definiciones
junto al inventario y hash/conteo iniciales. Conservar el baseline fuera de Git
durante todas las fases. Cada respuesta debe confirmar `success:true`; fallos o
resultados ambiguos detienen la secuencia y no se reintentan automáticamente.
No ejecutar directamente el archivo de restauración ni importar el dump completo
para “deshacer” una fase parcial.

Antes/después de cada fase guardar fuera de Git el manifiesto, inventario y
conteos/hashes. Si una migración se interrumpe, detener ensayo, inspeccionar los
objetos ya creados; quitar únicamente los objetos de esa migración ausentes del
inventario inicial y cuya definición coincida exactamente con el SQL autorizado.
Si hay discrepancia, no ejecutar DROP y escalar recuperación manual limitada a
esta D1. El fixture se elimina por el prefijo + fuente + content_hash reservado.

1. Con baseline confirmado, ejecutar mediante `runCanarySql()` **solo** las
   migraciones `0032` y `0101`, y luego el fixture `scripts/public-snapshot-canary-fixture.sql`.
   El parser conserva cada bloque `CREATE TRIGGER ... BEGIN ... END` como una
   sentencia. El ejecutor verifica que se agregaron únicamente los objetos de
   esas migraciones y 152 comisiones FDCI sintéticas (76 próximas y 76 abiertas),
   sin cambiar publicaciones históricas. Su resumen de 5 KiB aproxima la carga
   máxima de la respuesta pública. La fuente y URL indican que son sintéticas.
2. Desplegar el candidato integrado **solo** al Worker Canary con el Wrangler
   cerrado y una clave temporal aleatoria en el secreto
   `PUBLIC_SNAPSHOT_CANARY_SECRET`. Antes de abrir, comprobar que el POST privado
   de cierre rechaza claves erróneas y una identidad D1 incorrecta. No registrar
   la clave ni incluirla en Git.
3. Abrir únicamente `PUBLIC_SNAPSHOT_CANARY_ENABLED=true` y
   `PUBLIC_SNAPSHOT_CANARY_UNTIL` dentro de los siguientes 300 segundos. Hacer
   exactamente dos GET sin parámetros a `/api/public-app` con la clave: uno frío,
   uno antes del TTL de 60 segundos. Correlacionar cada Ray ID, versión, HTTP,
   CPU nativa Worker y CPU nativa DO por `durableObjectId`, seis consultas D1
   previstas en frío y cero en caliente, bytes y 152 FDCI presentes. Contar
   las consultas efectivas en los spans D1 de la traza; el Invocation Log
   registra CPU por invocación, no el total D1. Si las trazas faltan, el
   conteo efectivo queda indeterminado y no se inventa a partir del código.
   Las trazas están habilitadas con muestreo 100 % solo en este Canary finito;
   comprobar antes la cuota gratuita de observabilidad. Sin
   reintentos automáticos, importaciones ni fuentes oficiales.

## Cierre y restauración

Conservar intacta la ventana original `PUBLIC_SNAPSHOT_CANARY_UNTIL` hasta cerrar;
no vaciarla ni extenderla. Antes del vencimiento, el POST privado de cierre
persiste el bloqueo de lecturas, espera las solicitudes ya admitidas y responde
HTTP 202 con `closed:false`; conserva aún el almacenamiento. Tras el vencimiento,
repetir el POST con la clave temporal: el Durable Object verifica la identidad,
cancela la alarma, ejecuta `deleteAll()` y solo entonces devuelve HTTP 200 con
`closed:true`. Si alguna limpieza falla, no declara cierre exitoso y se detiene
la restauración.

Después de HTTP 200, comprobar que el almacenamiento del objeto está vacío. No
queda marcador persistente tras `deleteAll()`; nuevas lecturas se rechazan por
el vencimiento de la ventana original, incluso después de reiniciar el objeto.
`runCanarySql({phase:'restore'})` exige el baseline conservado y compara
byte por byte el SQL de cada objeto nuevo con la definición generada en
Miniflare/workerd. Un trigger alterado conservando su nombre hace abortar la
restauración. También verifica datos históricos y esquema antes y después del
cierre. Exige HTTP 200 con `closed:true` y un recibo persistido del inspector
`scripts/public-snapshot-canary-do-inspector.mjs`; no acepta un booleano
`storageEmpty` suministrado por quien ejecuta. El inspector consulta el endpoint
oficial [List Objects in a Durable Object namespace](https://developers.cloudflare.com/api/resources/durable_objects/subresources/namespaces/subresources/objects/methods/list/) del namespace fijo, procesa todos los cursores, conserva las
respuestas originales y valida el ID exacto y `hasStoredData:false`. El recibo
queda fuera de Git en `.wrangler/fdci-do-evidence/` y el restaurador verifica su
SHA-256, namespace, ID y páginas antes de cualquier `DELETE` o `DROP`.

El endpoint de listado entrega IDs y `hasStoredData`, pero no nombres lógicos.
El bundle Canary incorpora `POST /__fdci_public_snapshot_canary_identity`, una
ruta privada que exige la clave temporal y la identidad efectiva de D1, incluso
con la ventana cerrada. Deriva el ID exclusivamente mediante
`env.PUBLIC_SNAPSHOT.idFromName('public-app-v1')`; no llama `get()`, `fetch()` ni
RPC y no escribe D1 o almacenamiento DO. La ruta solo existe en el bundle Canary.
El inspector obtiene primero esa evidencia del Worker y la vincula por hash con
el inventario paginado de DO; no acepta IDs manuales ni deduce el objeto por
posición. Todavía no se ha consultado el Canary ni se ha obtenido un ID remoto:
esta verificación queda para el despliegue cerrado posteriormente autorizado.
Sin ambos registros verificables no existe autorización suficiente para
restaurar. Si identidad, baseline, DDL o cierre no coinciden, no ejecuta ningún
`DELETE` ni `DROP`. Revalida la identidad antes de cada sentencia y exige
`success:true`, resultados y metadatos válidos. El archivo
`scripts/public-snapshot-canary-restore.sql` es deliberadamente no ejecutable;
no usar `wrangler d1 execute --file` para restaurar.

El inspector independiente `scripts/fdci-canary-config-inspector.mjs` consulta
versiones activas y porcentajes, versión de rollback, bindings efectivos, flags,
workers.dev, previews, dominios, rutas y Cron. Solo hace GET contra destinos
fijos; guarda las respuestas fuera de Git, redacta valores sensibles y falla
cerrado ante errores, permisos insuficientes o paginación incompleta. Sus
pruebas usan HTTP simulado; esta tarea no realizó consultas remotas.

## Métricas y presupuesto operativo

`scripts/fdci-canary-quota-inspector.mjs` usa únicamente las consultas de
GraphQL Analytics documentadas para Workers, D1 y Durable Objects, con fechas
calculadas en UTC y cuenta fija. Guarda cada respuesta GraphQL fuera de Git,
no guarda la cabecera `Authorization`, no reintenta y rechaza HTTP/GraphQL
fallidos o una cuenta incompleta. El token requiere permiso de lectura analítica;
no se creó ni probó uno en esta tarea. Su uso local posterior, cuando se autorice
la consulta remota, es importar `createFdciCanaryQuotaInspector`, pasar
`process.env.CLOUDFLARE_API_TOKEN` y llamar `inspect()`; la evidencia va a
`.wrangler/fdci-quota-evidence/`.

El verificador muestra solicitudes Workers, percentiles CPU crudos por bucket,
filas y tamaño D1, solicitudes/CPU cruda DO y presupuesto. No suma percentiles
como CPU total ni compara el valor crudo de GraphQL con el límite de 10 ms: la
documentación consultada no especifica unidad para esos campos. La CPU nativa
por invocación se debe leer en Workers → Observability → Invocation Logs. Los
ejemplos públicos de GraphQL DO documentan `cpuTime`, no equivalencia con
duración facturable en GB-s ni lecturas/escrituras SQLite; tampoco dan una
dimensión suficiente para atribuir esas métricas al namespace Canary. Esos
campos quedan nulos y se señalan para revisión en Durable Objects → Metrics.
Observability de logs/trazas se revisa en Observability → Billable Usage, no se
trata como métrica GraphQL ni se supone que falte consumo por mostrar cero.

Desde el 01/12/2026 Cloudflare anuncia para Free 500.000.000 bytes de ingesta
diaria compartida y siete días de retención. La cuota y el uso efectivos todavía
deben comprobarse en Billable Usage. Los datasets adaptativos no aportan un
watermark uniforme; por eso este inspector informa frescura y muestreo como no
verificados y no puede producir `APTO` por sí solo. Aun si una cuota conocida
resulta insuficiente, produce `NO_APTO`.

Presupuesto revisado para el ejecutor de preflight (estimación operativa, no uso
observado): las fases `Predeploy` y `Postdeploy` ejecutan cada una tres lecturas
D1 REST (identidad, inventario y publicaciones), seis consultas GraphQL por fase
y las consultas GET de configuración, cuya cantidad depende de la paginación de
zonas/rutas. Se suman seis lecturas D1 y seis consultas GraphQL al recorrido
anterior: 79 llamadas D1 estimadas, ≈3.897 filas leídas asumiendo 248
publicaciones para cada baseline, ≈1.826 filas escritas más efectos DDL no
medidos, y 12 consultas GraphQL. La cifra D1 no incluye el costo facturable del
respaldo/export; se concilia con `meta.rows_read`/`meta.rows_written` en las
evidencias locales. Antes de restaurar: 61 llamadas y ≈3.888 filas leídas bajo
esa misma suposición; reserva independiente para restauración: al menos 18
llamadas, nueve lecturas de identidad y 152 eliminaciones de fixture, más DDL.
El número de filas baseline es variable y se recalcula con cada ejecución. Se
mantienen 26 solicitudes Worker como presupuesto (21 operación y 5 de cierre),
25 DO (20 operación y 5 reservadas) y exactamente dos GET de medición. Las
consultas API de configuración/DO y la paginación se contabilizan aparte y no
son solicitudes Worker/DO; su número depende del inventario. Se conserva el
colchón interno del 20 %, sin asumir que sustituye el margen real del panel.
Los límites/cuotas efectivas de Workers, D1, DO y Observability requieren
verificación manual; valores ausentes o sin watermark dejan el ensayo
`INDETERMINADO` y no autorizan consumo.

Al iniciar ejecución, configurar el Worker a cerrado inmediatamente tras cada
fallo. Ante despliegue fallido no abrir la ventana; ante fallo de GET, vencimiento,
métrica faltante o CPU sobre objetivo, cerrar sin reintento de lectura. Si
deleteAll o restauración D1 falla, conservar clave y bundle Canary, detener
operaciones posteriores, verificar el objeto fijo por API y completar solo la
limpieza de IDs de fixture/tablas ausentes del baseline. Una lectura ambigua se
concilia con logs/Ray ID antes de cualquier segunda solicitud.

## Umbrales y presupuesto

Objetivos internos provisionales: Worker frío ≤8 ms; Worker preparado ≤5 ms;
DO frío ≤100 ms; DO preparado ≤10 ms. Límites oficiales: Worker Free 10 ms CPU
por HTTP; DO 30 s CPU por invocación. Seis consultas del DO frío y cero con
snapshot preparado; cero consultas del Worker medidas aparte; escrituras D1 en
GET = 0; lecturas D1 previstas en frío ≤400 filas de publicaciones + 1 sync +
1 checkpoint + 1 revisión + hasta 400 fechas; snapshot 0–2 MiB en DO, sin superar
los 8 MiB por valor; 152 sintéticas, 400 publicaciones totales; postcierre cero
snapshot/chunks y cero fixture tras restaurar. Los valores de filas son techo
conservador del fixture, no consumo medido. Faltan métricas nativas => inconcluso.

Presupuesto del ciclo completo (estimación, no consumo real ni saldo restante):

| Recurso | Presupuesto previsto | Notas |
| --- | ---: | --- |
| Llamadas API D1 | 79 estimadas | Incluye 6 lecturas de preflight (3 por fase); 20 sentencias, 20 identidades previas, 26 consultas de control y 6 lecturas frías. Export y DDL no cuantificados; no es máximo contractual. |
| Filas D1 leídas | ≈3.897 | Incluye dos baselines con 248 publicaciones cada uno como supuesto; variable con el catálogo efectivo. Conciliar con cada `meta.rows_read`. |
| Filas D1 escritas | ≈1.826 + DDL | Incluye inserción/eliminación de 152 publicaciones, disparadores e índices; DDL puede añadir consumo. Conciliar con cada `meta.rows_written`. |
| Export D1 | 1 | El respaldo queda local y fuera de Git. Lecturas facturables del export no cuantificadas. |
| Solicitudes Worker | Tope 25 | Incluye validaciones, exactamente dos GET de medición, los dos POST de cierre, comprobación posterior y contingencias. |
| Solicitudes DO | Tope 25 | Incluye las dos lecturas, las fases de cierre y contingencias. |
| Almacenamiento DO | Contado aparte | Cada GET hace transacción de contador: dos lecturas y una escritura; el camino frío carga manifiesto/chunk y guarda manifiesto/chunk. El cierre bloquea, elimina alarma y ejecuta `deleteAll()`. Confirmar el consumo SQLite DO con métricas. |
| Observabilidad | Hasta 25 invocaciones Worker + 25 DO | Muestreo 100 % solo durante Canary; requiere CPU y trazas verificables para los dos GET. |
| Reserva para restauración | Dentro de los topes anteriores | Separar del presupuesto de ensayo y no consumirla en reintentos. Si el margen disponible no alcanza, no comenzar. |

El cálculo de 79 llamadas es estimativo: las 20 sentencias abarcan migraciones,
fixture y limpieza; las identidades y validaciones son llamadas API separadas.
Los baselines añadidos por el preflight consultan toda la tabla histórica de
publicaciones en dos fases; el tamaño real puede cambiar la cuenta de filas. El propietario confirmó visualmente el
plan Workers Free y zona Free el 28/11/2026, sin método de pago. Sigue pendiente
consultar consumo y margen operativo antes del ensayo. La cuota restante no se
deduce del plan contratado ni de los agregados de uso.

## Ejecutor consolidado de preflight (solo lectura)

Desde la raíz del worktree, Windows PowerShell 5.1 ejecuta el orquestador Node
sin token en argumentos, variables de entorno ni archivos temporales:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\fdci-canary-preflight.ps1 -Phase Predeploy
```

`Read-Host -AsSecureString` oculta el token. Para la fase posterior a un
despliegue Canary cerrado, usar `-Phase Postdeploy`; el wrapper pide además la
clave diagnóstica temporal también oculta. El token solo se envía al proceso
Node por stdin y no se guarda ni imprime. Evidencias y reporte consolidado se
escriben bajo `.wrangler/fdci-preflight-evidence/`, excluido de Git. El reporte
guarda el baseline completo de publicaciones; proteger ese directorio como dato
privado y no adjuntarlo a Git/issues.

`Predeploy` verifica configuración/bindings/versiones/rutas/Cron/flags,
consulta baseline D1 y ausencia de objetos/fixtures de migración, inventaría
cuotas y diferencia datos manuales pendientes. Solo si configuración y
baseline pasan informa `APTO_PARA_AUTORIZACION_SEPARADA` para un despliegue
cerrado. No exige la identidad DO que solo puede obtenerse del binding runtime
después de ese despliegue. Ejecutar `Postdeploy` con la ventana cerrada y antes
de cualquier migración: añade el diagnóstico privado y listado paginado del
objeto DO, y vuelve a validar D1. Ninguna fase abre la ventana,
despliega, escribe D1/DO, ni hace GET públicos. El ejecutor no habilita por sí
mismo migraciones: aun con prechecks correctos, toda escritura requiere nueva
autorización y el procedimiento existente `runCanarySql()`.

Permisos mínimos funcionales del API token: lectura de configuración Workers
(scripts/deployments/versions/subdomain/schedules/domains/routes), consulta
SQL D1 en la base Canary, lectura de Durable Objects/namespace y Analytics
Read para GraphQL; limitar cuenta y recursos Canary donde Cloudflare lo permita.
El API D1 ejecuta SQL mediante POST aunque el adaptador acepta exclusivamente
tres sentencias `SELECT`. El permiso exacto que Cloudflare exige a ese endpoint
debe comprobarse en el editor de token antes de usarlo: si exige D1 Edit, ese
alcance puede permitir escrituras fuera de este ejecutor y no cumple mínimo
privilegio de solo lectura. En ese caso, no ejecutar el preflight D1 hasta que
el propietario decida una alternativa aprobada. No conceder Workers Edit,
permisos de secretos ni despliegue.

Confirmaciones manuales antes de medición/escritura: verificar en el panel
consumo restante y margen para Requests/CPU Workers, filas y almacenamiento D1,
solicitudes/duración facturable/almacenamiento DO y Observability. Comparar
Invocation Logs para CPU nativa por Worker, Metrics para DO/SQLite y Billable
Usage para logs/trazas; los agregados disponibles no verifican esas métricas ni
la frescura completa. Mantener sin consumir la reserva mínima independiente de
restauración (18 llamadas D1, cinco Workers y cinco DO dentro de los topes
totales), exactamente dos GET de medición, y detenerse si el margen de cualquier
recurso no cubre operación + restauración + colchón. Los presupuestos no son
cuotas observadas ni garantías de saldo gratuito.

El preflight actual no ejecutó llamadas remotas. La evidencia del plan Free
confirmada visualmente por el propietario tampoco acredita consumo disponible.

Luego ejecutar la fase `restore` del mismo `runCanarySql()` solo tras el cierre
confirmado y con el baseline capturado antes de las migraciones. Compara el
inventario, los datos históricos y los triggers preexistentes con ese baseline;
si difieren, no ejecutar drops ni importar el respaldo completo a ciegas:
identificar y restaurar exclusivamente la diferencia.
Retirar el secreto temporal, devolver el Worker a la versión de rutas previa que
conserva la clase DO registrada, y comprobar GET cerrado, cero Cron, ningún dato
sintético y ningún objeto con datos. El respaldo permanece local, fuera de Git.

La clase Canary no se incluye en el entrypoint productivo. La API confirmó que
la versión productiva vigente es `39780d23-fb0e-43dd-ad51-14bba15e411b` al
100 %, con dominio `docentetuc.com.ar`, D1
`baaf5886-0123-4948-96da-aa7106424549`, namespace DO
`858e9655787e4ebcb01f8b09c3d9510f`, Cron `1 * * * *` y `*/5 * * * *`.
Los secretos productivos presentes se llaman `AI_API_KEY`, `BETTER_AUTH_SECRET`,
`CRON_SECRET`, `GOOGLE_CLIENT_SECRET`, `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY` y
`VAPID_SUBJECT`; no se leyeron sus valores. También deben preservarse las
variables de IA, autenticación, pausas y snapshot. Antes de integrar producción,
recuperar el artefacto
de esa versión y reconciliar código, rutas, bindings, Cron, variables y secretos
con el candidato, preparando rollback compatible con la clase DO ya registrada.
Esta preparación no activa FDCI diaria.
