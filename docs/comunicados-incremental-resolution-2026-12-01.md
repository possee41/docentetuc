# Resolución de bloqueos de Comunicados — 01/12/2026

**Estado: candidato técnico local listo. Sin despliegue, sin push y sin cambios
remotos.** La primera ejecución manual productiva queda condicionada a la
autorización de activación descrita al final.

## 1. Base y candidato

| Dato | Valor |
|---|---|
| Base productiva | `3b554900e2289d20804b2d193f2438994f2ade78` |
| Etiqueta productiva | `production-web-2026-11-30` |
| Versión web | `d3afb2c1-a22e-436b-817c-9914a44157a4` |
| Rama | `candidate/comunicados-incremental-20261130` |
| Worktree | `C:\Users\joaquin\Documents\Codex\DocenteTuc-comunicados-candidate` |
| Candidato anterior | `93ad98f3f45c3a36915f01aa3f61c17b6f9626c3` |
| **Nuevo candidato** | **`a637afe6e6fd502a68b74f1da131c5871b0a6869`** |

## 2. Diff respecto de producción

```text
.github/workflows/comunicados-daily-production.yml
lib/junta-notices.ts
lib/junta-notices.test.ts
lib/official-publication.ts
lib/public-source-import.ts
lib/public-source-import.test.ts
lib/notice-summary.ts                 (nuevo)
lib/notice-summary.test.ts            (nuevo)
scripts/comunicados-production.mjs
scripts/comunicados-production.test.mjs
scripts/juntas-maintenance.mjs
docs/comunicados-incremental-resolution-2026-12-01.md (nuevo)
```

No se modificó interfaz, SIME, Padrones, PublicSnapshot, Noticias,
Capacitaciones, IA, Durable Objects, migraciones ni configuración de Cloudflare.

## 3. Corrección `5b11723` conservada

Se incorporó la exclusión de contenedores del emparejamiento legacy:

```ts
const legacyNotices = previous.filter(x =>
  !x.id.startsWith("padrones:") && officialMetadata(x)?.entity !== "reference");
const legacyUndated = published ? legacyNotices.filter(x => !x.sourcePublishedAt && ...) : [];
```

Prueba con las 48 filas productivas y la captura fija:

| Extractor | Avisos | Errores `JUNTAS_NOTICE_LEGACY_AMBIGUOUS` |
|---|---:|---:|
| `93ad98f3` sin `5b11723` | 436 | 2 (`com-primaria`, `com-tecnica`) |
| Nuevo `a637afe` | 793 | 0 |

- 0 IDs de contenedor emitidos como avisos.
- 0 referencias contenedor confundidas con avisos.
- Los 48 IDs históricos se conservaron en el circuito completo.
- Los 4 contenedores siguen presentes como contenedores.

## 4. Captura fija

Captura única: `2026-12-01T01:07:22.828Z`.

| Documento | Rol | Bytes | SHA-256 | Avisos |
|---|---|---:|---|---:|
| `com-primaria` | principal | 195.808 | `06b0cf8516eed530be43b67a91a2e21ddb3dd3acfd926a141da54fa24b1d7139` | 240 |
| `com-secundaria` | principal | 1.173.953 | `23d57877ef1ab672880dabd8f540600b4d6978bf6a3dce7711b682a0594797d2` | 80 |
| `com-tecnica` | principal | 577.031 | `5fef3b9279ae865cb0ac67dc1e93cd67013163cafe93cb0501a38061ff33f46d` | 117 |
| `com-superior` | principal | 105.331 | `6b9e6467031ba5046065ad2b22216a44ed544db074c47c70340aaa6347d24e2b` | 34 |
| `com-superior-nivel` | enlazada | 903.390 | `2505b317571cf049e4a9ca6acdbfa5bec09c38f3e1d401cad8952b8345326c47` | 117 |
| `com-superior-artistica` | enlazada | 191.607 | `4abcf64a7081827756c51d7b1ebee1513e58cae6f27d4a31b42c26a90b7a9993` | 62 |
| `com-superior-especial` | enlazada | 881.034 | `f0abfc1157e77fa73f5cb0a3c5a1e11abd18e6f03deb0465ef5faba50378b87a` | 143 |

Totales: **471 avisos en los cuatro documentos principales + 322 en las tres
bitácoras enlazadas = 793**. Los 4 contenedores raíz no se cuentan como avisos.
Hay 4 avisos sin fecha y 793 IDs únicos.

### 471, 566 y 793

- **471** = cuatro documentos principales.
- **793** = cuatro documentos + tres bitácoras enlazadas.
- **566** no corresponde a ninguna combinación de los siete documentos de esta
  captura. Es una cifra histórica o de otro recorte; no se impone.
- La diferencia 471 → 793 es de alcance de fuentes, no de segmentación.
- No hay ningún subconjunto de los siete documentos que sume 566.

## 5. Comparación de extractores sobre la misma captura

| Extractor | Total | Sin fecha | >8.000 | IDs únicos | Categorías |
|---|---:|---:|---:|---:|---|
| `3b55490` productivo | 793 | 4 | 136 | 793 | 363 comunicados, 115 clasificación, 53 llamados, 262 actos |
| `5b11723` | 793 | 4 | 136 | 793 | idénticas |
| `93ad98f3` | 793 | 4 | 136 | 793 | idénticas |
| Nuevo `a637afe` | 793 | 4 | 136 | 793 | idénticas |

La segmentación es idéntica entre los cuatro. Las diferencias observadas antes
provienen del universo de documentos y de la deriva de las fuentes, no de un
cambio del extractor.

### Inspección de los 136 sobredimensionados

- 0 bloques contienen más de una línea de encabezado exacta `COMUNICADO`.
- Los 12 casos con la palabra `COMUNICADO` dentro del texto son menciones
  inline, no avisos agrupados.
- Son avisos individuales extensos (listados semanales de designaciones), no
  errores de segmentación.
- El máximo observado es 56.542 caracteres.

## 6. Normalización determinista del resumen

`lib/notice-summary.ts`:

- Límite de campo: 8.000 unidades UTF-16.
- Margen de seguridad para resúmenes abreviados: 7.900.
- Si el original mide 7.999 u 8.000, queda intacto.
- Si supera 8.000, conserva inicio y final, corta en párrafo/espacio y agrega:
  «Contenido abreviado. Consultá el documento oficial para acceder a la
  información completa».
- No divide avisos, no descarta avisos, no usa IA y no inventa datos.
- `noticeKey`, `textFingerprint` y `contentHash` se calculan sobre el texto
  original completo antes de abreviar.
- El resumen abreviado es determinista y no rompe pares sustitutos Unicode.

Resultado en el circuito: **136 resúmenes normalizados**, máximo almacenado
**7.999**, cero rechazos por tamaño.

Pruebas añadidas: 7.999/8.000/8.001, 250.000 caracteres, emojis, párrafos,
datos relevantes al final, fechas, enlaces, huellas estables, conciliación
legacy, reextracción idéntica y cambio real de contenido.

## 7. Circuito real completo

Se usó:

- `runComunicadosProduction` real.
- Gateway receptor real (`workers/source-import-gateway.mjs`).
- D1 local con el esquema productivo.
- 48 filas productivas exportadas antes de la corrida de las 00:02 UTC.
- Captura fija de los siete documentos.
- `maxRequests: 25`, `maxPublicationWrites: 20`.

Semilla: 48 filas, digest
`5f1e93157b37f19bed62402d67051b4d47285afb1538258915793df01511618e`.
Incluye 4 contenedores, 44 avisos con fecha y 4 filas sin fecha.

### Primer ciclo

| Métrica | Resultado |
|---|---:|
| Publicaciones finales | 797 |
| IDs únicos | 797 |
| Creadas | 749 |
| Actualizadas | 48 |
| Sin cambios | 0 |
| Fallos | 0 |
| Rechazos por tamaño | 0 |
| Eliminaciones | 0 |
| Duplicados nuevos | 0 |
| IDs de las 48 filas presentes | 48/48 |
| Contenedores conservados | 4 |
| Resúmenes normalizados | 136 |
| Checkpoints | 7/7 OK |
| `sync_state` Comunicados | OK |

### Segundo ciclo completo

| Métrica | Resultado |
|---|---:|
| Publicaciones | 797 |
| IDs idénticos | Sí |
| Creadas | 0 |
| Actualizadas | 0 |
| Sin cambios | 797 |
| Escrituras en `publications` | 0 |
| Checkpoints | 7/7 OK |
| `sync_state` Comunicados | OK |

### Corridas necesarias

- Primer ciclo: **72 corridas** de mantenimiento, cada una limitada a 20
  escrituras.
- Segundo ciclo: **72 corridas**.
- Total de la simulación: **144 corridas**.
- Una primera corrida manual productiva procesará como máximo 20 escrituras y
  dejará checkpoints parciales; el ciclo completo requiere reanudaciones
  sucesivas.

## 8. Consumo acumulado

| Métrica | Total |
|---|---:|
| Consultas D1 | 44.990 |
| Filas leídas | 200.938 |
| Filas escritas | 5.350 |
| Escrituras de `publications` | 797 |
| Escrituras de checkpoints | 4.261 |
| Escrituras de `sync_state` | 4 |
| Escrituras de auditoría (`juntas_import_applied`) | 0 |
| Otras escrituras de control | 288 |
| Llamadas a fuentes | 590 |
| Llamadas al gateway | 14.779 |
| Recepciones de importación | 1.594 |
| Bytes de fuentes transferidos en la simulación | 357.303.406 |
| Bytes de payload al receptor | 10.027.622 |
| Duración local | 227,6 s |
| CPU local Node | 241,5 s |

La simulación releyó la captura en cada corrida. En producción, cada corrida
descarga como máximo los siete documentos (~4,03 MB) con un máximo de 25
solicitudes; el consumo D1 y de Worker sigue muy por debajo de Free.

Índices: no se agregaron índices. Las búsquedas usan
`idx_publications_source_external` y la clave primaria; los 797 upserts
actualizan los índices existentes. El `ORDER BY` del checkpoint usa un B-tree
temporal.

## 9. Workflow manual

### Cambios locales

- `schedule` sigue comentado.
- La ejecución manual ya no depende de
  `COMUNICADOS_DAILY_ENABLED != 'true'`.
- Requiere `workflow_dispatch`, rama
  `release/comunicados-automaticos-20261127`, `inputs.approved_sha` igual a
  `COMUNICADOS_APPROVED_SHA`, entorno `juntas-production`, concurrencia
  `daily-production-source-writes` y `GITHUB_RUN_ATTEMPT == 1`.
- `--preflight-only` valida configuración e identidad sin abrir concesión ni
  escribir.
- El límite de 20 escrituras sigue fijo en `runComunicadosProduction`.
- El gateway exige origen, secreto, identidad D1 y lease vigente.
- El coordinador distingue agotamiento de presupuesto de error permanente y
  reanuda desde el checkpoint confirmado.

### Estado remoto observado

- Rama predeterminada: `fix/navigation-community-1.1`.
- Workflow efectivo: ID `432510556`, estado `active`.
- Archivo en la rama predeterminada SHA
  `d739eb20a40fea213b330eb93e363d165666a209` (4.029 bytes), con `schedule`
  activo.
- `COMUNICADOS_DAILY_ENABLED=true`.
- `COMUNICADOS_APPROVED_SHA=1c563a11153901f762a29b59f95deef6bfeb718a`.
- La rama `release/comunicados-automaticos-20261127` existe en ese SHA.
- Evidencia de actividad: 3 filas nuevas creadas el 01/12/2026 a las
  00:02–00:03 UTC; la exportación pasó de 48 a 51 filas.

Por lo tanto, **comentar el schedule en la rama local no desactiva el Cron
remoto**. La activación productiva requiere una acción autorizada sobre la rama
predeterminada y las variables.

## 10. Pruebas

| Control | Resultado |
|---|---|
| `lib/*.test.ts` | **612/612** |
| Suites de Comunicados/Juntas | **18/18** |
| `tsc --noEmit` | 0 |
| Build + `prepare-worker` | 0 |
| Guard de release | OK: 30 archivos, 1.671.449 bytes, 34 migraciones |
| Integración `juntas-production-integration.test.mjs` | 10/12 |

Los dos fallos de integración se reprodujeron idénticamente en:

- base productiva `3b55490`: 10/12;
- candidato anterior `93ad98f3`: 10/12;
- nuevo candidato `a637afe`: 10/12.

Fallos:

1. `lib/board-view.ts` comparado contra la base histórica `5e04fa6`.
2. `.env.example` fuera del conjunto permitido de esa misma base histórica.

Son preexistentes y no afectan el circuito de Comunicados. No se modificaron
módulos ajenos para forzar la suite verde.

## 11. Activación y rollback

No ejecutar todavía. Para la primera corrida manual productiva limitada a 20
escrituras se requiere autorización expresa para:

1. Publicar/mergear `a637afe` en la rama de release autorizada.
2. Actualizar `COMUNICADOS_APPROVED_SHA` al SHA publicado.
3. Desactivar el `schedule` en la rama predeterminada (o dejar
   `COMUNICADOS_DAILY_ENABLED=false` y el workflow sin schedule).
4. Ejecutar `workflow_dispatch` con el SHA aprobado, en la rama y entorno
   permitidos.
5. Verificar: máximo 20 escrituras, 0 fallos, checkpoints parciales o completos,
   `sync_state` sin éxito prematuro, 48 históricos conservados y 0 duplicados.
6. Repetir corridas autorizadas hasta completar el ciclo; no aumentar el límite
   de 20 por corrida.

Rollback:

- Restaurar `COMUNICADOS_APPROVED_SHA=1c563a11153901f762a29b59f95deef6bfeb718a`.
- Restaurar el workflow anterior en la rama correspondiente.
- La web sigue en `3b55490` / `d3afb2c1-a22e-436b-817c-9914a44157a4`.
- No restaurar D1, no borrar publicaciones y no aplicar migraciones.

## 12. Veredicto

**APTO técnico local para la primera ejecución manual limitada a 20 escrituras**,
condicionado a las autorizaciones de activación del punto 11. No es ejecutable
en producción todavía porque el workflow remoto sigue activo con la lógica
anterior y el candidato no fue publicado.
