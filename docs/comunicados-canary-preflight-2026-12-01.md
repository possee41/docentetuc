# Comunicados — Aislamiento y preflight del primer canary

**Estado: Fases 1–4 completadas. Canary de importación NO ejecutado.**
No se realizó ninguna escritura de importación en D1 remota. Se espera
aprobación expresa antes de la primera corrida de 20.

## 1. Fase 1 — Aislamiento de la automatización anterior

### Variable y schedule

| Acción | Resultado |
|---|---|
| `COMUNICADOS_DAILY_ENABLED` | **false** |
| Schedule en rama predeterminada | **comentado** |
| Commit de la rama predeterminada | `7684c5804d6473d00d68f0640ef25b625d23ab0e` |
| Rama predeterminada | `fix/navigation-community-1.1` |
| Workflow | ID `432510556`, archivo `.github/workflows/comunicados-daily-production.yml` |

El cambio en la rama predeterminada fue de una sola línea: comentar
`schedule: [{ cron: '7 11 * * *' }]`. No se modificó ningún otro workflow.

### Ejecuciones y leases

- Ejecuciones activas/en cola antes y después: **ninguna**.
- `import_gate_lease`: **0**.
- No se esperó ninguna ejecución en curso porque no existía.

### Estado D1 de solo lectura

| Métrica | Valor |
|---|---:|
| Publicaciones totales | 7.343 |
| Comunicados | 51 |
| Contenedores `padrones:com-*` | 4 |
| Comunicados con fecha | 47 |
| Comunicados sin fecha | 4 |
| Última actualización de Comunicados | `2026-12-01 00:03:25` |
| Migraciones | 34 |
| Noticias publicadas | 13 |
| `juntas_import_applied` | 0 |

La producción recibió **3 filas nuevas** después de la captura usada en las
pruebas (pasó de 48 a 51 Comunicados). Se exportó la nueva línea base:

- Archivo local: `.wrangler/comunicados-51-baseline.json`.
- Filas: 51.
- Digest SHA-256: `486a84dfc0d9d3c889e6f6dafac075bc12185a3fa85e43962c1f968b20a47a0c`.
- 4 contenedores + 47 avisos con fecha + 4 sin fecha.
- Las 3 filas nuevas se crearon el 01/12/2026 entre 00:02 y 00:03 UTC.

## 2. Fase 2 — Validación previa a la publicación

### SHAs y ascendencia

| Dato | Valor |
|---|---|
| Base productiva | `3b554900e2289d20804b2d193f2438994f2ade78` |
| Candidato aprobado técnicamente | `a637afe6e6fd502a68b74f1da131c5871b0a6869` |
| Merge con rama manual | `989bf3a7e26d0bcd41ad4b894a948fd99d79ab33` |
| Commit de preflight-only | `11d42e57b7002235949e32c65d71f6da23ece63c` |
| SHA publicado en rama manual | `11d42e57b7002235949e32c65d71f6da23ece63c` |
| SHA aprobado remoto | `11d42e57b7002235949e32c65d71f6da23ece63c` |

`a637afe` desciende de `3b55490`. El merge `989bf3a` incorpora la rama manual
`release/comunicados-automaticos-20261127` (`1c563a1`) para **no perder** sus
protecciones.

### Diferencias con la rama manual

La rama manual tenía cinco commits únicos respecto del candidato:

- `5bba828` — una sola cabecera Authorization.
- `c48a8c6` — diagnóstico acotado antes de llamadas a fuentes.
- `90b92f5` — lease acotado contra reloj local.
- `c0842d6` — autorización de corrida manual acotada.
- `1c563a1` — preflight manual ligado al SHA aprobado.

El merge conserva esas protecciones y añade:

- normalización determinista del resumen;
- `5b11723` (exclusión de contenedores del legacy);
- huella estable y conciliación de IDs;
- límite de 20 intentos de publicación por corrida;
- preflight de identidad sin escrituras;
- input `preflight_only` para ejecutar solo el preflight.

### Compatibilidad con el receptor desplegado

- Receptor: `docentetuc-sources-1-2`.
- Versión activa: `d1d47b58-8e90-4cb7-b449-68533ffd3829` (27/11/2026).
- No se modificó el receptor ni su configuración.
- El contrato usado por el runner es el mismo: identidad, lease, checkpoint y
  `public-source-import/juntas`.
- La identidad sin credencial devuelve `401 UNAUTHORIZED`, como corresponde.
- La tabla D1 `import_gateway_identity` confirma
  `docentetuc-db` / `baaf5886-0123-4948-96da-aa7106424549`.

### Fallos de integración preexistentes

`scripts/juntas-production-integration.test.mjs`: **10/12** en:

- base `3b55490`;
- candidato `93ad98f3`;
- candidato `a637afe`;
- merge `989bf3a`.

Los dos fallos son los mismos: comparación de `lib/board-view.ts` contra la base
histórica `5e04fa6` y `.env.example` fuera del conjunto permitido de esa base.
No afectan el circuito de Comunicados; no se modificaron módulos ajenos.

### Aclaración del límite de 20

El límite `maxPublicationWrites: 20` significa **20 intentos de importación de
publicaciones por corrida**, no 20 escrituras SQL totales:

- Cada intento corresponde a un ítem enviado al receptor.
- Un intento puede terminar en alta, actualización o sin cambios.
- Los checkpoints, leases, `sync_state` y auditoría son escrituras adicionales y
  no están incluidos en esos 20.
- En el circuito completo: 1.594 intentos de importación, 797 escrituras de
  publicaciones en el primer ciclo, 0 en el segundo, y 5.350 escrituras SQL
  totales (incluyendo 4.261 de checkpoints y 4 de `sync_state`).

Una primera corrida manual de 20 puede producir hasta 20 altas/actualizaciones de
publicaciones, más las escrituras de control necesarias. No es equivalente a 20
escrituras SQL totales.

### Conciliación 7.900 / 7.999

- 7.900 es el límite de salida **solo para resúmenes abreviados**.
- Un resumen original de hasta 8.000 se conserva sin abreviar.
- El máximo observado en el circuito, 7.999, es un resumen original que no se
  abrevió. No contradice el margen de 7.900.
- Los 136 resúmenes abreviados quedaron por debajo de 7.900.

## 3. Fase 3 — Publicación controlada

- Rama manual publicada primero en `989bf3a` y luego en `11d42e5`.
- HEAD remoto de `release/comunicados-automaticos-20261127`:
  `11d42e57b7002235949e32c65d71f6da23ece63c`.
- `COMUNICADOS_APPROVED_SHA=11d42e57b7002235949e32c65d71f6da23ece63c`.
- `COMUNICADOS_DAILY_ENABLED=false`.
- Schedule comentado tanto en la rama predeterminada como en la rama manual.
- No se desplegó el Worker web.
- No se modificó el receptor productivo.
- No se aplicaron migraciones.

## 4. Fase 4 — Preflight productivo

Ejecución manual: **run 46574757773**, `workflow_dispatch`, rama
`release/comunicados-automaticos-20261127`, SHA `11d42e5`, conclusión
**success**.

| Paso | Resultado |
|---|---|
| Preflight GitHub (SHA/rama/entorno) | success |
| Verificar revisión inmutable | success |
| Preflight identity (no writes) | success |
| Import incremental | **skipped** |
| Cierre de lease | **skipped** |

Salida real del preflight:

```json
{"preflight":true,"identity":{"id":"baaf5886-0123-4948-96da-aa7106424549","name":"docentetuc-db"},"sourceRequests":0,"publicationAttempts":0,"created":0,"updated":0,"unchanged":0,"coverage":[],"failures":[]}
```

También se registró `identity_ack` HTTP 200 y `lease:"closed"`.

Verificación posterior de D1:

| Métrica | Antes | Después |
|---|---:|---:|
| Publicaciones | 7.343 | 7.343 |
| Comunicados | 51 | 51 |
| Leases | 0 | 0 |

No hubo escrituras de importación, publicaciones ni leases abiertas. El preflight
no abrió concesión.

## 5. Incidente externo: versión web

Durante esta etapa, la versión web activa cambió de
`d3afb2c1-a22e-436b-817c-9914a44157a4` a
`310e3867-3eef-4ff3-80f9-6d26b843a581` (creada 04:19:27 UTC).

- No fue causado por este flujo: el preflight solo ejecutó identidad y no hay
  workflow de deploy en la ejecución 46574757773.
- Se observaron despliegues `wrangler` concurrentes a las 03:38, 03:40, 03:45,
  04:09 y 04:19 UTC.
- Un asset servido (`index-B-KXaQtD.js`) no coincide con el build local del
  candidato; framework/rolldown sí coinciden.
- No se revirtió la web: hacerlo sería otro despliegue no autorizado y podría
  chocar con el proceso concurrente.

Este incidente debe resolverse antes de considerar una línea base web definitiva.
No afecta por sí mismo el preflight de Comunicados, que fue de solo lectura.

## 6. Fase 5 — Detención

**No se ejecutó el canary de 20.** No se escribió en D1 remota. No se activó el
Cron. Comunicados sigue pausado.

## 7. Rollback

- `COMUNICADOS_APPROVED_SHA` anterior: `1c563a11153901f762a29b59f95deef6bfeb718a`.
- Rama manual anterior: `1c563a11153901f762a29b59f95deef6bfeb718a`.
- El schedule de la rama predeterminada debe permanecer desactivado; no
  restaurar el Cron anterior.
- No restaurar datos de D1 ni eliminar publicaciones.
- No desplegar la web como parte de este rollback sin una decisión sobre el
  incidente externo.

## 8. Optimización posterior (propuesta, no implementada)

Para evitar 72 corridas en un segundo ciclo sin novedades:

1. Fingerprint por documento: hash del texto completo + versión del extractor.
2. Si el fingerprint no cambió desde el último éxito, marcar el documento como
   sin cambios y no recorrer sus ítems.
3. Reutilizar el resultado del último ciclo por root y por documento.
4. Reducir checkpoints intermedios cuando no hay cambios, manteniendo un
   checkpoint por root y un estado de ciclo.
5. Mantener una prueba independiente de que un cambio real invalida el
   fingerprint y vuelve a procesar solo el documento afectado.
6. No implementar sobre `11d42e5` sin una validación separada.
