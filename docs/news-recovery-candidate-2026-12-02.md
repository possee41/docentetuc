# Recuperación de Noticias — candidato 2026-12-02

## Base y límites

- SHA base consolidado: `6344ff06d01d6fa101295e30de06f48a7e4bdfa1`.
- La revisión de producción del 02/12 vincula el Worker activo al commit `dc583407604c9a01426c261a498d12029ec246ee`; ese commit es ancestro del SHA base.
- Se trabajó en un worktree aislado. No se cambió producción, D1 productiva, variables de GitHub ni otras sincronizaciones.

## Causas comprobadas

1. El run programado `46544775610` del 01/12 fue `skipped`. El repositorio tiene como rama predeterminada `fix/navigation-community-1.1`; el evento llegó a esa rama. `NEWS_DAILY_ENABLED` y `NEWS_PRODUCTION_APPROVED` estaban en `true`, pero `NEWS_PRODUCTION_ENABLED` estaba en `false`, por lo que la guarda de Noticias omitió el job. El código preserva esa guarda. El nuevo preflight hará visible esta condición; para activar los futuros runs hará falta habilitar esa variable como cambio operativo posterior autorizado.
2. La sección ordenaba y filtraba el carrusel por `news_items.published_at`, que en las importaciones reflejaba la hora de carga de DocenteTuc. La fecha original sí estaba en `news_sources.source_published_at`, pero no se utilizaba como fecha pública ni como orden principal. Por eso entradas importadas el 30/11 parecían nuevas aunque sus fuentes las habían publicado días antes.
3. La recopilación automática solo guardaba titular, enlace y fechas. El modelo de medios exige imagen, crédito, procedencia y evidencia de derechos completos; no había registros públicos que satisficieran esos controles. La interfaz ya elegía SVG institucionales por tema, pero las imágenes acreditadas que fallen no tenían una recuperación robusta en todos los formatos de tarjeta.
4. La cola elegía el orden por hash de URL, no por fecha. Con cinco artículos por ejecución, las 17 pendientes conocidas podían demorarse aunque hubiese novedades más recientes.

## Fuentes revisadas en vivo (02/12)

| Fuente | Resultado | Hallazgo |
| --- | --- | --- |
| Ministerio de Educación de Tucumán | Error TLS | `UNABLE_TO_VERIFY_LEAF_SIGNATURE`; se conserva la validación TLS y no se crea bypass. |
| ATEP Tucumán | Obsoleta | Feed válido; publicación más reciente: 05/11/2023. No aporta candidatas recientes. |
| INFoD / AulaS-TIC | Sin novedades recientes | Feed válido; última publicación: 16/11/2026; 3 artículos dentro de la ventana de 45 días. |
| CTERA | Activa | Feed válido; última publicación: 01/12/2026; 10 artículos disponibles. |
| Comunicación Tucumán, sección Educación | Activa | Listado HTML válido; última fecha visible: 30/11/2026; 15 artículos disponibles. |

Se detectaron 28 artículos dentro de la ventana de descubrimiento de las fuentes que respondieron. Entre los más recientes: CTERA sobre la nueva conducción de CTA-T (01/12, 19:22 UTC), CTERA sobre Micaela (01/12, 17:53 UTC), CTERA sobre prevención del VIH (01/12, 12:47 UTC), y publicaciones de CTERA y Comunicación Tucumán del 30/11.

Se evaluaron también el portal educativo nacional y el listado general de noticias del Gobierno de Tucumán. El primero mostraba como nota más reciente del área el Consejo Federal de Educación del 06/11; el segundo mezcla educación con noticias generales de seguridad, salud y gobierno. No se añadieron en este candidato porque la cobertura educativa provincial actual ya ofrece artículos más recientes y el listado general introduciría demasiado contenido no docente. Referencias consultadas: [Secretaría de Educación nacional](https://www.argentina.gob.ar/node/2074/noticias) y [noticias generales de Tucumán](https://www.tucuman.gob.ar/noticias).

## Imágenes y fechas actuales

Consulta acotada de la API pública vigente: 13 noticias publicadas; 0 imágenes originales con derechos registrados; 13 ilustraciones institucionales; 0 respuestas sin alternativa de imagen. No se hizo importación masiva ni descarga de imágenes.

## Cambios del candidato

- Dos cron diarios: `47 11,23 * * *` UTC, equivalentes a 08:47 y 20:47 en Tucumán. Se conserva el despacho manual controlado y `dry_run=true` por defecto.
- Cinco candidatas máximas por ejecución; hasta 10 por día. Las notas con fecha fuente más reciente se procesan primero. Las 17 candidatas pendientes requieren cuatro lotes exitosos si no aparecen más nuevas.
- El estado operativo diferencia éxito completo, éxito parcial y fallo, incluye hora del último éxito y cantidad pendiente, y aparece en Noticias sin llamar exitosa a una revisión parcial.
- La fecha fuente original manda en fecha visible, orden, elegibilidad del carrusel y vista de “últimas noticias”; la fecha de DocenteTuc se usa como respaldo cuando la fuente no ofrece fecha.
- Las imágenes con atribución y derechos completos conservan prioridad. Si fallan, las tarjetas usan la ilustración local por categoría; no se copian fotos sin derechos comprobables.
- Se mantienen aislados los cinco feeds existentes, los hosts HTTPS autorizados, la compuerta exclusiva de Noticias y todas las guardas de cuota.

## Impacto estimado de recursos

- Hasta 10 comprobaciones de fuente por día (4 RSS con ETag/Last-Modified y 1 listado HTML acotado, dos veces al día). El límite teórico de descarga es aproximadamente 3 MB/día; respuestas 304 reducen el tráfico RSS. La recolección ocurre en GitHub Actions, no en el CPU del Worker.
- Máximo 10 artículos enviados por día, más 2 informes compactos de estado. Incluyendo verificación de identidad y apertura/cierre de compuerta: aproximadamente 18 solicitudes Worker/día del sincronizador.
- Por artículo nuevo, el importador hace aproximadamente 4 lecturas y hasta 3 escrituras de filas; agregando validaciones de esquema y dos informes de estado, el techo calculado es ~54 filas leídas/día y ~32 escritas/día, antes de posibles escrituras de índices. La nueva consulta de estado público lee una sola fila por carga de Noticias.
- Referencia del plan Free documentada por Cloudflare: 5 millones de filas leídas y 100.000 escritas por día; por tanto la parte programada estimada representa menos de 0,002% de lecturas y 0,06% de escrituras. El uso total de las otras sincronizaciones debe revisarse en las métricas de cuenta antes de habilitar la variable de producción. [Límites y precios de D1](https://developers.cloudflare.com/d1/platform/pricing/) · [límites de Workers](https://developers.cloudflare.com/workers/platform/limits/).
- El repositorio es público, por lo que los runners estándar de GitHub Actions son gratuitos. Dos ejecuciones diarias de unos 40 segundos representan alrededor de 80 segundos de runner al día, sin costo de minutos estándar para repositorios públicos. [Facturación de GitHub Actions](https://docs.github.com/en/actions/concepts/billing-and-usage).
- No se alojan ni transforman imágenes remotas. Las alternativas son SVG livianos propios; D1 solo almacena estado editorial y de sincronización.

## Validación

- Pruebas de Noticias: 32/32 pruebas de Admin, descubrimiento y API pública; 30/30 pruebas de scripts de recolección y sincronización.
- Suite general: repetir después del commit para que la guardia de release evalúe el árbol limpio.
- Lint focalizado de los archivos modificados: correcto. `pnpm build`: correcto. `pnpm lint` global conserva 6 errores preexistentes en `app/docente-app.tsx`, `lib/comunicado-documents.test.ts` y `lib/comunicado-documents.ts`.
- Capturas de vista previa local con datos de prueba rotulados: [escritorio claro](evidence/news-desktop-light.jpg), [escritorio oscuro](evidence/news-desktop-dark.jpg), [móvil claro](evidence/news-mobile-light.jpg), [móvil oscuro](evidence/news-mobile-dark.jpg). En 390 px el documento no presenta desborde horizontal (`scrollWidth=390`). Se actualizarán después de quitar el buscador de Noticias.
- Despliegue productivo: no realizado. Antes de activarlo, aplicar la migración 0036 y, con autorización, actualizar el SHA aprobado y habilitar `NEWS_PRODUCTION_ENABLED`.
