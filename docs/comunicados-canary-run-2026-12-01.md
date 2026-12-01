# Primera importación productiva de Comunicados — 01/12/2026

**Resultado: corrida única completada con éxito. Avance verificado y seguro.**
No se ejecutaron lotes adicionales.

## 1. Identidad de la corrida

| Dato | Valor |
|---|---|
| Workflow run | `46710396164` |
| Evento | `workflow_dispatch` |
| SHA | `11d42e57b7002235949e32c65d71f6da23ece63c` |
| Rama | `release/comunicados-automaticos-20261127` |
| Inicio | `2026-12-01T18:04:00Z` |
| Fin | `2026-12-01T18:05:38Z` |
| Conclusión | **success** |
| Preflight | success |
| Import | success |
| Cierre de lease | success |

## 2. Resultado del import

```json
{"created":12,"updated":7,"unchanged":0,"sourceRequests":14,
 "publicationAttempts":19,"failures":[],"closed":true}
```

| Métrica | Valor |
|---|---:|
| Intentos de importación | **19 / 20** |
| Altas | 12 |
| Actualizaciones | 7 |
| Sin cambios | 0 |
| Fallos | 0 |
| Solicitudes a fuentes externas | 14 |
| Escrituras de publicaciones | 19 |
| Gateway cerrado | Sí |
| Lease final | 0 |

`boardRequests`: Inicial/Primaria 2, Secundaria 2, Técnica 2, Superior 8.
`boardWrites`: 5, 5, 5, 4.

## 3. Estado D1 antes/después

| Métrica | Antes | Después |
|---|---:|---:|
| Publicaciones totales | 7.343 | 7.355 |
| Comunicados | 51 | 60 |
| Contenedores | 4 | 4 |
| Comunicados sin fecha | 4 | 4 |
| Leases | 0 | 0 |
| Migraciones | 34 | 34 |
| Noticias publicadas | 13 | 13 |
| `sync_state` Comunicados | PARTIAL | PARTIAL |
| Último éxito de Comunicados | 11/10/2026 | 11/10/2026 |

El último éxito **no** se actualizó prematuramente: el ciclo sigue PARTIAL.

### Cambios por categoría/source

| Source / categoría | Antes | Después |
|---|---:|---:|
| Padrones y Comunicados / Comunicados | 51 | 60 |
| Padrones y Comunicados / Clasificación pendiente | 9 | 11 |
| Padrones y Comunicados / Actos de designación | 14 | 15 |
| Todas las demás fuentes | sin cambios | sin cambios |

Las 12 altas incluyen 9 Comunicados, 2 Clasificación pendiente y 1 Acto de
designación, porque los documentos de Comunicados también contienen avisos de
esas categorías.

## 4. Preservación e integridad

- IDs de la línea base de 51: **51/51 presentes**.
- IDs faltantes: **0**.
- Publicaciones eliminadas: **0**.
- Grupos de `noticeKey` duplicados: **0**.
- Grupos duplicados entre las 19 filas tocadas: **0**.
- Contenedores `padrones:com-*`: **4**, intactos.
- Otras fuentes: **sin cambios** (comparación por source/categoría).

## 5. Checkpoints

| Root | Antes docIndex | Después docIndex | Estado |
|---|---:|---:|---|
| com-primaria | 20 | 25 | PARTIAL |
| com-secundaria | 20 | 25 | PARTIAL |
| com-tecnica | 5 | 10 | PARTIAL |
| com-superior | 4 | 5 | PARTIAL |
| com-superior-artistica | 4 | 5 | PARTIAL |
| com-superior-especial | 1 | 2 | PARTIAL |
| com-superior-nivel | 3 | 1 | PARTIAL |

`com-superior-nivel` volvió a 1 porque la fuente cambió y el checkpoint reinició
ese documento para procesarlo desde el inicio; no se perdió ningún registro.
Los siete checkpoints siguen PARTIAL, sin `error_code`, y no se forzó un éxito
global.

## 6. Consumo efectivo de D1 y Worker

Ventana de analytics: `2026-12-01T18:04:00Z` a `18:05:40Z`.

| Métrica | Valor |
|---|---:|
| Consultas D1 | 474 |
| Filas D1 leídas | 569 |
| Filas D1 escritas | **295** |
| Intentos de publicación | **19** |
| Escrituras de publicaciones | **19** |
| Escrituras de control/checkpoint/lease | **276** (295 − 19) |
| Solicitudes al Worker receptor | 153 |
| Errores del Worker receptor | 0 |
| CPU receptor p50 | 1,641 ms |
| CPU receptor p99 | 5,291 ms |
| Solicitudes a fuentes externas | 14 |

La diferencia entre 19 y 295 es la clave: **19 son intentos/escrituras de
publicaciones**, mientras que 276 son escrituras de checkpoints, leases, estado
y control. El límite de 20 aplica solo a los intentos de publicación.

La transferencia de fuentes fue la captura de los siete documentos (~4,03 MB);
se realizaron 14 solicitudes externas (redirección + cuerpo por documento).

## 7. Estado de seguridad final

- `import_gate_lease`: **0**.
- Gateway cerrado con ACK 200.
- `COMUNICADOS_DAILY_ENABLED`: **false**.
- Schedule automático: **desactivado**.
- SHA aprobado: `11d42e57b7002235949e32c65d71f6da23ece63c`.
- Rama manual: `11d42e57b7002235949e32c65d71f6da23ece63c`.
- Web: `310e3867-3eef-4ff3-80f9-6d26b843a581` (sin cambios por esta corrida).
- Receptor: `d1d47b58-8e90-4cb7-b449-68533ffd3829` (sin cambios).
- Migraciones: 34.
- Otras fuentes: sin cambios.
- Sin ejecuciones activas después de la corrida.
- No se ejecutaron lotes adicionales.

## 8. Veredicto

**APTO para continuar con los lotes restantes.** La corrida produjo un avance
verificable, respetó el límite de 20 intentos (usó 19), preservó las 51 filas y
sus IDs, no creó duplicados ni eliminó registros, mantuvo el ciclo PARTIAL y
cerró el gateway sin leases abiertas.

No se debe ejecutar otro lote sin nueva autorización expresa. El estado PARTIAL
es el esperado hasta completar las siete raíces.
