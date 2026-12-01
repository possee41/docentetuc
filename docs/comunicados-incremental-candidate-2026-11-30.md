# Candidato aislado de Comunicados — 30/11/2026

**Veredicto: NO APTO para despliegue controlado.** El código de conciliación está
probado, pero la sincronización completa se bloquea con avisos que superan el
límite de tamaño del importador y el workflow manual no queda habilitado con la
variable actual.

> **Superado:** los bloqueos de esta etapa se resolvieron en
> `docs/comunicados-incremental-resolution-2026-12-01.md` con el candidato
> `a637afe6e6fd502a68b74f1da131c5871b0a6869`.

## 1. Base y worktree

| Dato | Valor |
|---|---|
| Base obligatoria | `3b554900e2289d20804b2d193f2438994f2ade78` |
| Etiqueta | `production-web-2026-11-30` |
| Versión productiva | `d3afb2c1-a22e-436b-817c-9914a44157a4` |
| Rama candidata | `candidate/comunicados-incremental-20261130` |
| Worktree | `C:\Users\joaquin\Documents\Codex\DocenteTuc-comunicados-candidate` |
| Commit de código | `93ad98f3f45c3a36915f01aa3f61c17b6f9626c3` |

El worktree se creó desde el commit productivo exacto. No se modificó ningún
otro worktree, no se hizo push y no se desplegó.

## 2. Commits revisados

- `476b5fcd657b70f18b7e2da54ee031128c0d3a8d`: parte de una base anterior
  (`6fe7d9a`); agrega huella de texto estable y conciliación por
  `sourceRootId` + resumen/huella.
- `b15c2c00b1a29084d132f9ba5408eda38b9517fa`: parte de `46a8069`, ancestro de
  la base consolidada; adapta el cambio a la implementación avanzada de
  `lib/junta-notices.ts`. Su parche mínimo guardaba una huella idéntica a
  `bodyHash` y no la usaba para reconciliar cambios de fecha.

Se incorporó selectivamente la intención de ambos, sin fusionar ramas:

- huella estable con fechas/horas normalizadas;
- conservación de ID cuando cambia solo la fecha;
- conciliación de filas históricas sin `noticeKey`;
- error ante coincidencias ambiguas;
- compatibilidad con las coincidencias existentes por `noticeKey`, mismo texto
  y filas legacy sin fecha.

## 3. Archivos modificados

| Archivo | Cambio |
|---|---|
| `lib/junta-notices.ts` | Huella estable y conciliación segura |
| `lib/official-publication.ts` | Campo opcional `textFingerprint` |
| `lib/junta-notices.test.ts` | Pruebas de fecha, legacy y ambigüedad |
| `scripts/comunicados-production.test.mjs` | Prueba local de dos ciclos |
| `.github/workflows/comunicados-daily-production.yml` | Horario comentado para dejarlo inerte |

No se tocó interfaz, SIME, PublicSnapshot, Noticias, Padrones, Capacitaciones ni
IA. `official-publication.ts` solo agrega un campo opcional de metadata; no
cambia comportamiento existente.

## 4. Extracción viva

Consulta de solo lectura a los siete documentos oficiales de Comunicados:

| Métrica | Resultado |
|---|---:|
| Avisos extraídos | **793** |
| Con fecha | 789 |
| Sin fecha | 4 |
| IDs únicos | 793 |
| Huellas `textFingerprint` | 793 |
| Dentro de límites del importador | 657 |
| Rechazados por resumen > 8.000 caracteres | **136** |
| Rechazados por metadata/payload | 0 |

Los 136 avisos sobredimensionados son, en su mayoría, listados semanales de
designaciones de `com-secundaria` y `com-superior-nivel`. `applyItems` lanza
`JUNTAS_ITEM_TOO_LARGE` antes de enviarlos y el checkpoint queda `PARTIAL`, por
lo que el ciclo no puede completarse.

No se reprodujeron los 566 avisos indicados: las fuentes vivas entregan 793
filas. La diferencia es deriva de las fuentes oficiales; el código no impone 566.
Con el límite actual, solo 657 son procesables.

## 5. Simulación por checkpoints

Se ejecutó el coordinador real contra las fuentes oficiales, con SQLite en
memoria y un receptor local. No hubo escrituras remotas.

- Primer ciclo: 14 creados, 14 solicitudes, 3 fallos.
- Ciclos siguientes: 5–6 creados por ciclo, 5–6 fallos.
- Fallos observados: `JUNTAS_ITEM_TOO_LARGE` en `com-secundaria` y
  `com-superior-nivel`; `JUNTAS_REQUEST_BUDGET_EXHAUSTED` en `com-superior`.
- Los checkpoints quedan `PARTIAL`; la sincronización completa no termina.

La prueba local de dos ciclos con 25 avisos sintéticos sí completa:

- 25 avisos + 1 contenedor raíz = 26 filas;
- segundo ciclo: `created=0`, `updated=0`, `unchanged=26`;
- 26 filas antes y después, IDs idénticos.

## 6. Idempotencia de la extracción viva

Con la semántica real del query previo (resumen vacío cuando existe `bodyHash`):

- 793/793 IDs conservados en la reextracción;
- 0 duplicados;
- 793/793 con huella estable;
- 0 discrepancias.

También se probó una corrección de fecha: el ID se conserva y la huella no
cambia. Una coincidencia ambigua lanza `JUNTAS_NOTICE_LEGACY_AMBIGUOUS` en vez de
mezclar registros.

## 7. Pruebas

| Control | Resultado |
|---|---|
| `lib/*.test.ts` | **605/605** |
| Suites relevantes de Comunicados/Juntas | **15/15** |
| `tsc --noEmit` | 0 |
| Build + `prepare-worker` | 0 |
| Guard de release | OK (30 archivos, 1.671.162 bytes, 34 migraciones) |
| `juntas-production-integration.test.mjs` | 10/12; 2 fallos por base histórica `5e04fa6`, ajenos a este candidato |

Los 11 fallos iniciales de `lib` fueron por falta de `node_modules` en el
worktree nuevo; con el enlace temporal al worktree principal pasaron 605/605.

## 8. Consumo estimado para Cloudflare Free

Prueba sintética de 26 filas (25 avisos + contenedor):

| Métrica | Total |
|---|---:|
| Consultas D1 | 178 |
| Filas leídas | 358 |
| Filas escritas | 67 |

Extrapolación lineal:

| Escenario | Consultas | Filas leídas | Filas escritas | Ciclos a 20 escrituras |
|---|---:|---:|---:|---:|
| 566 avisos | ~3.880 | ~7.800 | ~1.460 | ~29 |
| 793 avisos | ~5.430 | ~10.920 | ~2.050 | ~40 |

Cada ejecución del workflow está limitada a 25 solicitudes de fuente y 20
escrituras de publicación. El consumo D1 y de solicitudes del Worker queda muy
por debajo de las cuotas Free (100.000 solicitudes/día, 100.000 escrituras/día,
5 millones de lecturas/día). El parseo ocurre en GitHub Actions; el Worker solo
atiende el receptor y el gateway.

## 9. Workflow

Estado comprobado en GitHub:

- `COMUNICADOS_DAILY_ENABLED=true`.
- `COMUNICADOS_APPROVED_SHA=1c563a11153901f762a29b59f95deef6bfeb718a`.
- La rama `release/comunicados-automaticos-20261127` existe en ese SHA.

El candidato comenta el `schedule`, por lo que el cron queda inerte. Sin embargo,
el `workflow_dispatch` exige `vars.COMUNICADOS_DAILY_ENABLED != 'true'`; con la
variable actual en `true`, **la ejecución manual queda bloqueada**. Para una
futura ejecución manual limitada hace falta una decisión autorizada: poner la
variable en `false` o ajustar el gate del workflow en un cambio separado. No se
modificó ninguna variable ni se activó ningún Cron.

## 10. Procedimiento futuro y rollback

No desplegar este candidato. Antes de reintentar:

1. Resolver los avisos sobredimensionados (truncar de forma explícita, dividir o
   excluir con criterio documentado) sin perder el texto completo de la fuente.
2. Reconciliar el objetivo de 566 con las 793 filas vivas y definir el universo
   exacto a importar.
3. Alinear el gate manual del workflow con la variable de habilitación.
4. Repetir extracción, dos ciclos, pruebas, build, `prepare-worker` y guard con
   `HEAD = SHA autorizado = SHA de deploy`.
5. Ejecutar una prueba manual limitada con un SHA aprobado y verificar
   checkpoints, IDs y ausencia de duplicados.

Rollback de referencia: volver al commit `3b55490` y a la versión
`d3afb2c1-a22e-436b-817c-9914a44157a4`; no restaurar D1 ni aplicar migraciones.

## 11. Restricciones respetadas

- Sin despliegue.
- Sin push.
- Sin escrituras en D1 remota.
- Sin migraciones.
- Sin cambios en Durable Objects.
- Sin activar automatizaciones ni Cron.
- Sin reactivar Noticias.
- Sin cambios de plan de Cloudflare.
- Sin alterar otros worktrees.
- Sin cambios de interfaz ni funcionalidades nuevas.
