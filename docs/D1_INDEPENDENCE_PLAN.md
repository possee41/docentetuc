# Plan de independencia operativa de D1

## Estado comprobado del candidato

Este documento describe el código del candidato local, no una migración aplicada. D1 continúa siendo requisito de runtime para autenticación y persistencia privada, para varios importadores y para operaciones/editorial de Noticias. Turso ya sirve/puede poseer ciertos catálogos públicos por opt-in; todavía no puede reemplazar D1 de forma integral. No se consultó D1 productiva ni se usaron credenciales.

### Dependencias identificadas

| Dominio | Datos / funciones en D1 | Estado de reemplazo |
| --- | --- | --- |
| Identidad | Better Auth `user`, `session`, `account`, `verification`; perfiles, perfiles públicos, instalaciones y credenciales de instalación | Adaptador Better Auth→Drizzle/libSQL y esquema Turso privado preparados; `AUTH_DATABASE_BACKEND=turso` es opt-in. El runtime conserva D1 por defecto y todavía no hay traslado productivo |
| Preferencias personales | `profiles`, `saved_publications`, `notifications`, `training_reminders`, `designation_tracking`, eventos manuales y agenda | Permanecen en D1; se relacionan por IDs estables de publicación y usuario |
| Push y notificaciones | suscripciones, preferencias, entregas, límites, avisos | Permanecen en D1; contiene endpoints/tokens de dispositivo y no debe mezclarse con la base pública |
| Comunidad | reglas, moderadores, publicaciones, comentarios, denuncias, bloqueos, premoderación, restricciones y auditoría | Permanece en D1; requiere migrar privacidad, retención, relaciones y reglas de autorización |
| Noticias | edición, borradores, fuentes, aprobaciones, auditoría, controles, outbox | D1 conserva autoridad editorial; proyección pública ya canarizada en Turso, pero outbox/runtime sigue dependiendo de D1 |
| Catálogos públicos | `publications`, estado/checkpoints de importación y proyecciones | Existe lector/transferencia/propiedad por catálogo en Turso para rutas ya cubiertas; los lectores restantes e importadores aún tienen rutas D1 |
| Automatización/importadores | puertas, leases, checkpoints y colas FDCI/Juntas/SIME, notificaciones y sincronización | Hay escritores Turso directos para algunos catálogos opt-in; los estados privados/operativos y flujos no se han desacoplado completamente |
| Operación y administración | datos administrativos, búsqueda, coincidencias, IA, moderación y notificaciones | Múltiples rutas consultan D1 directa o indirectamente; se requiere adaptar cada consumidor y comprobar fallos parciales |

El manifiesto implementado en `scripts/audit-d1-sql-export.mjs` clasifica las tablas versionadas en identidad, persistencia personal, comunidad, catálogos públicos/mixtos, editorial privada y operación. En particular `news_items` contiene borradores y campos editoriales: ese dump se considera sensible aunque exista una proyección pública. La prueba revisa todas las declaraciones `CREATE TABLE` y `CREATE TRIGGER` de `migrations/` y `drizzle/`; el auditor también bloquea vistas, triggers desconocidos, tablas virtuales y referencias FK rotas. Cualquier tabla o trigger nuevo requiere clasificación antes de considerar un dump listo para revisión. La clasificación no autoriza copiar datos.

## Arquitectura objetivo

1. Mantener la aplicación web/Workers en Cloudflare y eliminar el binding D1 del runtime después de migrar todo consumidor.
2. Crear dos dominios lógicos y credenciales de mínimo privilegio: Turso `public` (lectura pública; writer solo importadores) y Turso `private` (Better Auth, sesiones y datos personales/comunidad). La cuenta Free comparte el presupuesto organizacional, por lo que la separación de bases y tokens protege acceso, no duplica cuotas ni almacenamiento gratuito.
3. Conservar IDs actuales como claves opacas sin recodificarlos. Persistir favoritos, agenda, coincidencias y preferencias como referencias por ID. Al no existir joins entre bases, resolver relaciones públicas mediante consultas por lotes al catálogo o una proyección mínima de lectura que no incluya atributos privados.
4. Usar un adaptador remoto de aplicación con interfaces explícitas para auth, datos privados y catálogo público; no simular `D1Database` indefinidamente. Cada operación debe fallar de manera independiente según su dominio. El catálogo público puede seguir operativo sin la base privada; la ausencia de la base privada no debe borrar/caducar sesiones ni presentarse como usuario anónimo.
5. Los importadores escriben de forma canónica directamente a Turso. Para Noticias, el flujo editorial sigue siendo autoritativo donde se decida conservarlo; el outbox debe pasar a un destino durable que no dependa de D1 antes de apagar D1.

### Implementación privada inicial

- `db/auth-schema.ts`, `lib/turso-auth-database.ts` y `lib/auth-factory.ts` conectan Better Auth al driver web libSQL mediante Drizzle. La selección explícita `AUTH_DATABASE_BACKEND=turso` no cae a D1 si faltan credenciales o esquema: devuelve indisponibilidad 503; el modo D1 sigue intacto por defecto.
- `turso/private-migrations/0001_auth_identity.sql` replica exactamente la estructura de `migrations/0013_auth_identity.sql`. El guard de metadata acepta bindings Turso sin exigir `DB` al ejecutar `scripts/check-auth-version-bindings.mjs --turso`.
- Las pruebas sintéticas comprueban inicio Google OAuth (sin contactar Google), creación de usuario/sesión con Better Auth sobre `file::memory:`, persistencia tras reiniciar el adaptador y validez de la misma cookie después de copiar las filas `user/account/session/verification` a otra base local. No se leen datos reales ni se guarda el token de test fuera de memoria.
- Este paso no migra aún `profiles`, sesiones/usuarios existentes, roles de comunidad ni los endpoints de estado de sesión que siguen consultando D1. No habilitar el flag en producción: falta completar estos dominios y sus bindings/credenciales privados.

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
- Se añadió el primer adaptador local de identidad Better Auth/libSQL con migración compatible y un guard de selección fail-closed. D1 sigue como default.
- No se implementó un reemplazo completo para rutas privadas, comunidad, notificaciones, importadores ni runtimes de Workers. Marcar la independencia total como cumplida sería incorrecto; esos consumidores siguen en el inventario y deben adaptarse por dominios.
- No se ejecutaron consultas D1, exportaciones, importaciones, migraciones remotas, transferencias, cambios de credenciales, despliegues ni sincronizadores.
