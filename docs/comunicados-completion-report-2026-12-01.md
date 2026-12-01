# Informe final — Importación productiva de Comunicados

**Estado: importación completada. 7/7 raíces OK. Idempotencia productiva
comprobada.** La activación de la sincronización diaria queda **NO APTA hoy**
porque el consumo D1 del día superó el límite Free de lecturas.

No se ejecutarán más lotes. La automatización sigue desactivada.

## 1. Corridas

- Total de corridas manuales: **77**.
  - 1 canary inicial (`46710396164`).
  - 75 corridas de avance.
  - 1 corrida de idempotencia (`46740244199`).
- Fallos: **0**.
- Detalle completo: `docs/evidence/2026-12-01-comunicados-runs.csv`.

Agregado:

| Métrica | Total |
|---|---:|
| Altas | 721 |
| Actualizaciones | 22 |
| Intentos de publicación | 743 |
| Solicitudes a fuentes | 612 |
| Fallos | 0 |

## 2. Estado final D1

| Métrica | Antes | Después |
|---|---:|---:|
| Publicaciones totales | 7.343 | **8.064** |
| Comunicados | 51 | **367** |
| Contenedores | 4 | 4 |
| Otras fuentes | 2.525 | 2.525 |
| Leases | 0 | 0 |
| Migraciones | 34 | 34 |
| Noticias publicadas | 13 | 13 |
| `sync_state` Comunicados | PARTIAL | **OK** |
| Checkpoints OK | 0/7 | **7/7** |

Distribución final del source `Padrones y Comunicados`:

| Categoría | Filas |
|---|---:|
| Padrones | 3.454 |
| Llamados abiertos | 1.339 |
| Comunicados | 367 |
| Actos de designación | 262 |
| Clasificación pendiente | 115 |
| Resoluciones | 2 |

Los 367 Comunicados equivalen a **363 avisos actuales + 4 contenedores**. La
categoría `Clasificación pendiente` quedó en 115 y `Actos de designación` en
262, sin desvíos. `Llamados abiertos` quedó en 1.339 (dos avisos ya existían o
fueron conciliados).

Validaciones de clasificación:

- `Actos de designación` con entidad/topic incorrectos: **0**.
- `Clasificación pendiente` con topic incorrecto: **0**.
- `Llamados abiertos` con entidad incorrecta: **0**.

## 3. Integridad

- IDs de la línea base de 51: **51/51 presentes**.
- Publicaciones eliminadas: **0**.
- Duplicados por `noticeKey`: **0**.
- Contenedores `padrones:com-*`: 4, intactos.
- Otras fuentes: **sin cambios** (2.525 publicaciones antes y después).
- Sin migraciones ni cambios de esquema.

## 4. Checkpoints y cierre

Las siete raíces quedaron `OK`:

| Root | Estado | Último éxito |
|---|---|---|
| com-primaria | OK | 19:56:27 UTC |
| com-secundaria | OK | 18:57:48 UTC |
| com-tecnica | OK | 19:21:01 UTC |
| com-superior | OK | 19:34:12 UTC |
| com-superior-nivel | OK | 20:38:49 UTC |
| com-superior-artistica | OK | 19:56:27 UTC |
| com-superior-especial | OK | 20:35:04 UTC |

`sync_state` Comunicados: **OK**, último éxito `2026-12-01T18:57:48.113Z`.
Todas las corridas cerraron el gateway; **0 leases** al finalizar.

## 5. Idempotencia productiva

Corrida `46740244199`, después de alcanzar 7/7 OK:

| Métrica | Resultado |
|---|---:|
| Intentos | 0 |
| Altas | 0 |
| Actualizaciones | 0 |
| Sin cambios | 0 |
| Publicaciones | 8.064 → 8.064 |
| Checkpoints | 7/7 OK |
| Leases | 0 |

No hubo escrituras de publicaciones ni cambios de estado.

## 6. Consumo acumulado del día

Ventana: `2026-12-01` UTC completo.

| Métrica | Uso | Límite Free |
|---|---:|---:|
| Consultas D1 | 24.003 | — |
| Filas D1 leídas | **5.681.170** | **5.000.000/día** |
| Filas D1 escritas | 13.193 | 100.000/día |
| Almacenamiento D1 | 30.507.008 B (~29,1 MiB) | 5 GB |
| Requests Worker receptor | 7.426 | 100.000/día |
| Errores receptor | 0 | — |
| CPU receptor p50 / p99 | 2,422 / 7,608 ms | 10 ms Free |
| Requests Worker web | 1.274 | 100.000/día |
| Errores web | 0 | — |
| CPU web p50 / p99 | 2,358 / 72.140 ms | 10 ms Free |

**Bloqueo:** las lecturas D1 del día superan el límite Free en **681.170 filas
(13,6%)**. No se deben ejecutar más corridas hoy. La capacidad para el resto de
DocenteTuc queda comprometida hasta el reinicio diario de la cuota.

## 7. Tiempos

- Inicio de la primera canaria: `18:04:00Z`.
- Fin de la idempotencia: `20:40:21Z`.
- Ventana total: **2 h 36 min**.
- Suma de duraciones de corridas: ~110 min + 98 s de canaria.
- Cada lote respetó el máximo de 20 intentos; el máximo observado fue 19,
  salvo la idempotencia con 0.

## 8. Estado de seguridad

- `COMUNICADOS_DAILY_ENABLED=false`.
- Schedule automático desactivado.
- SHA aprobado y rama manual: `11d42e57…`.
- Web: `310e3867…`, sin cambios por esta importación.
- Receptor: `d1d47b58…`, sin cambios.
- Sin ejecuciones activas al finalizar.
- Sin migraciones, sin Durable Objects, sin despliegues.
- Otras fuentes y automatizaciones sin cambios.

## 9. Veredicto

**Importación de datos: APTA y completada.** Siete raíces sincronizadas, IDs
históricos preservados, sin duplicados ni eliminaciones, gateway cerrado e
idempotencia productiva verificada.

**Activación de la sincronización diaria: NO APTA hoy.** El consumo D1 Free de
lecturas ya superó el límite diario. Hay que esperar el reinicio de cuota
(00:00 UTC), revisar la causa del alto consumo por corrida y aplicar la
optimización de fingerprints/cambios antes de autorizar el Cron.

No se debe ejecutar ningún lote adicional ni activar la automatización sin una
nueva autorización.
