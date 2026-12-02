# Cloudflare Analytics y cuotas — 02/12/2026

## Acceso y evidencia

GitHub muestra `CLOUDFLARE_API_TOKEN` en el environment `juntas-production`. El
workflow de solo lectura usó ese secreto en GitHub Actions y Cloudflare GraphQL
devolvió datos de D1, Workers y almacenamiento. El valor nunca se imprimió.

- Lectura amplia de recursos: run [46813388656](https://github.com/possee41/docentetuc/actions/runs/46813388656), commit `f8eea355a7f548c1194ceaee92fc47fa5360ffdd`, generada el 02/12 a las 04:56 UTC.
- Última lectura D1 aún fresca: run `46811613516`, generada a las 04:41:08 UTC. Analytics observaba hasta las 04:15 UTC (26,1 minutos de antigüedad).
- En la lectura de las 04:56, D1 seguía observando hasta las 04:15 UTC (41,2 minutos); por eso la política de 30 minutos la marcó `ANALYTICS_STALE` y bloqueó. El valor de las 04:41 queda como último conteo válido, no como saldo actual confirmado.

La evidencia JSON sin credenciales está en
[`docs/evidence/cloudflare-account-analytics-2026-12-02.json`](evidence/cloudflare-account-analytics-2026-12-02.json).

## D1 — último conteo válido

Ventana: día UTC 02/12, desde 00:00. 22 grupos, tres bases con actividad.

| Base | ID | Lecturas | Escrituras | Observada hasta |
|---|---|---:|---:|---|
| `docentetuc-db` | `baaf5886-0123-4948-96da-aa7106424549` | 7.965.108 | 44 | 04:15 UTC |
| No mapeada en los archivos locales | `0bf56a29-73ee-4a93-878a-c17cb5b2e896` | 534.995 | 78.160 | 02:15 UTC |
| `docentetuc-web-canary-1-2` | `853e2f5d-89b1-46a3-9c1c-5cbd46784756` | 214 | 0 | 01:00 UTC |
| **Cuenta** | | **8.500.317** | **78.204** | **04:15 UTC** |

La base de producción concentra aproximadamente el 94% de las lecturas observadas.
La base `0bf56a29-…` coincide exactamente con las 78.160 escrituras Canary
informadas, aunque Analytics por sí sola no identifica el nombre de esa base.

Cloudflare publica para Workers Free 5.000.000 lecturas y 100.000 escrituras
D1 por día UTC ([precios y reinicio diario](https://developers.cloudflare.com/d1/platform/pricing/), [límites](https://developers.cloudflare.com/d1/platform/limits/)). El último conteo fresco ya excedía lecturas por **3.500.317**;
quedaban **21.796 escrituras** antes del límite. Con la reserva actual de la
guarda (100.000/10.000 para la corrida, 1,5 M/20.000 para la web,
1 M/20.000 para otros consumidores y 500.000/10.000 por retraso), la
proyección era 11.600.317 lecturas y 138.204 escrituras: **sin margen seguro**.
Cloudflare indica que al alcanzar cualquiera de los límites Free las consultas
D1 fallan hasta el siguiente reinicio diario UTC.

El almacenamiento del día fue **54.493.184 bytes** en ocho bases frente al
límite de cuenta Free de 5 GB. El mayor archivo medido era `docentetuc-db`, con
30.507.008 bytes. El almacenamiento no es el bloqueo de hoy.

## Workers, Durable Objects y Observability

La lectura de Workers, observada hasta las 04:55:42 UTC, registró **842
solicitudes**, **36 subsolicitudes** y **0 errores**. Desglose de solicitudes:
`docentetuc` 750, `docentetuc-sources-1-2` 36, `__unknown__` 54, y una
invocación cada una para `docentetuc-import-canary-1-2` y
`docentetuc-web-canary-1-2`. El límite publicado de Workers Free es
100.000 solicitudes diarias ([límites y CPU por solicitud](https://developers.cloudflare.com/workers/platform/limits/)). La reserva del checker (1.000 para la corrida,
20.000 web, 10.000 concurrencia y 5.000 retraso) deja una proyección de 36.842
y margen proyectado de **63.158 solicitudes**. Es telemetría adaptativa, por lo
que se conserva como estimación observada y no como contador transaccional.

El p99 de CPU de `docentetuc` salió como `250782` en el campo GraphQL
`cpuTimeP99`. El informe conserva el valor crudo: la consulta usada no devolvió
la unidad y no se convierte ni compara con el límite de 10 ms por invocación.
El dataset no entrega en esta consulta un consumo diario agregado de CPU.

Durable Objects devolvió `NO_DATA` para invocaciones y CPU en el día UTC; esto
significa que no se observaron grupos, no que se haya demostrado que no existan
bindings. El consumo de Workers Observability Logs no se consultó con este
reporte y no se declara cero.

## Protección compartida preparada

La rama `codex/cloudflare-analytics-check-20261202` publica:

- Un reporte de cuenta de solo lectura que suma todas las bases, muestra lecturas
  y escrituras por ID, tamaño de almacenamiento, Workers por script y métricas
  de Durable Objects cuando existen. No imprime el token ni respuestas crudas.
- Fallo cerrado si faltan datos, hay truncamiento, falla Analytics o la métrica
  supera 30 minutos.
- Un workflow reutilizable `cloudflare-quota-gate.yml` y una sola concurrencia
  no cancelable, `cloudflare-account-resource-writes`, compartidos por
  Comunicados, SIME, FDCI, INFoD, CeNET, Juntas, mantenimiento de Juntas y
  Noticias.
- Reservas previas específicas por fuente en los callers y los límites existentes
  de cada ejecutor. Las reservas no sustituyen un límite runtime de filas D1;
  antes de reabrir cada fuente debe confirmarse que su ejecutor detiene la corrida
  al alcanzar su presupuesto, conservando checkpoint y cerrando leases.

Los workflows de fuente y el reporte están en una rama independiente; no están
integrados en la rama por defecto. La lista de ramas permitidas de
`juntas-production` ahora contiene solo las ramas concretas que los llaman:
`fix/navigation-community-1.1`, `release/comunicados-automaticos-20261127`,
`release/sime-first-production-1.2`, `release/fdci-gateway-workflow-1-2`,
`feat/1.2-sync-integration` y `release/news-canary`. No se habilitó ningún
schedule ni se ejecutó un sincronizador.

## Orden de recuperación

1. Mantener todo trabajo que consulte o escriba D1 bloqueado hoy; el conteo
   válido excedió el límite y el siguiente reporte ya está atrasado.
2. Después de las 00:00 UTC, esperar una lectura fresca de Analytics. Solo
   habilitar el primer trabajo si el preflight cubre la reserva completa y el
   ejecutor tiene un cap runtime probado. La política actual requiere, como
   referencia con reservas completas, lecturas antes de la corrida inferiores a
   1,9 M y escrituras inferiores a 40.000.
3. Probar primero Comunicados con su tope existente de 100.000 lecturas; luego
   FDCI (una comisión), INFoD, CeNET y Noticias (cinco candidatos), uno por vez,
   consultando Analytics después de cada ejecución.
4. SIME va último por su antecedente de 3.408.126 lecturas en una auditoría.
   Requiere un cap runtime estricto y presupuesto propio inferior al de la guarda
   compartida.

No se hicieron consultas SQL productivas, importaciones, Canary, despliegues,
migraciones ni cambios a checkpoints o ledgers. El límite Free comienza de nuevo
a las 00:00 UTC.

## Validación local

`node --experimental-strip-types --test scripts/check-d1-free-budget.test.mjs
scripts/cloudflare-resource-analytics-report.test.mjs
scripts/cloudflare-quota-workflows.test.mjs scripts/comunicados-production.test.mjs`
— **33/33 aprobadas**. No se ejecutó ninguna importación productiva.
