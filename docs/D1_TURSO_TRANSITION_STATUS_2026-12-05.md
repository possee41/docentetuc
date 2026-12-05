# Estado consolidado de transición D1 → Turso

Base revisada: `candidate/turso-stage7-consolidated-20261202` en `062d79c3729a4fc820416861c6060dc9e74d7a0d`. Este candidato añade controles locales y pruebas sintéticas; no modifica ningún recurso remoto.

## Manifiesto de los siete Workers

La fuente única está en `scripts/d1-transition-manifest.mjs`. Freeze y corte esperan el mismo conjunto:

1. `docentetuc`
2. `docentetuc-import-1-2`
3. `docentetuc-juntas-1-2`
4. `docentetuc-news-production-1-2`
5. `docentetuc-notices-1-2`
6. `docentetuc-sources-1-2`
7. `docentetuc-fdci-receiver-1-1`

El modo `worker-inventory` ahora lee, con GET, settings/bindings, rutas de zona, Cron, `workers.dev` y versiones activas para los siete. No imprime valores de bindings arbitrarios ni tokens; solo informa nombres/tipos y valores permitidos de cuatro flags operativos. La evidencia que ya existía en `47555851702` confirmó HTTP 200 de settings para los siete y conectividad de ambas bases Turso; no incluía rutas/Cron/deployments de los dos Workers que faltaban. No se repitió esa lectura live: el inventario completo está listo para la próxima ejecución autorizada del modo de solo lectura.

## Protección de escritores y ramas

- `scripts/verify-d1-writer-freeze.mjs` revisa la variable de freeze, los 15 workflows de escritura en la rama predeterminada, corridas activas y las compuertas en versión activa de los siete Workers.
- También consulta las reglas efectivas GitHub de la rama predeterminada y la candidata. Exige protección contra borrado y force-push, pull request obligatorio y al menos una aprobación. Sin permiso/respuesta completa, falla cerrado.
- La última lectura remota disponible mostró el ruleset activo `28748777` aplicado solo a `candidate/turso-stage7-consolidated-20261202`; la rama predeterminada `fix/navigation-community-1.1` no tenía protección. El ruleset de la candidata no tenía bypass y exigía una revisión. Esta tarea no pudo ampliar la configuración remota porque la conexión GitHub disponible permite lectura, no actualizar rulesets.
- La API de reglas efectivas deja verificar en runtime los requisitos de aprobación/PR, borrado y force-push; no publica la lista de actores bypass para un lector. Por eso el estado `sin bypass` requiere conservarse y comprobarse en la interfaz administrativa al ampliar el ruleset.
- Intervención necesaria: editar el ruleset existente para incluir `refs/heads/fix/navigation-community-1.1` manteniendo `active`, cero bypass, PR obligatorio, una aprobación, bloqueo de borrado y force-push. No crear un segundo ruleset ni relajar la candidata. La compuerta runtime ahora detectará si la rama predeterminada sigue sin esas reglas.

El guard de release local ya bloquea el SHA base con `UNAUTHORIZED_MIGRATION_CHANGE`: el candidato tiene las cuatro migraciones D1 `0036_news_sync_status.sql`, `0037_turso_public_catalog_outbox.sql`, `0038_turso_catalog_transfer_state.sql` y `0038_turso_news_outbox_only.sql`, ausentes de `origin/release/production-consolidated-20261202`. No actualicé el manifiesto del release ni alteré migraciones. Las dos migraciones con prefijo `0038` requieren conciliación explícita con el orden/ledger antes de aplicar cualquiera; no se consultó D1 ni se presume que estén aplicadas.

## Presupuesto y operaciones

No existe evidencia fresca en este candidato para aprobar consumo actual de D1 ni reserva restante de Turso. La corrida `47550782374` observó 185.769 lecturas y 11 escrituras D1, pero Analytics tenía 72 minutos de antigüedad. La lectura posterior `47555851702` acreditó conectividad/settings y gates, no una reserva de recursos que habilite migración. La evidencia previa de Turso confirmó Free y sobrecuotas apagadas, pero debe ser emparejada con una medición vigente antes de operar. Por lo tanto, el estado operativo sigue siendo **NO-GO**; no se consultó D1 ni Turso en esta tarea.

El extractor por lotes pagina por clave primaria en páginas de hasta 100 filas y guarda cursor y recibos en dos SQLite locales. Filas, bytes HTTP y `rows_read` se acumulan en todos los IDs del mismo spool. Cada llamada se autoriza antes usando reservas conservadoras; el consumo físico solo puede verificarse después de la respuesta y un único query podría exceder su reserva antes de detenerse. Un timeout/ACK incierto se pone en cuarentena y no se reintenta. La instantánea solo puede abrirse después de verificar integridad SQLite, hashes/paginación, identidad de base/SHA y sumas exactas del ledger contra recibos.

El migrador convierte esa fuente a Turso público y privado por separado y reutiliza el importador con cursores, recibos, conciliación y recuperación. La prueba sintética cubre el camino completo de ambos destinos sin copiar filas privadas al catálogo público. El workflow hospedado sigue usando la exportación oficial completa; no adjunta spools locales en artefactos. El modo local batch-spool necesita un mismo entorno protegido y persistente para extracción e importación. No está probado ni autorizado con secretos productivos locales.

## Estado de funcionalidad y corte

D1 sigue siendo autoridad. Lectores, propietario de catálogos y sincronizaciones de producción no se activaron ni cambiaron. No se exportaron cuentas o catálogos, no hubo escrituras, migraciones, despliegues ni cambios de configuración remota. La recuperación de fuentes/importadores y el corte a Turso continúan cerrados hasta que coincidan: protección de la rama por defecto, inventario live completo, freeze probado, preflight Cloudflare/Turso fresco con reserva, autorización de Apply y autorización separada del cambio de lector/autoridad.

Después del corte, el rollback a D1 no puede declararse seguro para datos privados si no existe journal/reverse-sync integral de mutaciones posteriores. La ruta de rollback se mantiene cerrada por conciliación y presupuesto; no se debe usar la copia inicial como mecanismo de retorno si ya hubo escrituras aceptadas en Turso.
