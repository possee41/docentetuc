# Estado consolidado de transición D1 → Turso

Base de transición actualizada por PR #13: `candidate/turso-stage7-consolidated-20261202`, merge SHA `db27c05686c0bc37a23bd3e4fadfef37b89478b9`. La sección de inventario live refleja el run `47611473797` de ese SHA. El modo de lectura aislado de Custom Domains permanece pendiente de revisión normal para habilitarlo en la referencia protegida.

## Manifiesto de los siete Workers

La fuente única está en `scripts/d1-transition-manifest.mjs`. Freeze y corte esperan el mismo conjunto:

1. `docentetuc`
2. `docentetuc-import-1-2`
3. `docentetuc-juntas-1-2`
4. `docentetuc-news-production-1-2`
5. `docentetuc-notices-1-2`
6. `docentetuc-sources-1-2`
7. `docentetuc-fdci-receiver-1-1`

El modo `worker-inventory` se completó en run `47611473797`, SHA `db27c05686c0bc37a23bd3e4fadfef37b89478b9`; todos los endpoints consultados respondieron HTTP 200 para los siete Workers. El reporte (2026-12-06 05:08 UTC) encontró binding D1 en todos, sin zone routes, Cron `*/5` solo en `docentetuc`, y flags de mantenimiento/outbox ausentes. `docentetuc` conserva `LEGACY_SYNC_PAUSED=true` y `PUSH_DISPATCH_MODE=disabled`; los mismos flags no aparecen en los otros seis. Ese run no consultó Custom Domains, que usan el endpoint oficial separado. No se repetirá el inventario: se preparó `worker-domains`, un modo GET-only que consulta solo los dominios por servicio con las credenciales Apply existentes y sanitiza el resultado.

## Protección de escritores y ramas

- `scripts/verify-d1-writer-freeze.mjs` revisa la variable de freeze, los 15 workflows de escritura en la rama predeterminada, corridas activas y las compuertas en versión activa de los siete Workers.
- También consulta las reglas efectivas GitHub de la rama predeterminada y la candidata. Exige protección contra borrado y force-push, pull request obligatorio y al menos una aprobación. Sin permiso/respuesta completa, falla cerrado.
- La última lectura remota disponible mostró el ruleset activo `28748777` aplicado solo a `candidate/turso-stage7-consolidated-20261202`; la rama predeterminada `fix/navigation-community-1.1` no tenía protección. El ruleset de la candidata no tenía bypass y exigía una revisión. Esta tarea no pudo ampliar la configuración remota porque la conexión GitHub disponible permite lectura, no actualizar rulesets.
- La API de reglas efectivas deja verificar en runtime los requisitos de aprobación/PR, borrado y force-push; no publica la lista de actores bypass para un lector. Por eso el estado `sin bypass` requiere conservarse y comprobarse en la interfaz administrativa al ampliar el ruleset.
- Intervención necesaria: editar el ruleset existente para incluir `refs/heads/fix/navigation-community-1.1` manteniendo `active`, cero bypass, PR obligatorio, una aprobación, bloqueo de borrado y force-push. No crear un segundo ruleset ni relajar la candidata. La compuerta runtime ahora detectará si la rama predeterminada sigue sin esas reglas.

### Conciliación del manifiesto de migraciones

La referencia `origin/release/production-consolidated-20261202` contiene 34 archivos SQL. Sus nombres y blobs se verifican ahora contra `migrationBaseline`; el candidato conserva esos 34 byte por byte y fija cuatro adiciones con SHA-256 individual. Se corrigió la colisión de prefijo: `0038_turso_catalog_transfer_state.sql` permanece y la migración aditiva que estrecha los triggers se llama `0039_turso_news_outbox_only.sql`. El contenido SQL de la migración renombrada no cambió. El inventario del candidato contiene 38 archivos y no tiene prefijos numéricos duplicados. `verify-production-release.mjs` valida el baseline, las adiciones declaradas, la secuencia y el digest completo; no se eliminó ni se relajó la guarda.

Esta conciliación es del historial Git, no de la base viva. No se consultó `d1_migrations` ni `sqlite_master` productivos, por lo que no se afirma qué archivos están aplicados en D1. Antes de cualquier DDL, el operador debe comparar el ledger y los objetos reales con el inventario fijo y detenerse ante cualquier estado ambiguo. Ningún archivo histórico del baseline fue modificado.

## Presupuesto y operaciones

No existe evidencia fresca en este candidato para aprobar consumo actual de D1 ni reserva restante de Turso. La corrida `47550782374` observó 185.769 lecturas y 11 escrituras D1, pero Analytics tenía 72 minutos de antigüedad. La lectura posterior `47555851702` acreditó conectividad/settings y gates, no una reserva de recursos que habilite migración. La evidencia previa de Turso confirmó Free y sobrecuotas apagadas, pero debe ser emparejada con una medición vigente antes de operar. Por lo tanto, el estado operativo sigue siendo **NO-GO**; no se consultó D1 ni Turso en esta tarea.

El workflow hospedado usa ahora `batch-spool` como ruta principal. Pagina por clave primaria en lotes de hasta 100 filas, con límite de 100.000 lecturas físicas por corrida y topes acumulados fijados por `D1_TURSO_MAX_ROWS`/`D1_TURSO_MAX_BYTES`. Cursor, hash y ledger permanecen en SQLite local durante la corrida; el checkpoint para reanudación es cifrado y ligado al SHA y al mismo `operation_id`. Los recibos físicos previos se suman al preflight diario incluso si Analytics todavía no los refleja. Un resultado desconocido distingue la medición observada de la estimación conservadora del límite restante, y bloquea el reintento automático.

El migrador importa solo un snapshot completo y reconciliado en Turso público y privado por separado. Los artifacts contienen únicamente el spool y el ledger cifrados, nunca las filas privadas en claro. Se requiere mantener escritores congelados entre todos los períodos; esta ruta no captura escrituras concurrentes en línea. Por tanto, la preparación no activa mantenimiento y la operación solo debe comenzar cuando exista una ventana aceptable para sostener el freeze hasta la conciliación. No se consultó D1 productiva, exportó ni importó datos reales en esta revisión.

## Estado de funcionalidad y corte

D1 sigue siendo autoridad. Lectores, propietario de catálogos y sincronizaciones de producción no se activaron ni cambiaron. No se exportaron cuentas o catálogos, no hubo escrituras, migraciones, despliegues ni cambios de configuración remota. La recuperación de fuentes/importadores y el corte a Turso continúan cerrados hasta que coincidan: protección de la rama por defecto, inventario live completo, freeze probado, preflight Cloudflare/Turso fresco con reserva, autorización de Apply y autorización separada del cambio de lector/autoridad.

El rollback posterior al corte fue ampliado y probado solo con datos sintéticos. Usa un lease de 60 segundos en el ledger privado, lo renueva cada 20 segundos mientras está activo, serializa intentos concurrentes y permite recuperar un lease vencido tras una interrupción. La pérdida de lease detiene la operación antes del siguiente batch D1. El estado permanece `cutover` hasta terminar la conciliación inversa. Si una respuesta se pierde después de que un batch llegó a D1, la repetición reconoce las filas ya aplicadas y continúa. La prueba incluye altas/cambios de usuario, cuenta y sesión, perfil, guardado/agenda, evento, comunidad, preferencias y suscripción push; valida las relaciones y confirma que el almacén público no tiene esas tablas. Una escritura concurrente divergente en D1 cancela la reversión antes del cambio de lector. Esto no es una prueba remota ni autoriza el corte.

La guarda de release y el rollback sintético están ahora cubiertos. El estado operativo sigue siendo **NO-GO**: el último dato D1 conocido (`47550782374`) era 185.769 lecturas/11 escrituras con Analytics 72 minutos antiguo; no hay reserva vigente acreditada. Tampoco se amplió el ruleset remoto ni se completó un nuevo inventario live de rutas/Cron para los Workers pendientes. El detalle de la secuencia única está en `D1_TURSO_CUTOVER_RUNBOOK_2026-12-05.md`.
