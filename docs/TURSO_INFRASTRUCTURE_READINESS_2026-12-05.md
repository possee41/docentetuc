# Preparación de infraestructura Turso — 2026-12-05

## Cambios preparados

Se agregó `.github/workflows/turso-infrastructure-readiness.yml`, disparable solo de forma manual y bloqueado a `codex/turso-infrastructure-20261205`. Ejecuta por separado el reporte de Analytics de Cloudflare y el preflight de uso organizacional de Turso. El grupo de concurrencia no cancela ejecuciones activas; cada job recibe solo el secreto que necesita y publica únicamente el reporte sanitizado. No ejecuta SQL, exportaciones, migraciones, importaciones, despliegues ni sincronizaciones.

El preflight Turso ahora consulta además los `top_queries` de `docentetuc-public-test` aunque el endpoint organizacional esté disponible, y agrupa solo operación, tabla y contadores (nunca persiste SQL crudo). Así se puede atribuir esa base de prueba sin perder la cuota organizacional compartida.

El workflow también hace un único `SELECT 1` con `TURSO_READ_AUTH_TOKEN`, informa solo resultado y latencia, y nunca pasa el token de inicialización. Esto prueba conectividad de lectura cuando se ejecute; no intenta una escritura para probar denegación.

El preflight existente de Turso se reutiliza en vez de crear otra ruta de cuotas. Falla cerrado si no puede validar el token, leer cuota organizacional, confirmar plan gratuito y sobrecostos desactivados, o reservar presupuesto suficiente. La ausencia de datos de Cloudflare sigue siendo `NO-GO`; no se convierte en cero.

## Evidencia remota

### Turso

El run `46880704947`, intento 2, terminó correctamente el 2026-12-05 a las 05:37 UTC. Se reejecutó un run ya exitoso cuyo único paso de proveedor usa GET de Platform API y publica un artefacto sanitizado.

| Dato | Valor observado |
| --- | ---: |
| Organización / alcance | `possee41` / organizacional |
| Período de facturación | 2026-12-02 05:00 UTC a 2027-01-01 05:00 UTC |
| Plan / sobrecostos | `starter` (Free) / desactivados |
| Token Platform API | validado HTTP 200; `org:read`, `read`; sin restricción a grupo |
| Filas leídas | 327.674 / 500.000.000 (0,066%); margen 499.672.326 |
| Filas escritas | 181.776 / 10.000.000 (1,818%); margen 9.818.224 |
| Almacenamiento | 212.992 / 5.000.000.000 bytes (0,004%); margen 4.999.787.008 |
| Sincronización | 0 / 3.000.000.000 bytes (0%); margen 3.000.000.000 |
| Transferencia registrada | entrada 19.620.078 bytes; salida 1.668.531 bytes |
| Decisión de preflight | aprobada bajo umbral 75% |

El contador corresponde al ciclo mensual reiniciado el 2 de diciembre, no a todo diciembre calendario. El reporte no incluyó estadísticas `top_queries`; por tanto, no atribuye consumo a bases ni identifica los principales consumidores. El artefacto original está en la ejecución `46880704947` con nombre `turso-organization-usage`.

### Cloudflare

GitHub tiene `CLOUDFLARE_API_TOKEN` en `juntas-production`. El workflow de lectura más reciente encontrado (`46968702860`, 2026-12-03) falló con `ANALYTICS_NO_DATA`. Esto no permite certificar uso diario ni margen actual; el guard debe denegar operaciones hasta obtener métricas completas y frescas. No se toma ausencia de actividad como consumo cero. No hay inventario de Workers ni D1 verificable solo con el alcance Analytics Read.

### GitHub Actions y destinos

- El environment `TURSO_INIT_AUTH_TOKEN` contiene los nombres `TURSO_DATABASE_URL`, `TURSO_INIT_AUTH_TOKEN`, `TURSO_PLATFORM_READ_TOKEN` y `TURSO_READ_AUTH_TOKEN`. Los valores no se consultaron.
- `turso-test` existe, pero no tiene secretos Turso ni variables de destino. Los preflights existentes referencian `TURSO_INIT_AUTH_TOKEN`, que sí está poblado.
- Los environments `turso-news-canary-apply`, `turso-news-canary-cloudflare-read` y `turso-news-canary-turso-read` contienen secretos/variables de Canary Noticias, incluidos una URL de Turso en Apply, `TURSO_SYNC_AUTH_TOKEN` y tokens D1. Permanecen fuera de esta comprobación y no se usaron.
- No aparece ningún secreto `TURSO_PRIVATE_*` en los environments del repositorio. El checkout documenta `docentetuc-public-test` como destino Turso de prueba; no hay evidencia de un destino privado Turso productivo. El D1 productivo sigue siendo el destino actual.
- La configuración activa `wrangler.cloudflare.jsonc` identifica el binding productivo `DB` como `docentetuc-db` (ID `baaf5886-0123-4948-96da-aa7106424549`). El candidato `wrangler.turso-independent.candidate.jsonc` requiere `TURSO_DATABASE_URL` + `TURSO_READ_AUTH_TOKEN` para público y `TURSO_PRIVATE_DATABASE_URL` + `TURSO_PRIVATE_AUTH_TOKEN` para privado. Son destinos declarados por código; no se hizo una consulta de inventario a Cloudflare.
- El token Platform API sí está demostrado como solo lectura. La presencia de `TURSO_READ_AUTH_TOKEN` está verificada; su imposibilidad efectiva de escribir no se probó contra la base, porque esta tarea no requiere escrituras SQL.
- La lectura directa con `TURSO_READ_AUTH_TOKEN` no se ejecutó en este turno: el workflow nuevo necesita estar integrado en la rama predeterminada para poder despacharse por GitHub Actions.

## Siguiente ejecución del preflight

Una vez revisado e integrado este archivo de workflow en la rama predeterminada, ejecutar manualmente `Turso infrastructure readiness (read only)` con ref `codex/turso-infrastructure-20261205`. No despachar desde otra rama: la condición del job lo bloquea. Revisar ambos artefactos del run; cualquier fallo, métrica ausente/atrasada, token ausente o margen menor al umbral significa NO-GO.

## Acciones manuales indispensables antes de un corte privado

1. Proveer/confirmar el destino privado Turso y asignar sus URL y token de lectura/escritura a un environment Apply protegido. Esto no puede resolverse aquí: no hay recurso ni secreto privado existente y el alcance prohíbe crear bases o credenciales.
2. Resolver el `ANALYTICS_NO_DATA` de Cloudflare con una ventana de datos completa; luego ejecutar el workflow de readiness y conservar un reporte vigente antes de autorizar cualquier operación.
3. El operador debe integrar y revisar este workflow en la rama predeterminada para habilitar su ejecución manual. Los workflows que solo existen en ramas de candidato no son despachables por API desde GitHub mientras no estén disponibles en default.

No iniciar recuperación, exportación o corte hasta completar esos puntos y aprobar un preflight vigente. Aun con cuota suficiente, esta preparación no reemplaza el job de migración reversible ni la congelación de escritores descritos en el runbook D1→Turso.
