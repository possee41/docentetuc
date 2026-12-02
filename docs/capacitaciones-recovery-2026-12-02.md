# Recuperación de Capacitaciones — 02/12/2026

## Resultado

Candidato local para recuperar la visualización de **385 capacitaciones
almacenadas**. La causa fue la selección pública general limitada a 400 filas;
los registros no desaparecieron de D1.

## Base y worktree

| Dato | Valor |
|---|---|
| Referencia productiva solicitada | `b433451bc1055d50bf747a53e3e6f5f2aa7546f6` |
| Rama | `recovery/capacitaciones-20261202` |
| Worktree | `C:\Users\joaquin\AppData\Local\Temp\opencode\docentetuc-capacitaciones-recovery-20261202` |
| Commit de código | `81deb49517c2e857b13e3bec86603e24de9af850` |
| Producción actual | Worker `docentetuc`, versión `310e3867-3eef-4ff3-80f9-6d26b843a581` |

El worktree parte de la referencia indicada y está separado de los demás.

## Causa raíz

`/api/public-app` devolvía 400 publicaciones para toda la app. La query general
mezclaba vacantes, capacitaciones y publicaciones de Junta, ordenadas por fecha
y actualización. En producción, Comunicados recientes llenó el cupo:

| Tipo devuelto por el endpoint | Filas |
|---|---:|
| Información | 19 |
| Vacantes SIME | 35 |
| Junta/Padrones/Comunicados | 346 |
| **Capacitaciones** | **0** |

La sección filtra correctamente `kind=capacitacion`; la UI partía del filtro
“Todas”. El endpoint simplemente no incluía cursos. La causa no fue el filtro
de plataforma, la caché ni una pérdida de publicaciones.

## Estado de las fuentes y D1

Consulta productiva de solo lectura:

| Fuente | Publicaciones | Última actualización observada |
|---|---:|---|
| Capacitación Docente / FDCI | 270 | 01/11/2026 |
| CeNET / INET | 50 | 08/11/2026 |
| INFoD / AulaS-TIC | 65 | 09/11/2026 |
| **Total** | **385** | |

Los registros, enlaces oficiales y metadatos de inscripción permanecen en D1.
`sync_state` marca las tres fuentes `OK`, pero sus últimos éxitos están
desactualizados:

- FDCI: 11/10/2026; la automatización FDCI está deshabilitada.
- CeNET: 09/11/2026.
- INFoD: 09/11/2026.

El workflow `Production daily sources` está habilitado para INFoD/CeNET, pero
sus últimas ejecuciones observadas (30/11, 23:17 y 23:37 UTC) finalizaron con
`DAILY_HALTED_REVIEW_REQUIRED` antes de sincronizar. El éxito de las 22:21 UTC
fue SIME. Este bloqueo de actualización es independiente del fallo de
visualización. No se modificaron ni ejecutaron workflows, no se reanudó el
ledger y no se importaron datos.

## Solución

El commit `81deb49` modifica únicamente la entrega del catálogo público:

- Mantiene intacta `APP_PUBLICATIONS_QUERY` y su uso compartido con IA.
- Conserva las 400 filas de la selección general.
- Añade una consulta separada, acotada a 1.000 filas, para
  `kind=capacitacion`.
- Deduplica por ID cuando una capacitación ya está en la selección general.
- Transporta los mismos campos existentes: enlace oficial, metadata,
  inscripción, modalidad, fechas, cupos, estado y compatibilidad.
- No cambia componentes, filtros ni estilos.

Las fuentes se reconocen mediante la función existente:
`Capacitación Docente` → FDCI, `INFoD / AulaS-TIC` → INFoD y `CeNET / INET` →
CeNET.

## Costo estimado

Medición de solo lectura de los 385 registros:

- JSON serializado de capacitaciones: **1.889.946 bytes**, máximo por fila
  19.035 bytes.
- Payload previo observado: ~2,68 MB.
- Payload candidato estimado: ~4,57 MB.
- Miss de caché: una consulta D1 adicional y ~385 filas.
- Hit de caché: cero consultas D1; TTL existente de 60 segundos.

No se añaden índices, migraciones, tablas, dependencias, cargas ni escrituras.
La query acotada usa `kind='capacitacion'` y `LIMIT 1000`.

## Validación

| Control | Resultado |
|---|---|
| Capacitaciones en payload simulado | **385** (270 FDCI, 50 CeNET, 65 INFoD) |
| IDs repetidos | 0 |
| Filas generales preservadas | Sí |
| Links y metadata | Preservados |
| `lib/*.test.ts` | **604/604** |
| Pruebas focalizadas de Capacitaciones/API/cache | **59/59** |
| TypeScript | 0 errores |
| Build | Correcto |
| `prepare-worker` | Correcto |
| Guard de release | OK, 25 archivos / 34 migraciones |

El build público de producción sigue mostrando cero cursos porque el candidato
no se desplegó. La validación funcional del cambio se realizó con el handler
real contra D1 local representativa.

## Alcance y bloqueos

- Solo se tocaron `lib/public-app.ts`, su nueva prueba y pruebas auxiliares del
  contrato/cache público.
- Sin cambios a SIME, Comunicados, autenticación, PublicSnapshot, Noticias,
  automatizaciones, D1, migraciones ni Durable Objects.
- Sin push ni despliegue; producción permanece en `310e3867…`.
- FDCI/INFoD/CeNET conservan datos pero están stale; la automatización INFoD/
  CeNET sigue bloqueada por `DAILY_HALTED_REVIEW_REQUIRED`. Resolverlo requiere
  una decisión/acción de operación separada; no se desbloqueó aquí.

## Veredicto

**Candidato APTO para revisión e integración controlada de la visualización.**
La sección volverá a listar las 385 capacitaciones almacenadas con sus filtros
existentes al desplegar el candidato. La frescura de fuentes no está resuelta:
los registros mostrarán el estado de sincronización existente. No se despliega
sin autorización explícita.
