# Plan de independencia operativa de D1

## Estado comprobado del candidato

Este documento describe el código del candidato local, no una migración aplicada. En el candidato `codex/d1-independence-20261204`, base `5a69f6db5bc7d476b48c2af24bc7e84fc293796d`, se implementó el selector de almacén privado y se conectaron a él los consumidores web de identidad, perfiles, preferencias, guardados, agenda, seguimiento de designaciones, notificaciones, push, instalaciones, comunidad y roles administrativos. Los datos productivos no se consultaron ni trasladaron. D1 sigue siendo el modo por defecto y todavía se necesita para lectores/importadores públicos no migrados y para administración editorial de Noticias y algunos estados/controles operativos.

### Dependencias identificadas

| Dominio | Datos / funciones en D1 | Estado de reemplazo |
| --- | --- | --- |
| Identidad | Better Auth `user`, `session`, `account`, `verification`; perfiles, perfiles públicos, instalaciones y credenciales de instalación | `getPrivateD1()` selecciona libSQL en modo `AUTH_DATABASE_BACKEND=turso`; Better Auth y estado de sesión usan el mismo almacén. Compatible localmente; sin traslado productivo |
| Preferencias personales | `profiles`, `saved_publications`, `notifications`, `training_reminders`, `designation_tracking`, eventos manuales y agenda | Adaptadas al almacén privado. Las relaciones guardan IDs opacos y se hidratan por lotes desde el catálogo público, sin guardar su contenido privado |
| Push y notificaciones | suscripciones, preferencias, entregas, límites, avisos e instalaciones | Rutas web y despacho de push usan el almacén privado. Los títulos de avisos se resuelven por separado desde el backend público |
| Comunidad | reglas, moderadores, publicaciones, comentarios, denuncias, bloqueos, premoderación, restricciones y auditoría | Rutas, retención y permisos de administración usan el almacén privado; el test local cubre restricciones de FK, operaciones transaccionales e aislamiento |
| Noticias | edición, borradores, fuentes, aprobaciones, auditoría, controles, outbox | En el candidato local, las rutas administrativas y discovery usan el almacén privado seleccionado; el outbox privado proyecta solo campos públicos. Falta validación remota del esquema/operación y completar toda la cadena editorial sin D1 |
| Catálogos públicos | `publications`, estado/checkpoints de importación y proyecciones | Hay selección independiente de lectores para rutas cubiertas, proyección pública Turso por catálogo y receptores directos para varios orígenes. La búsqueda/rutas restantes y todos los lectores públicos todavía no están demostrados sin D1 |
| Automatización/importadores | puertas, leases, checkpoints y colas FDCI/Juntas/SIME, notificaciones y sincronización | News/Juntas y gateway compartido pueden guardar coordinación privada en Turso; la automatización FDCI también dispone de una ruta Turso con guard de presupuesto. Cron, sincronizadores heredados y otros controles aún requieren adaptación/verificación |
| Operación y administración | datos administrativos, búsqueda, coincidencias, IA, moderación y notificaciones | Múltiples rutas consultan D1 directa o indirectamente; se requiere adaptar cada consumidor y comprobar fallos parciales |

El manifiesto implementado en `scripts/audit-d1-sql-export.mjs` clasifica las tablas versionadas en identidad, persistencia personal, comunidad, catálogos públicos/mixtos, editorial privada y operación. En particular `news_items` contiene borradores y campos editoriales: ese dump se considera sensible aunque exista una proyección pública. La prueba revisa todas las declaraciones `CREATE TABLE` y `CREATE TRIGGER` de `migrations/` y `drizzle/`; el auditor también bloquea vistas, triggers desconocidos, tablas virtuales y referencias FK rotas. Cualquier tabla o trigger nuevo requiere clasificación antes de considerar un dump listo para revisión. La clasificación no autoriza copiar datos.

## Arquitectura objetivo

1. Mantener la aplicación web/Workers en Cloudflare y eliminar el binding D1 del runtime después de migrar todo consumidor.
2. Crear dos dominios lógicos y credenciales de mínimo privilegio: Turso `public` (lectura pública; writer solo importadores) y Turso `private` (Better Auth, sesiones y datos personales/comunidad). La cuenta Free comparte el presupuesto organizacional, por lo que la separación de bases y tokens protege acceso, no duplica cuotas ni almacenamiento gratuito.
3. Conservar IDs actuales como claves opacas sin recodificarlos. Persistir favoritos, agenda, coincidencias y preferencias como referencias por ID. Al no existir joins entre bases, resolver relaciones públicas mediante consultas por lotes al catálogo o una proyección mínima de lectura que no incluya atributos privados.
4. Usar un adaptador remoto de aplicación con interfaces explícitas para auth, datos privados y catálogo público; no simular `D1Database` indefinidamente. Cada operación debe fallar de manera independiente según su dominio. El catálogo público puede seguir operativo sin la base privada; la ausencia de la base privada no debe borrar/caducar sesiones ni presentarse como usuario anónimo.
5. Los importadores escriben de forma canónica directamente a Turso. Para Noticias, el flujo editorial sigue siendo autoritativo donde se decida conservarlo; el outbox debe pasar a un destino durable que no dependa de D1 antes de apagar D1.

### Implementación privada

- `db/auth-schema.ts`, `lib/turso-auth-database.ts` y `lib/auth-factory.ts` conectan Better Auth al driver web libSQL mediante Drizzle. `getPrivateD1()` y `AUTH_DATABASE_BACKEND=turso` seleccionan un almacén privado compartido; la falta de URL/token falla cerrado y no reintenta contra D1. D1 continúa como default de transición.
- `turso/private-migrations/0001_auth_identity.sql` conserva `user/account/session/verification`; `0002_private_account_data.sql` agrega perfiles, instalaciones, preferencias, referencias a publicaciones, notificaciones, push, agenda, designaciones, comunidad y administración. El esquema no crea `publications` ni replica texto del catálogo. La prueba compara columnas de todas las tablas privadas con la cadena local de migraciones D1.
- `lib/private-d1-adapter.ts` es una capa de compatibilidad temporal sobre libSQL. Implementa consultas y batches atómicos usados por los módulos actuales. Sus valores `rows_read` y `size_after` son ceros estructurales, no mediciones: `physical_usage_available=false`; no deben usarse para acreditar consumo facturable Turso.
- Rutas de app, perfil personalizado, IA (estado/perfil/límites), vínculo y borrado de cuenta, estado de sesión/rol, push, instalaciones, comunidad, retención, avisos administrativos y dashboard de cuentas usan el almacén privado seleccionado. El panel separa explícitamente publicaciones/estado de fuentes y los lee del backend público configurado. Las preferencias privadas conservan solo IDs públicos; los detalles se hidratan desde el backend público con consultas por lotes.
- Las pruebas locales sintéticas ejercitan aislamiento entre usuarios, lecturas/escrituras personales, administración/roles, cola de agenda, notificaciones con catálogo en otra base, validación de recordatorios de capacitación entre ambas bases, ausencia de tablas públicas en el esquema privado, rollback transaccional por fallo, propagación de indisponibilidad y compatibilidad de columnas. El receptor externo de recordatorios puede seleccionar el almacén privado y su catálogo de solo lectura; los tests D1 siguen aislando y validando la ruta heredada. No prueban cuotas reales, latencia remota ni operación productiva.
- Aún no se trasladaron cuentas/datos reales. La interfaz conserva la selección D1 por defecto; no habilitar `AUTH_DATABASE_BACKEND=turso` en producción hasta disponer de un corte aprobado y validar presupuesto Free vigente. Se validó localmente el despacho Cron sin `DB` y las operaciones de coordinación Turso; siguen pendientes las rutas programadas completas en Workerd, el outbox de catálogos generales y varios consumidores heredados. La independencia total de la aplicación no está completada.

### Dependencias residuales verificadas en código

- El endpoint `/api/sime` ahora utiliza `getPublicReadDatabase`; con `PUBLIC_APP_BACKEND=turso` lee el catálogo Turso y el selector no abre D1.
- Los lectores de Padrones, Comunicados, revisiones de Juntas, `/api/boards`, `/api/news`, `/api/public-app` y capacitaciones ya usan la selección pública por catálogo/global documentada arriba.
- `/api/admin/news` y `/api/internal/news-discovery` seleccionan ahora el almacén privado para editoriales/descubrimiento y el lector público para metadatos de origen. La migración privada `0003_private_news_editorial.sql` separa borradores, fuentes, auditoría, controles, estado y outbox. Sus triggers solo emiten Noticias publicadas y retiros; el estado reducido de fuentes también se proyecta y no incluye URLs, mensajes libres ni contenido candidato. La migración solo fue aplicada a SQLite sintética local. La tabla pública opcional `news_sync_status` está en `turso/migrations/0002_public_news_sync_status.sql` y también requiere aprobación antes de aplicarla a un destino real.
- `workers/news-source-receiver.mjs` y `workers/turso-public-catalog-outbox.mjs` aceptan modo privado explícito. El outbox tiene páginas de 100, índice local por tipo/ID, validación de payload, guard de recursos Turso, upsert idempotente antes del acuse y ninguna referencia a D1 en esa variante. La variante D1 conserva sus límites/guardas. La librería `@libsql/client` usada en Workers no expone `rowsRead` por consulta en su ResultSet: se reporta desconocido, no cero; el lote se limita por índice + `LIMIT 100`, y este límite lógico no se presenta como contador físico observado.
- La ruta `/api/sime` ahora obtiene su lector con `getPublicReadDatabase`; el selector Turso no abre D1. Los lectores públicos de Padrones, Comunicados, revisiones de Juntas, `/api/boards`, `/api/news`, `/api/public-app` y capacitaciones ya admitían selección pública.
- Los gateways común y exclusivo de Noticias guardan identidad y leases en el almacén privado cuando `AUTH_DATABASE_BACKEND=turso`; el privado conserva además checkpoints Juntas, estado de automatización FDCI y cola delta. `workers/juntas-checkpoint-gateway.mjs` usa el privado para cursores y el público para salud/avisos, con las guardas de recursos existentes. El wrapper de producción Juntas reenvía las referencias Turso sin cambiar su modo D1 predeterminado.
- Los receptores SIME, FDCI, INFoD/CeNET y Padrones/Comunicados ya pueden escribir el catálogo con `withTursoPublicOwner`; la selección Turso evita D1 como destino. El gateway común puede usar Turso privado para identidad/leases y exigir por separado el propietario Turso en las rutas que escriben catálogos. El outbox privado cubre Noticias publicadas.
- Residuales: `workers/turso-public-catalog-sync.mjs` conserva el camino de réplica D1 solo para el modo heredado y devuelve `D1_BRIDGE_RETIRED_IN_TURSO_MODE` antes de tocar proveedores si se selecciona independencia. Algunos reportes y tareas de diagnóstico siguen siendo D1-específicos. El wrapper Cron no consulta `DB`; la selección Turso de retención y push depende de sus rutas privadas/públicas correspondientes. El Cron no ejecuta el preflight de uso organizacional en cada tick: requiere monitoreo agregado y pausa operativa al aproximarse al umbral. Los flujos no configurados para propietario Turso fallan cerrados; no cambian silenciosamente al lector o escritor D1 cuando `AUTH_DATABASE_BACKEND=turso` sustituye el binding de control.
- Se probaron localmente, con `DB` omitido y archivo libSQL sintético, identidad, lease, control FDCI, checkpoint FDCI, checkpoint Juntas y gateway exclusivo Noticias. También se probó el despachador Cron aislado con backend Turso y sin binding D1; todavía falta ejecutar las rutas completas de retención/push bajo Workerd. El flujo completo de descubrimiento News y el outbox real no fueron repetidos en esta validación. `wrangler.cloudflare.jsonc` mantiene el binding D1 y cron `*/5`. No se cambió configuración operativa ni producción.
- `wrangler.cloudflare.jsonc` mantiene el binding D1 y un cron `*/5`; no se modificó producción ni se apagó el cron. La retirada de D1 requiere desacoplar y validar esos procesos, no solo cambiar lectores.

Las rutas sintéticas de gateways prueban D1 ausente para identidad/leases, checkpoint FDCI/Juntas y control de automatización; no prueban todos los Workers y rutas programadas desplegables, cuotas actuales, latencia remota ni migración de cuentas. Antes de seleccionar Turso en producción, `AUTH_DATABASE_BACKEND`, `PUBLIC_APP_BACKEND`, `PUBLIC_NEWS_BACKEND` y `TURSO_PUBLIC_OWNER_SOURCES` tienen que identificar los almacenes correspondientes; si falta un propietario público, el importador devuelve indisponibilidad y no escribe en D1.

### Verificación integral del dominio privado — 2026-12-04

`lib/private-domain-independence.integration.test.ts` aplica las migraciones privadas solo sobre `file::memory:` y configura un binding D1 centinela que lanza si se invoca. Sobre esa base ejercita Better Auth y sesiones, perfiles y preferencias, favoritos por usuario, comunidad con dos cuentas, avisos hidratados desde otro catálogo, rol administrativo y revocación de sesión al cerrar sesión. La aserción final confirma que el centinela D1 no se tocó y que el catálogo `publications` no existe en la base privada. La prueba de autenticación configurada usa el mismo adapter libSQL y también inicia el flujo OAuth simulado; las sesiones se crean con una configuración de autenticación de prueba sobre ese mismo almacenamiento sintético.

Resultado local: los 68 tests dirigidos del dominio privado pasaron, incluido el nuevo caso integrado; `pnpm exec tsc --noEmit` pasó. `pnpm test` ejecutó 684 tests: 682 pasaron y fallaron dos casos de `production-release-guard.test.ts` porque este checkout no tiene el artifacto `dist` y el guard detecta cambios de migración no autorizados en la rama base. No se alteraron migraciones ni se generó artifacto de despliegue para satisfacer ese guard. No se consultó Turso Cloud, Cloudflare ni datos productivos; por lo tanto esta evidencia prueba el comportamiento local con libSQL y D1 ausente, no disponibilidad, latencia ni cuotas de un servicio remoto.

Para una ejecución real de la aplicación sin D1 todavía se deben seleccionar explícitamente `AUTH_DATABASE_BACKEND=turso` y el backend Turso de cada catálogo público consumido (`PUBLIC_APP_BACKEND`, y `PUBLIC_NEWS_BACKEND` si se usa Noticias), y provisionar las migraciones y cuentas con un corte aparte autorizado. No se cambió la configuración de runtime ni se habilitaron sincronizaciones/cron. Si el almacén privado no responde, la autenticación y los datos privados deben responder como indisponibles; no se debe reinterpretar esa falla como sesión anónima ni volver a D1.

Turso es la ruta con menos costo de cambio demostrable: ya existen bases, cliente libSQL, guards de cuota, transferencias y rutas de lectura. Un segundo proveedor gratuito no ofrece una ventaja técnica acreditada aquí y agregaría un sistema de cuotas, credenciales y reconciliación nuevo. No se propone contratar servicios.

## Exportación consistente de D1: resultado y límites

La API oficial `POST /accounts/{account_id}/d1/database/{database_id}/export` produce un dump SQL y devuelve `at_bookmark`; el bookmark no cambia durante el trabajo de exportación. Se puede limitar a una lista de tablas. Cloudflare advierte que la base no puede servir consultas mientras el export está en curso; el trabajo puede cancelarse si no se sondea continuamente. El enlace de descarga firmado dura una hora. [`API de exportación D1`](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/export/), [`guía Wrangler import/export`](https://developers.cloudflare.com/d1/best-practices/import-export-data/).

Esto evita paginar cientos de páginas de lectura y permite una instantánea coherente del conjunto seleccionado. **No acredita que la exportación sea gratuita en filas leídas**: la documentación pública consultada no da un contador/costo facturable del export. Tampoco da una ventana máxima de bloqueo. Debe tratarse como costo D1 y riesgo de disponibilidad no cuantificados hasta confirmar con Cloudflare una exportación de prueba autorizada o evidencia de Analytics. El límite de 54,493,184 bytes es evidencia histórica de almacenamiento, no un tamaño actual confirmado ni el tamaño del dump. No ejecutar exportación productiva como experimento.

El dump puede contener contraseñas hash, tokens de sesión/OAuth, emails, perfiles, mensajes y credenciales de instalación. No subirlo a GitHub, artefactos, tickets o Turso público. Guardarlo cifrado en un medio local restringido con borrado definido. La salida `d1` es un dump para reimportar a D1; la conversión a Turso requiere validar compatibilidad SQL y restricciones en un entorno local. D1 export no está soportado para tablas virtuales; una ruta `sqlite3_cli_only` sí puede serializar FTS5, pero no se puede reimportar a D1. Cloudflare también advierte que los valores numéricos recuperados por JavaScript pueden perder precisión por encima de 52 bits; para el proceso final habrá que comprobar IDs/campos enteros grandes y no basar integridad en una exportación textual sin reconciliación. [`limitaciones conocidas de exportación`](https://developers.cloudflare.com/d1/best-practices/import-export-data/).

El auditor local de dump añadido aquí usa `node:sqlite` y no red: informa nombres de tabla, conteos, tamaños aproximados, hashes del esquema, cantidad de índices y errores de FK; jamás imprime valores de filas. No hace transferencia. Debe ejecutarse únicamente sobre una copia local expresamente autorizada:

```powershell
node scripts/audit-d1-sql-export.mjs --input <ruta-local-restringida>/d1-export.sql
```

Un dump desconocido, con referencias rotas o incompleto queda en `readyForReview=false`. La herramienta no modifica el archivo de entrada ni afirma que Turso ya contenga esos datos.

## Migración consolidada y verificable

### Fase 0 — medición y mapa

- Registrar tamaño y recuentos locales desde un dump autorizado; comparar con el manifiesto de tablas y migraciones remotas vigentes antes de construir destino.
- Conciliar migraciones divergentes/duplicadas (incluidos los dos candidatos `0038`) contra el historial real antes de crear cualquier base; no reescribir migraciones ya aplicadas.
- Estimar almacenamiento proyectado (export SQL y DB restaurada), y medir en una base local la conversión. El margen del plan Free debe incluir crecimiento y cuotas mensuales; sobrecuotas apagadas implica parar ante riesgo de exceder.

### Fase 1 — destino privado y auth en local

- Aplicar la cadena canónica de migraciones a una SQLite local vacía y a un archivo libSQL local sintético.
- Implementar un adaptador dedicado de Better Auth libSQL/Drizzle y mover auth más perfil primero, conservando user IDs, hashes, provider IDs, cuentas y sesiones vigentes. No renovar ni invalidar sesiones durante el corte.
- Migrar relaciones en orden FK: usuarios/cuentas/sesiones, perfiles, preferencias/guardados/agenda, notificaciones/push, comunidad y auditorías. Verificar recuentos, hashes por tabla, FK, claves únicas y pruebas login/logout/refresh.

### Fase 2 — catálogo público

- Reusar recibos de Noticias (no repetir los backfills completos). Conciliar todas las filas y fuentes; inicializar los otros catálogos por páginas acotadas o export selectivo si su costo y bloqueo están aprobados.
- Cambiar writer por importador/catálogo; validar altas, cambios, retiros, reintentos y cola durable sin escrituras permanentes duplicadas.
- Mover búsqueda, detalle, filtros, paginación, portada, capacitaciones y operaciones personalizadas al nuevo catálogo. Mantener IDs estables para favoritos y agenda.

### Fase 3 — operaciones privadas y failover

- Adaptar cada ruta API, cron/Worker, acción admin, push, IA y herramienta de datos; inventariar llamadas D1 directas e indirectas hasta que el build no tenga binding D1 requerido.
- Probar D1 completamente ausente y cada base Turso ausente por separado. Catálogo público permanece utilizable si la privada falla; auth/persistencia devuelve indisponibilidad 503 sin cerrar sesión ni degradarse a anónimo.
- Desplegar un módulo por lote con señales de lectura, escritura, latencia, errores y cuota; no borrar D1 hasta comprobar recuperación desde backups y rollback probado.

### Fase 4 — finalización y rollback

- Congelar writers D1, tomar export/bookmark final, reproducir delta desde el bookmark/cambio journal/outbox, reconciliar cardinalidad/hash/FK, cambiar readers y writers, y conservar snapshot inmutable cifrado.
- Rollback antes del corte: nada cambia. Rollback después: revertir rutas por feature flags; recuperar delta Turso→D1 solo con escritor detenido y con reserva D1 fresca. No borrar ninguna base hasta completar observación y prueba de restore.
- Eliminar bindings, código y migraciones D1 únicamente en una etapa separada, posterior a un período de operación verificada y autorización.

## Estimación de recursos y gates

- D1: el límite Free documentado es 5 millones de filas leídas/día, 100.000 escritas/día y 5 GB por cuenta; el consumo real/actual no está medido en esta tarea. [`Precios D1`](https://developers.cloudflare.com/d1/platform/pricing/), [`límites D1`](https://developers.cloudflare.com/d1/platform/limits/).
- Turso Free publicado: 500 millones de filas leídas/mes, 10 millones escritas/mes, 5 GB de almacenamiento y 3 GB de transferencia de sincronización. Se mantienen los guards existentes y sobrecuotas deshabilitadas. [`Precios Turso`](https://turso.tech/pricing). El presupuesto organizacional es compartido por ambas bases; nuevas métricas vigentes deben cubrir backfill + tráfico normal + recuperación.
- No hay cotización válida de volumen privado actual, export SQL, escrituras por sesión, notificaciones ni crecimiento mensual sin un dump medido y Analytics reciente. No se presenta la amplificación histórica de una prueba como proyección de la aplicación completa.
- Condiciones de parada: métrica faltante/stale; conteos de inventario incompletos; unknown tables; FK/hash discrepante; reserva insuficiente; cuota de almacenamiento/sync sin headroom; sesión no restaurable; cualquier costo adicional; rollback sin presupuesto.

## Cambios de esta preparación

- Se añadió `scripts/audit-d1-sql-export.mjs` y su suite: lectura local aislada, sin valores de datos, red ni escrituras remotas.
- La capa privada Turso existente cubre localmente autenticación, sesiones, perfiles, preferencias, guardados, agenda, comunidad y notificaciones; D1 sigue como configuración predeterminada.
- El candidato local separa Noticias editorial de su proyección pública, amplía el outbox y permite que varios gateways/importadores (News, SIME, FDCI, Juntas, CeNET e INFoD) seleccionen coordinación privada y/o catálogo público Turso. La automatización FDCI usa la base privada y consulta el guard organizacional antes de operar; las entradas de FDCI y los catálogos públicos cubiertos ya aceptan el modo sin binding D1.
- La suite local aprobada no cubre todos los procesos listados en este plan. Permanecen lectores públicos, IA, partes de administración, workflows/cron heredados, notificaciones programadas y varios sincronizadores con dependencias directas o indirectas de D1. No se declara independencia integral ni una prueba end-to-end de toda la aplicación con D1 físicamente ausente.
- La compatibilidad funcional de los cambios nuevos se probó con libSQL local sintético. No se ejecutaron consultas D1, exportaciones/importaciones productivas, migraciones remotas, transferencias, cambios de credenciales, despliegues ni sincronizadores.
