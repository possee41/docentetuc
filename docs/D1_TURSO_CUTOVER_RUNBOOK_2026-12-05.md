# D1 → Turso: ejecutor integral y corte

## Estado

- Rama de revisión: `codex/d1-cutover-prep-20261205`.
- El workflow ya registrado `.github/workflows/turso-public-catalog-migrate.yml` conserva el modo de transferencia por catálogo y agrega `migrate` / `rollback-after-cutover`. El modo integral preflighta ambos proveedores y espera una única aprobación del environment Apply antes de exportar, auditar, importar y conciliar en el mismo job efímero.
- `scripts/run-d1-turso-migration.mjs` ejecuta la operación. El dump solo reside en `$RUNNER_TEMP` con permisos de usuario; no se imprime, artifacta, cachea ni persiste entre jobs. Al interrumpir, se elimina con el runner. El retry vuelve a exportar y exige el mismo fingerprint lógico.
- `turso/private-migrations/0005_d1_migration_control.sql` agrega el ledger privado, un manifiesto hash por fila y una pausa temporal del outbox de Noticias mientras el estado sea `importing`. Tras conciliar, los triggers vuelven a emitir eventos normalmente. La migración no se agrega al esquema público.
- Noticias/fuentes ya presentes en Turso se reutilizan solo si cada proyección coincide exactamente. Conflicto, sobrante o diferencia detiene la operación; no se sobrescribe ni se borra.
- No se ejecutó ningún export, SQL remoto, importación, despliegue, ni cambio de lector.

## Ejecución futura

1. Publicar este candidato mediante PR a `candidate/turso-stage7-consolidated-20261202`; el workflow conserva esa ref porque los environments protegidos solo autorizan esa referencia. No ampliar las reglas de los environments.
2. Preparar el destino privado Turso dentro de la organización Free. El destino público sigue siendo `docentetuc-public-prod`. Ambos URLs deben ser distintos. La corrida crea el esquema privado completo si la base está vacía; si detecta un esquema parcial, falla sin exportar. Sobre una base privada ya completa aplica únicamente la migración aditiva 0005.
3. Configurar en el environment Apply las credenciales que el job necesita. Reutilizar valores existentes cuando se conozcan y sus scopes alcancen; GitHub no permite leer valores guardados para copiarlos entre environments. Definir `D1_TURSO_MAX_ROWS` y `D1_TURSO_MAX_BYTES` como variables de repositorio (no solo de Apply), porque también las lee el job Turso de preflight; son topes acumulados obligatorios y deben fijarse sin consultar D1.
4. Desde la rama autorizada `candidate/turso-stage7-consolidated-20261202`, despachar `Turso catalog and full migration`, seleccionar modo `migrate` y definir un `operation_id` único. Los preflights Cloudflare/Turso se ejecutan en modo lectura y deben formar un par fresco del mismo SHA/run. La aprobación del environment `turso-news-canary-apply` es la única autorización humana del lote.
5. Antes de aprobar, poner la aplicación en mantenimiento de escritura y pausar Cron/importadores que escriban D1; mantener el freeze hasta terminar conciliación. El export oficial bloquea temporalmente todas las solicitudes a D1. No hacer export concurrente. Cloudflare advierte indisponibilidad durante el export y requiere polling hasta completar.
6. Si la corrida se interrumpe, mantener el freeze y volver a despacharla con el mismo `operation_id`. El runner reexporta, calcula fingerprint lógico y solo reanuda si la fuente no cambió. El ledger y los write-ahead receipts están en el almacén privado, no en artifacts. Cambiar el dump/fuente, exceder topes, perder presupuesto o detectar conflictos detiene el lote. El mismo workflow ya existe en la rama predeterminada, y se despacha sobre la referencia candidata revisada.
7. Aprobada la conciliación exacta, solicitar por separado autorización de corte. Mantener D1 intacta hasta validar en producción rutas, sesiones, relaciones y cuotas. El cambio de lectores/despliegue no lo ejecuta este workflow.

## Control de recursos y límites

El lote verifica frescura y decisión de ambos preflights antes de exportar. Se reserva contra el máximo completo de la operación: D1 `maxRows`; Turso, `4 × maxRows + 1.000` filas leídas, `2 × maxRows + 1.000` escritas, y `4 × maxBytes + 1 MB` para almacenamiento y sincronización. Además, el importador aplica como máximo 100 filas / 10 MiB por página y los topes acumulados configurados. Los multiplicadores son reservas conservadoras basadas en las operaciones del importador, no contadores facturables por query; si las métricas no muestran margen para la reserva completa, el preflight deniega.

El export de D1 no expone al ejecutor un contador físico de filas leído. `maxRows` y el presupuesto/analytics vigentes limitan la operación conservadoramente, pero no convierten el costo de export en una medición exacta. Cloudflare no garantiza en la documentación revisada que el export sea gratuito en cuotas; si no se acepta esa incertidumbre como compatible con USD 0, no autorizar el lote y pedir confirmación a Cloudflare antes.

## Rollback

- **Antes del corte de lectores:** despachar el mismo workflow con modo `rollback-before-cutover`, el mismo `operation_id`, preflights nuevos y la aprobación Apply. Solo elimina filas insertadas por esta operación si el fingerprint de D1 y cada hash de destino siguen iguales; filas modificadas o una fuente distinta cancelan la reversión. Si se interrumpe, repetir con el mismo identificador.
- **Después del corte:** despachar el mismo workflow en modo `rollback-after-cutover` con el mismo `operation_id`, un nuevo par de presupuestos y una aprobación Apply independiente. Se genera una instantánea D1 temporal; para cada fila afectada se verifica el hash base guardado antes del lote. Así, un rollback interrumpido puede repetirse: reconoce filas ya aplicadas y continúa con las restantes. Una escritura D1 concurrente sobre una fila que también cambió en Turso provoca conflicto y cancela antes de sobrescribirla. El ejecutor fusiona a D1 altas/modificaciones/retiros de Turso y controla cada request/batch con sus métricas reales. No cambia el lector. Tras éxito, una autorización de corte separada permite volver a seleccionar D1. El cambio del lector jamás se hace antes de conciliar.
- La reversión es reanudable por idempotencia: si se interrumpe, volver a ejecutar modo rollback con el mismo `operation_id`; valores ya aplicados se reconocen y las escrituras de Turso se conservan.

## Configuración estrictamente necesaria

- `D1_EXPORT_TOKEN`: token API Cloudflare activo con **D1 Write** para la cuenta/base objetivo; se usa para el export y, si hace falta, la reconciliación inversa. El chequeo automático no destructivo confirma que el token esté activo, pero no puede demostrar el scope D1 Write. Cloudflare documenta que export requiere D1 Write porque bloquea la base; el token conocido `D1_READ_TOKEN` no alcanza. Inspeccionar el scope en el dashboard y reutilizar cualquier token existente que ya tenga el permiso restringido. Solo si no existe uno adecuado hace falta emitir un token mínimo D1 Write limitado a los recursos necesarios. No se debe hacer una exportación de prueba.
- `TURSO_PRIVATE_DATABASE_URL` y `TURSO_PRIVATE_AUTH_TOKEN`: destino privado separado y credencial read/write, salvo que ya existan fuera del checkout. El token público `TURSO_SYNC_AUTH_TOKEN` no se reutiliza para el almacén privado.
- Ya documentados: `TURSO_DATABASE_URL` y `TURSO_SYNC_AUTH_TOKEN` para el catálogo público; `TURSO_PLATFORM_READ_TOKEN` está en `TURSO_INIT_AUTH_TOKEN` y lo usa el preflight Turso; `CLOUDFLARE_API_TOKEN` del environment read-only alimenta Analytics.
- Variables de límite de repositorio: `D1_TURSO_MAX_ROWS`, `D1_TURSO_MAX_BYTES`; se comparten con el preflight, sumadas a recibos de operaciones previas para cubrir retrasos de Analytics. Sin límites válidos, schema completo, bases separadas, métricas frescas o margen, no hay export.

## Decisión actual

El software quedó preparado y ensayado en SQLite/libSQL sintético. **Producción sigue NO-GO** hasta publicar/revisar el PR en la ref autorizada, configurar/verificar el destino privado, confirmar el permiso D1 Write existente o resolver su ausencia, fijar límites compatibles con el presupuesto Free y aprobar el freeze de escrituras. No se consultó ni exportó D1 productiva y no se generaron credenciales.

Fuentes oficiales: [exportación/importación y disponibilidad D1](https://developers.cloudflare.com/d1/best-practices/import-export-data/), [API de exportación](https://developers.cloudflare.com/api/typescript/resources/d1/subresources/database/methods/export/) y [permiso D1 Write requerido para export](https://developers.cloudflare.com/d1/observability/debug-d1/#error-10000-and-token-permissions).
