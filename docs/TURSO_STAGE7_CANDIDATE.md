# Etapa 7 — candidato consolidado de propiedad pública Turso

## Estado del candidato

La rama `candidate/turso-stage7-consolidated-20261202` parte de la referencia consolidada productiva `c8116b2` y de Etapa 6 `495bbbbd43e69597b3523d6ee3f7426640c5a866`. Integra los avances de SIME, Capacitaciones, Noticias, Comunicados y Turso mediante cherry-picks revisados; no cambia ramas ajenas. El candidato es código local/sintético: no ejecutó lecturas D1 productivas, importaciones reales, DDL remoto, cron ni despliegues.

El estado de **este candidato** no es una aprobación de migración. La primera operación de datos reales continúa cerrada hasta tener presupuesto Cloudflare fresco, autorización de datos y acceso de los jobs a sus environments protegidos.

## Implementación

- `workers/turso-public-owner.mjs` selecciona Turso por fuente con opt-in explícito; D1 sigue siendo el default. El escritor usa credencial SQL separada, guard org-wide del plan, lista allowlist de tablas públicas, filtro de datos privados y el lease común `turso_catalog_sync_lock`. El outbox y los importadores se serializan con ese mismo lease. Un fallo de guard, configuración o conexión corta la operación.
- Los receptores de SIME, FDCI, CeNET, INFoD, Padrones/Comunicados escriben directamente al esquema público Turso cuando esa fuente está habilitada como propietaria. La selección no viene de parámetros HTTP. Se preservan IDs, upsert y hashes; las revisiones públicas de Juntas se guardan en el mismo lote. El valor por defecto sigue usando D1.
- La publicación editorial de Noticias conserva en D1 sus borradores, identidades, aprobación y auditoría. Solo la proyección ya publicada se replica a las tablas públicas de Turso por el outbox transaccional; el outbox persiste en D1 y reintenta de forma idempotente. Esto no copia campos privados a Turso.
- `transferPublicCatalog` y `runPublicCatalogTransfer` implementan copia reanudable por cursor con páginas de hasta 100 filas, máximo 50.000 filas y 100 MB por operación. El ejecutor procesa como máximo 10 páginas por corrida por defecto y puede reanudarse con el mismo `operationId`. Cada página revisa ambos presupuestos, conserva ID, rechaza duplicados/payload privado y escribe el cursor, conteo, bytes y hash en una transacción con la página. Un lease Turso real serializa transferencia, importadores y outbox; no depende de una aserción booleana del operador.
- La transferencia inversa de publicaciones requiere adquirir ese mismo lease. Copia el contenido Turso a D1 y reconcilia ausentes como retirados sin borrar relaciones privadas. El rollback no está autorizado si no puede detenerse la entrada de importaciones; el paso operativo congela el escritor y drena la corrida antes de empezar.
- La migración D1 `0038_turso_catalog_transfer_state.sql` y Turso `0004_catalog_transfer_state.sql` agregan estado de transferencia; `0004` añade índice único para revisiones Juntas públicas. La inicialización/upgrade local incorpora la nueva migración. El outbox de Noticias sigue siendo `0037`, posterior a migración `0036` de News.
- `turso-owner-migration-preflight.yml` pide un preflight manual y solo de lectura. Cloudflare y Turso emiten atestaciones con la misma operación, SHA, repositorio, ref, run y antigüedad; el verificador exige headroom, Free confirmado y sobrecuotas desactivadas. La concurrencia sigue bajo `cloudflare-account-resource-writes`. Los jobs conservan `juntas-production` y `TURSO_INIT_AUTH_TOKEN`; no se amplió el acceso de los environments. Un job bloqueado por política o sin reporte genera un par inválido y nunca aprueba.

## Datos y propiedad

Los catálogos de publicaciones admiten transferencia por fuente: SIME, Capacitación Docente, CeNET / INET, INFoD / AulaS-TIC, Padrones y Comunicados, y Llamados abiertos. También se cubren noticias publicadas/fuentes, revisiones de Juntas, checkpoints públicos, estado resumido de fuentes y checkpoint resumido de FDCI. Favoritos, agenda, perfiles, sesiones, usuarios, auditoría editorial y demás relaciones privadas permanecen en D1.

El cambio de propietario por catálogo es una acción operativa separada de este candidato: primero se hace backfill, se reconcilian los eventos concurrentes, se comprueban IDs, conteos, hash y frescura, y recién luego se habilita el lector y el propietario Turso de una fuente. No se ha agregado un fallback silencioso entre propietarios: ante indisponibilidad, la ruta elegida falla y conserva la separación de cuota.

Para Noticias, D1 sigue siendo autoridad de edición/flujo de aprobación, mientras Turso es el catálogo público de lectura. Por eso se mantiene un canal outbox en vez de hacer que el importador RSS cree directamente noticias publicadas o saltee la aprobación editorial. La frecuencia de ese canal debe asociarse al final de cada publicación/importación y medirse antes de prometer inscripción inmediata; no se activa cron en esta etapa.

## Evidencia: histórica y vigente

**Histórica, no reutilizable como autorización nueva:** `docs/evidence/2026-12-02-turso-stage4-readcombo-validation.json` registra el token de lectura `org:read` + `read`; el guard Turso aprobó en run 46880704947 y el job Turso de 46882073295 pasó después de revocar credenciales anteriores. El 403 está corregido y no se volvió a investigar.

**Cloudflare histórico/bloqueado:** el run 46882073295 no ejecutó el job de Cloudflare por la protección del environment `juntas-production`. El reporte de solo lectura 46881556101 tenía métricas antiguas (17.961.077 ms frente a 1.800.000 ms máximo) y no consultó D1 SQL. Esas métricas no confirman presupuesto disponible hoy.

**Etapa 7 local:** las pruebas sintéticas indicadas abajo ejecutan importadores y migraciones en SQLite local. No producen mediciones de consumo Turso/Cloudflare ni prueban el estado actual de los secrets/environments. Una futura ejecución del workflow genera una evidencia nueva; solo vale si ambos jobs corren, la pareja valida y coincide exactamente operación/SHA/run/ref y antigüedad menor a 10 minutos. La política actual puede bloquear la rama candidata: no se la cambia para obtener un verde.

## Validaciones ejecutadas

- Importadores SIME, FDCI y Juntas contra esquema Turso local; escritura canónica, IDs estables y revisiones Juntas: `workers/turso-importers-owner.test.mjs`.
- Propiedad por defecto D1, presupuesto Turso cerrado, lease compartido, privacidad y allowlist: `workers/turso-public-owner.test.mjs`.
- Carga sintética con cursor durable, reanudación tras yield/interrupción, noticias, fuentes, revisiones, checkpoints, estado, límite de consumo, rollback inverso y conservación de favoritos privados: `workers/turso-catalog-transfer.test.mjs`.
- Atestaciones emparejadas, desajuste de operación, SHA/run, evidencia vieja, guard denegado y plan/sobrecuota inválidos: `scripts/verify-provider-preflight-pair.test.mjs`.
- DDL Turso 0001–0004 y lector público sintético se ejecutan localmente en `workers/turso-public-target-schema.test.mjs` y `lib/turso-public-catalog.test.ts`.
- SIME/capacitaciones/News/Comunicados fueron integrados con sus pruebas existentes; la validación total y build se reportan junto al SHA final al terminar.

**Resultado de esta validación local:** 654 pruebas funcionales de `lib/*.test.ts` aprobaron al excluir únicamente la guarda `production-release-guard.test.ts`; las 66 pruebas focalizadas de importadores, transferencia, cuotas y attestations también aprobaron. `pnpm exec tsc --noEmit`, `pnpm lint` (0 errores; 8 advertencias preexistentes) y `pnpm build` terminaron con código 0. `pnpm test` completo conserva el bloqueo esperado de la guarda: un candidato no autorizado con migraciones nuevas no puede ser declarado listo para release. No se alteró esa guarda.

## Procedimiento de primera migración

1. Confirmar una operación, un catálogo y límites máximos de filas/bytes. Esperar métricas Cloudflare frescas y acceso autorizado a `juntas-production`; no ejecutar si está bloqueado o vencido. Turso debe mostrar organización `possee41`, plan `free`, sobrecuotas `false` y métricas debajo del umbral.
2. Verificar SHA candidato inmutable y pedir autorización explícita para leer el catálogo productivo D1 y escribir exclusivamente el esquema público de la base Turso de destino aprobada. No exportar ni copiar campos privados.
3. Aplicar de forma revisada las migraciones aditivas D1 0038/Turso 0004 si todavía no existen; validar esquema, respaldo y consumo antes de correr el backfill. La función de migración exige guardas y límites por ambos proveedores.
4. Congelar solo el importador de ese catálogo durante la pasada inicial, ejecutar `runPublicCatalogTransfer` con `operationId` estable y reanudar el mismo ID si la corrida agota el límite por ejecución. El ejecutor guarda cursores y hash, y el lease impide competir con writer/outbox.
5. Comparar conteos, IDs, hashes, tombstones, relaciones privadas, estados de fuentes y frescura. Drenar cambios pendientes por outbox hasta que diferencias y cola lleguen a cero; medir retraso p95/p99, lecturas/escrituras, CPU/transferencia reportadas y disponibilidad.
6. Autorizar cambio de lector y fuente propietaria solo para ese catálogo. Observar y medir; no activar sincronizador periódico todavía. Inscripciones de SIME/Capacitaciones requieren que la publicación Turso ocurra al finalizar cada importación y cumplir el SLA acordado.
7. Rollback: congelar importador propietario Turso, esperar cierre de leases, tomar atestaciones recientes, ejecutar `turso-to-d1` con mismo presupuesto y límites; cotejar IDs/hash y marcar retirados los registros ausentes. Comprobar que favoritos/agenda siguen vinculados y recién entonces volver a propietario D1. No borrar Turso ni el outbox hasta completar revisión.

## Bloqueos operativos

- Falta confirmación vigente del margen Cloudflare; no se consulta D1 productiva sin eso.
- La política de `juntas-production` debe permitir el preflight desde una referencia aprobada por el propietario del environment. El candidato no ensancha allowlists ni usa bypass.
- Requiere autorización de acceso de lectura a D1 productiva, aplicación de DDL remota, backfill de datos reales y escritura Turso. Ninguna está incluida en Etapa 7.
- La frecuencia final del outbox Noticias y el SLA inmediato de vacantes/capacitaciones deben medirse bajo una operación autorizada antes del cambio de propietario.
- Plan Free y guard Turso se documentan con los runs históricos hasta obtener el siguiente reporte; USD 0 es condición de parada, no garantía de consumo futuro.
