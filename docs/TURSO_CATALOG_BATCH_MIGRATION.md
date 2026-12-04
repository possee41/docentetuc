# Migración reanudable de catálogos públicos a Turso

## Propósito y límites

El workflow `turso-public-catalog-migrate.yml` transfiere catálogos públicos en lotes desde D1 hacia `docentetuc-public-prod`. D1 sigue siendo la autoridad editorial y el lector de producción; este workflow no cambia propietarios, lectores, importadores, cron ni despliegues. Las cuentas permanecen en los planes Free con sobrecuotas desactivadas. Cada corrida detiene el lote si cualquiera de los preflights no acredita presupuesto.

Noticias conserva el canario dedicado `turso-news-canary.yml`. Las transferencias de artículos y fuentes reportadas como completas no se repiten; el cursor durable devuelve `complete` sin volver a escribirlos. El outbox de Noticias y su activación quedan como operaciones productivas separadas.

## Catálogos disponibles

| Selección | Alcance D1 | Continuidad |
| --- | --- | --- |
| `designaciones` | SIME, solo publicaciones `kind='vacante'` | Identificadores originales; no incluye información general SIME |
| `capacitaciones` | Capacitación Docente, CeNET/INET e INFoD/AulaS-TIC | Un máximo conjunto de 25 páginas por corrida |
| `padrones` | Publicaciones de Juntas con categoría Padrones | No copia Comunicados |
| `comunicados` | Publicaciones de Juntas con categoría Comunicados | No copia Padrones |
| Noticias | `news_items` y `news_sources` | Workflow existente; no repetir entidades ya completas |

Cada plan está fijado en código y usa un `operation_id` estable por catálogo. No se puede introducir un filtro SQL ni reiniciar el cursor por input.

## Límites y cuotas

- Hasta 25 páginas por corrida, 100 posiciones D1 por página, 2.500 filas públicas transferidas y 10 MiB de payload; las cuatro cotas se aplican antes de confirmar la escritura Turso. Un límite alcanzado deja el cursor reanudable.
- Para publicaciones, D1 recorre ventanas por `rowid` de 100 registros y filtra la categoría después de limitar la ventana. No ejecuta un `SELECT` ilimitado por `source`. Las altas nuevas durante una migración pueden quedar detrás del cursor; antes de cambiar lectores hace falta reconciliar la paridad y procesar los cambios pendientes.
- El runner permite como máximo 25 consultas D1 por corrida y 25.000 filas físicas leídas, o el menor presupuesto vigente. D1 informa el uso físico después de ejecutar una consulta; una lectura ya efectuada no puede deshacerse.
- El preflight Turso compara el uso organizacional real con las reservas no contabilizadas de recibos recientes. Se reservan 12 filas escritas por fila copiada y 4 filas leídas por fila más 100 por página; almacenamiento y bytes sincronizados reservan 4 veces el tamaño JSON transferido. El factor 12 cubre la amplificación observada históricamente (aprox. 8,9x), pero son reservas conservadoras, no contadores físicos del SDK. El panel/API Turso sigue siendo la medida de uso facturado.
- Las reservas se descuentan del umbral existente del 75% para cada contador, con sobrecuotas deshabilitadas. Si falta un recibo o su medición D1 quedó incompleta, el historial no acredita seguridad y la próxima corrida se bloquea.
- Los preflights del mismo run, SHA, catálogo y operación vencen a los 10 minutos. Si el lote excede esa ventana, se detiene y reanuda en otra corrida con nuevos preflights.

## Procedimiento

1. Revisar el SHA de la rama autorizada en la corrida de Actions. El workflow usa `github.sha`; no requiere copiar SHA a variables de tres environments ni ingresar un SHA por despacho.
2. Ejecutar una sola corrida `execute=true` para el catálogo a migrar. Ejemplo:

   ```powershell
   gh workflow run turso-public-catalog-migrate.yml --ref candidate/turso-stage7-consolidated-20261202 `
     -f catalog=designaciones -f execute=true
   ```

3. Aprobar `catalog-transfer` en `turso-news-canary-apply` para autorizar este intento condicional, tras revisar el SHA/ref y catálogo. La corrida obtiene las métricas frescas después de la aprobación; solo transfiere si Cloudflare y Turso confirman presupuesto, plan gratuito y sobrecuotas desactivadas. Si una guardia niega o vence, no se escribe. Revisar los artefactos de ambas cuotas y paired checks al finalizar.
4. Revisar el artefacto `d1-resource-receipt`: run, día, `meteringComplete`, contadores reales D1, filas/bytes del lote y reservas Turso estimadas. No continuar ante recibo ausente, incompleto o discrepante.
5. Si el resultado es `yielded`, despachar el mismo catálogo otra vez. El ID de operación y el cursor se derivan del catálogo y se reanudan en Turso. Si queda `complete`, no volver a despacharlo.
6. Tras el backfill, mantener el lector en D1. Hacer la reconciliación remota de solo lectura con nuevas atestaciones y presupuesto vigente; solo paridad exacta habilita una futura aprobación independiente de lector/propietario. No usar este workflow como aprobación implícita de migraciones D1, outbox, sincronizadores o despliegues.

El workflow genérico usa una sola aprobación: `turso-news-canary-apply`. El job calcula ambos preflights y solo continúa si los dos autorizan; la aprobación es condicional y no produce escritura cuando un proveedor bloquea. Para habilitarlo una vez, copiar los secretos de solo lectura ya existentes desde sus environments actuales a `turso-news-canary-apply`:

- `CLOUDFLARE_API_TOKEN` desde `turso-news-canary-cloudflare-read`.
- `TURSO_PLATFORM_READ_TOKEN` desde `turso-news-canary-turso-read`.

Son los mismos tokens, con los permisos de lectura ya validados; no generar credenciales ni borrar las copias existentes. Mantener intactas las reglas de rama, revisores y bypass del environment Apply. No requiere cambios a SHA ni a los environments de lectura, que siguen siendo usados por el workflow News.

## Consistencia, rollback y bloqueos restantes

D1 permanece como fuente de verdad mientras los importadores existentes escriban allí. Esta etapa solo prepara el backfill idempotente de catálogos; no activa una sincronización continua para todos ellos. Antes de habilitar lectura desde Turso, completar y validar el outbox/actualizador del catálogo correspondiente, conciliar altas, modificaciones y retiros, y probar la disponibilidad de la ruta pública y su interfaz con D1 indisponible. Mientras eso no esté demostrado, no cambiar `PUBLIC_APP_BACKEND` ni `PUBLIC_NEWS_BACKEND`.

El rollback inmediato del lector, una vez autorizado, es volver el flag de lectura de ese catálogo a D1 y desplegar el cambio aprobado. No hace falta transferir datos inversamente. Las transferencias inversas permanecen protegidas y requieren aprobación/cupo propios.

No se ejecutaron consultas D1 productivas, backfills, migraciones remotas, cambios de variables runtime, cron ni despliegues al preparar este procedimiento.
