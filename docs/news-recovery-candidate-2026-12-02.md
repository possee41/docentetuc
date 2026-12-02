# Recuperación sostenible de Noticias — 02/12/2026

## Estado del candidato

- Rama de entrega prevista: `release/news-recovery-consolidation-20261202`.
- Referencia productiva consolidada comprobada: `origin/release/production-consolidated-20261202` (`6344ff06d01d6fa101295e30de06f48a7e4bdfa1`). Ese SHA es ancestro del candidato inicial `ff7098b7f5ecb867f264cb632cc1de7c40592803`; se preserva esa línea de integración.
- Esta rama no se fusionó ni desplegó. No se aplicó ninguna migración productiva, no se habilitó `NEWS_PRODUCTION_ENABLED` y no se consultó D1 productiva.
- Los cambios de Noticias quedan aislados. No se modificaron SIME, Capacitaciones, Comunicados, Google OAuth ni PublicSnapshot; se mantiene Cloudflare Free y la verificación TLS estándar.

## Hallazgos y decisiones

### Migración 0036

La migración es necesaria. La interfaz y la API leen/escriben `news_sync_status` para mostrar cuándo se revisaron las fuentes, el último resultado y las candidatas pendientes. El mismo registro ahora mantiene una reserva D1 atómica de hasta 10 artículos intentados por día UTC. La reserva ocurre antes de importar y rechaza el intento 11. Es una tabla aditiva propia de Noticias; la migración no fue ejecutada en producción.

La discrepancia de SHA informada antes fue un error de cálculo del manifiesto: el guard de release calcula el digest de los bytes SQL sin normalizarlos. El digest se recalculó con ese algoritmo y se actualizó el manifiesto junto con el cambio de 0036. El valor final es `37739efe1acb5de690a08de597a3df468f122465d8417674ebf9b15fa9c9b788` (35 migraciones).

### Fuentes, fechas e imágenes

| Fuente | Tratamiento del candidato |
| --- | --- |
| Comunicación Tucumán — Educación | Listado oficial de educación. Conserva fecha publicada y URL de artículo; validación de host, ruta y TLS. |
| Comunicación Tucumán — Gobernación | Listado oficial, filtrado por educación, trabajo docente y pagos. Incluye acuerdos y cronogramas que cubren establecimientos educativos. |
| Comunicación Tucumán — Economía y Producción | Listado oficial filtrado por salarios, pagos, paritarias o educación explícita. |
| CTERA | Feed gremial vigente; las publicaciones generales que no mencionan educación/trabajo docente no se auto-publican. |
| INFoD / AulaS-TIC | Feed público de formación docente; las notas deben tener fecha dentro de 45 días. |
| Ministerio de Educación provincial | Retirado del automático: el feed y la sección oficial presentaron errores de certificado TLS (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`). No se deshabilitó la validación TLS. |
| ATEP | Retirado del automático: su feed oficial encontrado sigue respondiendo, pero su última publicación observada fue del 05/11/2023. No se reemplaza por espejos de terceros. |

La página oficial provincial de comunicados/resoluciones sigue siendo relevante, pero no pudo usarse de forma segura durante esta revisión por su error TLS. Se conserva como trabajo pendiente de fuente, sin eludir TLS ni copiar comunicados desde agregadores no oficiales. La cobertura actual de acuerdos y pagos viene de publicaciones oficiales del Gobierno provincial; por ejemplo, el [acuerdo salarial con ATEP](https://www.comunicaciontucuman.gob.ar/noticia/gobernacion/239979/gobierno-provincial-atep-alcanzaron-acuerdo-salarial-para-docentes) y el [cronograma de sueldos con fechas para establecimientos educativos](https://www.comunicaciontucuman.gob.ar/noticia/gobernacion/243917/provincia-anuncio-cronograma-sueldos-octubre).

El extractor guarda metadatos de listados, no descarga cuerpos ni fotos. La fecha visible y la elegibilidad usan primero la fecha original de la fuente. El deduplicado compara título normalizado y fecha, además de la URL. Las tarjetas mantienen ilustraciones SVG locales por categoría; solo una imagen original con enlace, crédito y derechos editoriales registrados puede desplazarla.

La publicación automática es más restrictiva que la recopilación: solo considera las secciones educativas de Comunicación Tucumán, INFoD y CTERA; exige fecha reciente, extracto original de al menos 40 caracteres y términos educativos en notas gremiales. Sin extracto o sin fuente permitida, la nota queda como candidata para revisión. Las nuevas secciones de Gobernación y Economía también quedan en revisión. No se cambia el valor actual de automatización en producción; la migración 0035 define `auto_publish_enabled=0` por defecto.

### Frecuencia y protección de cuotas

Se conservan dos revisiones diarias (`47 11,23 * * *` UTC, 08:47 y 20:47 en Tucumán). La ventana de 45 días observada tenía 17 candidatas pendientes en el ledger productivo público al 02/12: 9 de Comunicación Tucumán, 6 de CTERA y 2 de INFoD. CTERA publicaba con más frecuencia, INFoD con menos; dos revisiones permiten recoger novedades laborales y pagos sin consultar cada hora.

Antes de cualquier solicitud al Worker, el ledger Git de Noticias reserva la ejecución; producción admite como máximo dos reservas por día UTC. Antes de cada envío reserva también el intento, hasta diez por día y cinco por ejecución. Un timeout cuenta como intento para no liberar cuota con un resultado incierto. El receptor del Worker aplica además el límite atómico D1: los reintentos, despachos manuales y solicitudes directas no pueden superar diez artículos reservados por día UTC. Si falta la migración o no se puede reservar, el receptor cierra la operación sin importar.

El presupuesto estático queda acotado a 10 artículos diarios, 2 informes de estado y el control de puerta. La estimación de filas D1 es inferior a 70 leídas y alrededor de 100 escritas al día, incluyendo reserva y margen para índices; son órdenes de magnitud del flujo de Noticias, no una lectura del consumo real de cuenta. D1 Free documenta 5 millones de filas leídas y 100.000 escritas por día, con límites de consultas por invocación; los excesos Free rechazan consultas hasta el reinicio diario UTC. Antes de activar, operaciones debe mirar **Dashboard → D1 → Metrics → Row Metrics** y confirmar margen para todos los flujos que comparten la cuenta. No se hizo una consulta D1 productiva ni se puede inferir el margen total desde este repositorio. [Precios y cuotas de D1](https://developers.cloudflare.com/d1/platform/pricing/) · [límites de D1](https://developers.cloudflare.com/d1/platform/limits/) · [límite de Workers Free](https://developers.cloudflare.com/workers/platform/limits/).

Los dos cron consumen aproximadamente 80 segundos de runner estándar diario para un repositorio público, sin minutos pagos de Actions estándar. [Facturación de GitHub Actions](https://docs.github.com/en/actions/concepts/billing-and-usage).

## Continuidad del estado productivo

La rama pública `daily-state-production-news` contenía 17 pendientes, `lastAttemptAt=2026-11-30T17:10:17.607Z`, `lastSuccessAt=null` y `codeSha=d6f65b8da2ed8612c606ea0821740d599a0ffcb6`. El código ahora permite re-vincular ese estado al SHA aprobado solo si el checksum es válido y la ejecución no está suspendida, en vuelo ni ocupada. Conserva íntegros `confirmed`, cola, validadores y pendiente; el nuevo SHA se persiste mediante el próximo CAS normal. SIME y las otras fuentes mantienen su validación estricta por SHA. Si el ledger de Noticias está suspendido o tiene escritura incierta, no se re-vincula ni reenvía automáticamente.

## Seis errores de lint existentes

El único error de producción es `react-hooks/set-state-in-effect` en `app/docente-app.tsx:749`: el efecto ajusta el cursor y el historial al cambiar rango, consulta o junta. El riesgo es una renderización/paginación extra o un cursor transitorio; no es un riesgo de escritura, autorización ni cuota de Noticias. Se dejó fuera de este alcance.

Los otros cinco son `no-explicit-any` en `lib/comunicado-documents.test.ts` (líneas 38, 91, 93, 94 y 101): afectan solo tipos de fixtures/pruebas. No alteran ejecución de producción. El warning `officialMetadata` sin uso en `lib/comunicado-documents.ts` tampoco es uno de los seis errores y permanece fuera del alcance. No se cambió Comunicados.

## Activación futura

1. Revisar la rama entregada y fusionarla por el proceso habitual a una rama desplegable que siga siendo descendiente de `6344ff06d01d6fa101295e30de06f48a7e4bdfa1`. Verificar que el guard de release acepta el SHA y el digest de migraciones.
2. En Cloudflare, comprobar en Row Metrics el margen real compartido de lectura/escritura D1 para el día, incluidas las otras sincronizaciones. Detenerse si no hay margen holgado sobre el techo de Noticias.
3. En una ventana acordada, aplicar 0036 una sola vez por el proceso de migraciones vigente. Confirmar el esquema mediante el flujo de despliegue normal, sin borrar ni reiniciar el ledger.
4. Desplegar la revisión aprobada de la aplicación y el Worker News con sus identidades D1 verificadas. Mantener cerrada la puerta de importación hasta verificar el código y el control de cuota.
5. Configurar el SHA aprobado exacto de Noticias y habilitar solo las aprobaciones/guardas específicas de Noticias (`NEWS_PRODUCTION_APPROVED_SHA`, `NEWS_PRODUCTION_APPROVED`, `NEWS_DAILY_ENABLED`). Mantener el despacho manual en `dry_run=true` para comprobaciones sin importación.
6. Como última acción operativa, habilitar `NEWS_PRODUCTION_ENABLED`. No cambiar variables generales de sincronización. Observar el primer estado de fuente, contador diario y pendientes antes de dejar actuar los dos cron.

## Rollback

1. Poner `NEWS_PRODUCTION_ENABLED=false` para detener primero futuras ejecuciones e importaciones.
2. Mantener intactos el ledger `daily-state-production-news` y la fila de estado/cuota. No limpiar cola, contadores ni marcadores de vuelo para “destrabar” una escritura incierta.
3. Revertir aplicación y Worker News a una revisión conocida y compatible con la línea de producción. 0036 es aditiva: se deja instalada; el rollback de código no elimina la tabla ni sus columnas.
4. Si el ledger está limpio, la siguiente revisión puede re-vincular su SHA manteniendo la cola. Si está suspendido/en vuelo, revisar el ACK y el estado del artículo antes de una recuperación manual; no reenviar hasta resolver la ambigüedad.
5. Dejar la automatización cerrada hasta que se haya comprobado el Worker, la cuota disponible y el estado de la cola.

## Validación local

Las pruebas de aplicación dieron **617/617**. Las pruebas focalizadas dieron **45/45**, cubriendo feeds activos, TLS fallido, deduplicación entre secciones, extracción HTML oficial, límites diarios atómicos del Worker/D1, continuidad del ledger, publicación automática y compuertas. `pnpm build` y lint focalizado pasaron. El guard de release devolvió `ok=true` para `f8bc6449061b41f0226fadba269da055446901de`; el Worker News compiló con `wrangler deploy --dry-run` y no se publicó.

`pnpm lint` global sigue reportando exactamente 6 errores y 6 warnings; los seis errores son los tres casos descritos arriba. Wrangler 4.92.0 mostró además una advertencia ya existente porque no reconoce `observability.redact_query_string` en `wrangler.news-production.json`; el bundle del Worker terminó correctamente. Un barrido opcional de `scripts/*.test.mjs` informó fallos en pruebas de Juntas/FDCI/otras áreas y en comparaciones con referencias antiguas; no se usó como gate de Noticias ni se modificaron esos módulos. El guard de release, la suite de aplicación y los tests focalizados de Noticias pasaron con el checkout limpio.

No se usó Canary productiva, no se hicieron consultas D1 productivas y no se inició ningún despliegue.
