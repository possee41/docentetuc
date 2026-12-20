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

3. Esperar a que Cloudflare y Turso produzcan atestaciones frescas del mismo run/SHA/ref/catálogo. Si el par aprueba, revisar el SHA y catálogo y aprobar `catalog-transfer` en `turso-news-canary-apply`. El job vuelve a comprobar las atestaciones antes de leer D1 o escribir Turso. Si una guardia niega o vence, no se transfiere. Revisar ambos artefactos de cuota y el paired check.
4. Revisar el artefacto `d1-resource-receipt`: run, día, `meteringComplete`, contadores reales D1, filas/bytes del lote y reservas Turso estimadas. No continuar ante recibo ausente, incompleto o discrepante.
5. Si el resultado es `yielded`, despachar el mismo catálogo otra vez. El ID de operación y el cursor se derivan del catálogo y se reanudan en Turso. Si queda `complete`, no volver a despacharlo.
6. Tras el backfill, mantener el lector en D1. Hacer la reconciliación remota de solo lectura con nuevas atestaciones y presupuesto vigente; solo paridad exacta habilita una futura aprobación independiente de lector/propietario. No usar este workflow como aprobación implícita de migraciones D1, outbox, sincronizadores o despliegues.

## Secretos y aprobación única

El workflow separa los dos preflights en los environments existentes `turso-news-canary-cloudflare-read` y `turso-news-canary-turso-read`; la transferencia usa `turso-news-canary-apply`. Así cada secreto se consume desde su environment original, sin copiar su valor ni crear tokens. Las dos atestaciones se vinculan al mismo run, ref, SHA, catálogo y operación. Apply descarga ese par y vuelve a verificarlo antes de leer D1 o escribir en Turso.

GitHub exige aprobación por cada job que entra en un environment con revisores. Como el branch candidato todavía no está protegido, no quitar revisores de los environments de lectura: hacerlo hoy permitiría cambiar el workflow en un branch sin revisión y ejecutar con credenciales analíticas. Para habilitar una sola aprobación humana por lote sin mover secretos, realizar una única configuración de seguridad antes de usar el modo simplificado:

1. En **Settings → Branches** (o **Rules → Rulesets**), proteger exclusivamente `candidate/turso-stage7-consolidated-20261202`: exigir pull request, al menos una aprobación, descartar aprobaciones obsoletas al cambiar el SHA y no permitir bypass. Bloquear la actualización directa de la rama para que cambios futuros entren por esa revisión. No añadir reglas a `main` ni a otros branches.
2. Confirmar que los tres environments permiten únicamente esa rama y que `turso-news-canary-apply` conserva sus revisores autorizados y “Prevent administrators from bypassing”.
3. Solo después de comprobar la protección anterior, quitar revisores de `turso-news-canary-cloudflare-read` y `turso-news-canary-turso-read`; mantener sus restricciones de rama y sus secretos de solo lectura. No modificar ni replicar los secretos.
4. Cada lote mantiene la única aprobación operativa en `turso-news-canary-apply`. Un rechazo, una métrica sin datos, un presupuesto insuficiente o un preflight vencido detiene la operación antes del traslado.

La rama figura sin protección en la comprobación disponible y el API local de GitHub no respondió desde este entorno; por tanto, no cambié la política ni afirmo que el flujo de una sola aprobación ya esté habilitado. Hasta completar los pasos 1–3, siguen vigentes los reviewers de ambos environments de lectura además de Apply. La interfaz de GitHub nunca devuelve el texto de un secret; no se pedirá ni se copiará un valor que solo esté almacenado allí.

El workflow dedicado de Noticias ya separa Cloudflare read, Turso read, verificación pareada y Apply del mismo modo. Después de la protección de rama se le aplica la misma configuración única, sin repetir el canario ni mover secretos. Las corridas completadas de News no se vuelven a ejecutar como parte de este ajuste.

## Consistencia, rollback y bloqueos restantes

D1 permanece como fuente de verdad mientras los importadores existentes escriban allí. Esta etapa solo prepara el backfill idempotente de catálogos; no activa una sincronización continua para todos ellos. Antes de habilitar lectura desde Turso, completar y validar el outbox/actualizador del catálogo correspondiente, conciliar altas, modificaciones y retiros, y probar la disponibilidad de la ruta pública y su interfaz con D1 indisponible. Mientras eso no esté demostrado, no cambiar `PUBLIC_APP_BACKEND` ni `PUBLIC_NEWS_BACKEND`.

El rollback inmediato del lector, una vez autorizado, es volver el flag de lectura de ese catálogo a D1 y desplegar el cambio aprobado. No hace falta transferir datos inversamente. Las transferencias inversas permanecen protegidas y requieren aprobación/cupo propios.

No se ejecutaron consultas D1 productivas, backfills, migraciones remotas, cambios de variables runtime, cron ni despliegues al preparar este procedimiento.
