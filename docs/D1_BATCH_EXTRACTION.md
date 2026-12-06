# Extracción local de D1 por lotes

`pnpm d1:extract-batch -- --execute` extrae tablas mediante el Query API oficial de D1, una página por solicitud, y genera un spool SQLite local que las funciones existentes de conversión pueden abrir como origen. No es un SQL dump oficial, no importa a Turso ni cambia el lector. El modo `D1_TURSO_SOURCE_MODE=batch-spool` del migrador consume únicamente un spool completo, conciliado y ligado al mismo `D1_DATABASE_ID` y `CANDIDATE_SHA`; luego el importador separa las tablas públicas y privadas hacia sus bases Turso distintas.

## Protecciones

- Sin `--execute`, `D1_TURSO_EXECUTE=true`, `D1_BATCH_EXTRACTION_APPROVED=true` y `D1_TURSO_MIGRATION_FREEZE=true`, el ejecutor termina antes de conectarse.
- Requiere un recibo reciente de congelamiento de escritores y una atestación Cloudflare vigente con `decision=allow`, asociadas al mismo `OPERATION_ID` y SHA.
- Usa exclusivamente `D1_READ_TOKEN`. Cada consulta es `SELECT`, `PRAGMA table_info` o `EXPLAIN QUERY PLAN`; el cliente rechaza escrituras y exige `rows_written=0`.
- Pagina por clave primaria, con máximo de 100 filas por página. Verifica que los planes de continuación usen búsqueda por índice y rechaza escaneos de continuación o ordenamientos temporales.
- Antes de cada llamada reserva lecturas físicas y bytes de respuesta. Después registra `meta.rows_read`, `meta.rows_written`, bytes HTTP, latencia, cursor y hash del lote. Los contadores de D1 incluyen lecturas de índices y son los contadores físicos devueltos por D1.
- Si faltan métricas o se pierde la respuesta, el estado conserva la solicitud como `in-flight`; la reanudación se bloquea para no repetir una consulta de consumo incierto.
- El SQLite de datos y el ledger sidecar se escriben en una transacción local con journal y sincronización completa. El progreso incluye tabla, cursor, filas, uso acumulado y recibos. La extracción terminada se reconcilia contra los hashes locales y `PRAGMA integrity_check`.
- Los límites de filas, bytes de respuesta y lecturas físicas son acumulativos para todos los `OPERATION_ID` almacenados en ese spool y no se reinician cambiando el identificador. Antes de abrir la instantánea para migrar, los acumulados deben coincidir exactamente con la suma de sus recibos.
- Una interrupción con respuesta perdida queda `in-flight`; no se reintenta automáticamente. La resolución requiere aprobación explícita, descarta esa operación y carga el presupuesto restante completo como consumo desconocido. No se usa esa ruta para continuar la instantánea.

## Preparación de una ejecución autorizada

Configurar explícitamente en la sesión local:

- `D1_ACCOUNT_ID`, `D1_DATABASE_ID`, `D1_READ_TOKEN`.
- `OPERATION_ID`, `CANDIDATE_SHA`, `D1_WRITER_FREEZE_REPORT_FILE` y `D1_BATCH_CLOUDFLARE_ATTESTATION_FILE`.
- `D1_BATCH_OUTPUT_FILE`, fuera del repositorio y dentro de una carpeta local privada.
- `D1_BATCH_MAX_ROWS`, `D1_BATCH_MAX_BYTES`, `D1_BATCH_MAX_ROWS_READ`.
- `D1_BATCH_RUN_MAX_ROWS`, `D1_BATCH_RUN_MAX_BYTES`, `D1_BATCH_RUN_MAX_ROWS_READ`, `D1_BATCH_RUN_MAX_REQUESTS`.
- `D1_BATCH_PAGE_ROWS` (1–100), `D1_BATCH_READ_RESERVE_PER_QUERY` y `D1_BATCH_RESPONSE_RESERVE_BYTES`.

Los límites acumulados se fijan al crear el `OPERATION_ID` y no se pueden elevar al reanudarlo. Los límites por ejecución pueden ser menores. Si se llega al límite de una ejecución, el recibo queda pausado y se reanuda con el mismo ID y archivos después de obtener evidencia vigente. Si se agota el límite acumulado, se requiere una nueva autorización y operación.

El archivo de datos contiene todas las filas extraídas, incluidas las privadas antes de su separación por el conversor. No debe subirse a GitHub, adjuntarse como artefacto, copiarse a logs ni compartirse. El código bloquea rutas dentro del repositorio y aplica permisos POSIX restrictivos; en Windows, guardar únicamente en una carpeta del perfil protegida por ACL de usuario. Los patrones de `.gitignore` son una defensa adicional, no un mecanismo de cifrado.

El límite de lecturas por consulta es una reserva conservadora, no un límite que D1 aplique antes de ejecutar SQL. D1 informa el consumo físico después de cada consulta; si excede la reserva, el ejecutor conserva el recibo y se detiene. No se inicia una extracción productiva mientras las métricas y el margen para tráfico web no permitan cubrir esas reservas.

El workflow hospedado de migración todavía usa `official-export`; no persiste ni adjunta el spool privado local a GitHub. Para el modo por lotes, extracción y migrador deben ejecutarse en un mismo entorno local protegido con el spool persistente y los informes pareados accesibles allí. No subir el spool como artifact. El ensayo sintético ejercita la conexión completa spool → importador público/privado; ninguna extracción productiva se hizo.
