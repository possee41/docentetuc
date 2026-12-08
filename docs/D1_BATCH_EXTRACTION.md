# Extracción D1 reanudable por lotes

El workflow `.github/workflows/turso-public-catalog-migrate.yml` usa `source_mode=batch-spool` por defecto para `mode=migrate`. Cada ejecución extrae páginas por el Query API oficial de D1 y conserva cursores, hashes y contadores físicos en dos archivos SQLite locales. Solo un spool completo y reconciliado puede pasar al importador Turso, que separa los datos públicos y privados en sus destinos.

La herramienta local `pnpm d1:extract-batch -- --execute` ejercita el mismo mecanismo. No se ha usado para consultar ni exportar D1 productiva en esta revisión.

## Límites y protección

- El workflow exige `execute=true`, la aprobación existente de Apply, el mismo `OPERATION_ID`/SHA, un par de preflights vigentes de Cloudflare y Turso, y verificación live del congelamiento antes de extraer.
- El lote usa páginas de hasta 100 filas y limita una corrida a 100.000 lecturas físicas D1. `D1_TURSO_MAX_ROWS` y `D1_TURSO_MAX_BYTES` fijan los topes acumulados de filas y bytes de respuesta. Los parámetros de una operación no se pueden elevar al reanudarla.
- El extractor usa únicamente `D1_READ_TOKEN`; permite `SELECT`, `PRAGMA table_info` y `EXPLAIN QUERY PLAN`, rechaza escrituras y exige los contadores físicos `rows_read`/`rows_written` de cada respuesta. Valida planes indexados y se detiene ante escaneos de continuación, cambios de esquema o sobreconsumo observado.
- La reserva por consulta se verifica antes de enviar el SQL; el contador físico llega después. Por eso no es un límite que D1 imponga dentro de una consulta. Si una respuesta confirma un exceso, se registra y se pausa antes de la siguiente. Si se pierde una respuesta, se registra lo observado, se estima de forma conservadora el resto del límite de esa corrida, y el checkpoint queda bloqueado contra reintento automático.
- Los recibos distinguen lecturas observadas de la estimación conservadora de una respuesta desconocida. La guarda suma ambos valores al consumo del día, aunque Analytics todavía no los muestre. Un historial incompleto o sin recibo sigue fallando cerrado.
- El spool de datos puede contener filas privadas. Permanece en `$RUNNER_TEMP` con permisos restrictivos. Entre corridas, solo se publica un checkpoint cifrado con AES-GCM; la llave deriva de `TURSO_PRIVATE_AUTH_TOKEN` existente y queda ligada al SHA y al `OPERATION_ID`. El artifact incluye dos archivos cifrados y un manifiesto sin filas. No se suben SQLite en claro, dumps, contenido personal ni secretos.
- Los checkpoints solo se reanudan con el mismo SHA/`OPERATION_ID`, credencial privada estable y artifact no expirado. Un cambio de candidato o de credencial requiere detenerse y revisar el estado; no se debe crear otro ID para eludir límites. Si se agota el tope acumulado, no se eleva automáticamente.
- `source_mode=official-export` permanece disponible como opción explícita, no como ruta predeterminada. No se inicia sin presupuesto y autorización que cubran su impacto.

## Continuación entre períodos de cuota

La pausa por cuota conserva el spool cifrado y el cursor exacto, y el siguiente run suma sus recibos y vuelve a comprobar el presupuesto vigente. Para que varias corridas formen una sola instantánea consistente, los escritores deben permanecer congelados entre todas ellas; el workflow verifica ese estado antes de cada solicitud y antes de conciliar. Mantener el mismo identificador conserva el cursor y el límite acumulado. Si se libera el freeze o cambia la fuente, se abandona ese checkpoint y se reinicia únicamente con una nueva operación autorizada y un presupuesto que cubra también las lecturas repetidas.

Durante el freeze no se aceptan nuevas escrituras D1. Los cambios previos al freeze sí quedan en la instantánea. Esta ruta no implementa CDC para capturar escrituras en línea; por eso no se debe activar mantenimiento durante la preparación ni empezar una extracción que probablemente requiera una ventana de indisponibilidad no aceptada. Primero se confirma un margen real para los lotes y el destino; luego se programa una ventana que pueda mantenerse hasta completar importación y conciliación. Si el presupuesto obliga a extender el freeze a otro período, la aplicación y las funciones de escritura pueden permanecer degradadas durante ese lapso. Si eso no es aceptable, se detiene y se diseña una sincronización de cambios antes de iniciar.

## Integridad y separación

La extracción verifica tablas permitidas, esquema, claves primarias, paginación, hashes por tabla y `PRAGMA integrity_check`. Una interrupción con respuesta confirmada reanuda desde el último cursor persistido sin volver a leer páginas completas. Antes de importar, las lecturas físicas, filas, bytes y solicitudes del ledger deben concordar con los recibos.

El importador se ejecuta solo cuando el snapshot está `complete`, asociado al mismo `D1_DATABASE_ID` y SHA. Publicaciones públicas van a Turso público; cuentas, sesiones y demás tablas privadas van a Turso privado. Noticias/fuentes ya existentes se concilian y los conflictos detienen la operación. La extracción sola nunca cambia lectores, autoridad ni sincronizadores.

Al completar la extracción se conserva el checkpoint cifrado, pero no se inicia la importación en esa misma corrida: se requiere otra corrida con el mismo SHA y operación, una preflight posterior al snapshot, aprobación Apply y freeze continuo. Las atestaciones vencen a los diez minutos y se verifican también durante la importación. No usar «Re-run jobs»: iniciar una corrida nueva; si el historial del workflow de migración contiene reintentos en el período considerado, el ledger falla cerrado por posible consumo histórico no contabilizado.

## Evidencia de esta preparación

Las pruebas sintéticas cubren interrupción/reanudación, paginación compuesta, métricas físicas, respuestas desconocidas, cifrado/autenticación del checkpoint, reconciliación, separación pública/privada, control acumulado y el workflow. No se ejecutó Analytics, SQL D1 productivo, exportación, importación real, migración remota, mantenimiento, despliegue ni cron.
