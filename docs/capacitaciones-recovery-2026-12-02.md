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

## Solución inicial y continuación

El commit `81deb49` identificó la omisión de la selección de 400; la primera
propuesta añadía capacitaciones al payload general. La continuación local
reemplaza esa propuesta por carga diferida para no aumentar el inicio de otras
secciones:

- `/api/public-app` conserva su selección general de 400 y sus consumidores,
  incluida IA.
- `/api/public-app/trainings` carga las capacitaciones solo al entrar a esa
  sección. El endpoint usa una consulta y proyecta los mismos campos públicos,
  metadata y enlaces.
- La respuesta se cachea en Cache API por 60 segundos; un HIT no consulta D1.
  La UI mantiene un TTL de cliente de 60 segundos, AbortController y reintento.
- Se combinan por ID las publicaciones del payload inicial y las diferidas,
  sin duplicados. Los filtros existentes (Todas, Próximas, Abiertas, Para mí,
  plataforma, fecha, circuito y compatibilidad) reciben el catálogo combinado.
- En error, la interfaz conserva las publicaciones que ya tenía y muestra un
  aviso con opción de reintento; no presenta un error como catálogo vacío
  confiable.
- La query no limita filas: el límite anterior de 1.000 podía truncar el
  catálogo sin indicarlo. Si se excede el máximo D1 de 50 MB por resultado, la
  ruta falla explícitamente con 503; no devuelve datos parciales. No se
  añadieron índices ni migraciones.

Las fuentes se reconocen mediante la función existente:
`Capacitación Docente` → FDCI, `INFoD / AulaS-TIC` → INFoD y `CeNET / INET` →
CeNET.

## Costo local observado

El fixture Miniflare/workerd devolvió 1.800 capacitaciones sintéticas completas
(1.572.933 bytes JSON), sin truncamiento. En la prueba focalizada, un MISS
ejecutó una consulta D1, reportó 7.200 filas leídas y cero escritas; el HIT
ejecutó cero consultas y leyó/escribió cero filas. Al vencer el TTL o usar una
URL parametrizada se ejecuta nuevamente una consulta. Otra comparación local
de cinco solicitudes generales registró 10 consultas y 114.610 filas leídas
sin caché, frente a 2 consultas y 22.922 filas con MISS + cuatro HIT.

Son cifras del D1 local sintético, no uso ni CPU facturados de Cloudflare. El
tiempo del handler es wall time local y no se presenta como CPU. No se consultó
ni escribió D1 productiva. El payload inicial de otras secciones no incorpora
el catálogo diferido; su transferencia ocurre al abrir Capacitaciones y es
proporcional al catálogo. No se añadieron índices, migraciones, tablas ni
escrituras.

## Validación

| Control | Resultado |
|---|---|
| Catálogo sintético completo | **1.800/1.800**; 1.572.933 bytes JSON |
| Duplicados al combinar | 0 |
| Consultas D1, MISS / HIT | 1 / 0 |
| Filas D1 local, MISS / HIT | 7.200 / 0 leídas; 0 escritas |
| Test endpoint y payload base | 1/1 |
| Tests cache, consulta pública y CPU estructural | 12/12 |
| TypeScript | Aprobado |
| Build integrado | Aprobado |
| Preparación del Worker | Aprobada |
| Suite `lib/*.test.ts` excluyendo guard de release | 603/603 |
| Suite completa | 603 aprobadas; guard de release rechazó el worktree sucio requerido para el candidato |

El build público de producción sigue mostrando cero cursos porque el candidato
no se desplegó. La validación funcional del cambio se realizó con el handler
real contra D1 local representativa.

## Alcance y bloqueos al momento del diagnóstico inicial

- La solución inicial tocaba `lib/public-app.ts` y pruebas del contrato/cache;
  la continuación posterior amplió el alcance solo a la ruta/UI diferida y su
  documentación, detalladas abajo.
- Sin cambios a SIME, Comunicados, autenticación, PublicSnapshot, Noticias,
  automatizaciones, D1, migraciones ni Durable Objects.
- Sin push ni despliegue; producción permanece en `310e3867…`.
- FDCI/INFoD/CeNET conservan datos pero están stale; la automatización INFoD/
  CeNET sigue bloqueada por `DAILY_HALTED_REVIEW_REQUIRED`. Resolverlo requiere
  una decisión/acción de operación separada; no se desbloqueó aquí.

## Veredicto al momento del diagnóstico inicial

La solución inicial era apta para revisión, pero aumentaba el payload general.
La continuación local reemplazó esa aproximación por la carga diferida descrita
abajo. La frescura de fuentes no está resuelta: los registros mostrarán el
estado de sincronización existente. No se despliega sin autorización explícita.

## Continuación local — 2026-12-01

La carga diferida quedó implementada en `app/api/public-app/trainings/route.ts`,
`components/use-training-catalog.ts`, `lib/public-app.ts` y la sección de
Capacitaciones. El build incluye la ruta dedicada en el fast path del Worker.
Las cuatro vistas de la UI usan el arreglo combinado; `Para mí` conserva la
consulta paginada de personalización existente. INFoD y CeNET comparten el
endpoint por `kind=capacitacion`; no se cambiaron sus recolectores ni se hicieron
importaciones.

La automatización diaria no se desbloqueó. `DAILY_HALTED_REVIEW_REQUIRED` es una
protección ante estado persistente `halted` o `inFlight`. El coordinador guarda
la intención antes de enviar una escritura al receptor y detiene el ciclo si
no puede confirmar el acuse; quitar el bloqueo sin reconciliar el estado remoto
podría duplicar u omitir publicaciones. En esta tarea no se consultó el estado
productivo, no se borró/reinició ledger ni se ejecutó workflow. Para reanudar,
hay que cotejar cada `inFlight` con el acuse y el estado del receptor y resolver
la operación de forma idempotente antes de continuar. No se cambió el guard.

Validación final local: `git diff --check`, TypeScript directo, build y
`prepare-worker` aprobaron; endpoint, caché/workerd y CPU estructural aprobaron
(13 pruebas focalizadas en total). El conjunto amplio dio 603/603 al excluir el
guard de publicación, que rechaza el worktree sucio requerido para el
candidato. No hubo medición de CPU nativa ni de cuota Cloudflare. FDCI sigue
desactivado; la visualización queda preparada para publicación posterior,
mientras la frescura depende de resolver el ledger y autorizar la sincronización.

## Conciliación remota de fuentes — 2026-12-02

Se consultaron los branches de estado y D1 mediante lecturas. No se escribieron
ledgers, no se llamaron endpoints POST y no se ejecutaron Actions.

| Fuente | Ledger remoto | Confirmaciones vs. D1 | Último éxito persistido |
|---|---|---|---|
| INFoD | generación 143, `halted=true`, `inFlight=null`, pendiente 0, cola vacía; 64 confirmaciones | 64/64 IDs y hashes coinciden; D1 contiene 65 capacitaciones | 2026-11-09 20:38:16 UTC |
| CeNET | generación 105, `halted=true`, `inFlight=null`, pendiente 0, cola vacía; 44 confirmaciones | 44/44 IDs y hashes coinciden; D1 contiene 50 capacitaciones | 2026-11-09 21:00:13 UTC |

Los 1 registros INFoD y 6 CeNET adicionales de D1 no están en el mapa de
confirmaciones; se preservan. La recepción usa upsert por ID y solo escribe si
cambia el hash o se restaura un registro removido, así que una futura
reconciliación puede reobservarlos sin duplicar filas.

La historia de ambos ledgers ubica la transición a `halted=true` en el 10/11,
justo después de los runs 42867167827 (INFoD) y 42872232236 (CeNET), que
terminaron con `DAILY_GATE_CLOSE_FAILED`. Antes de esa transición ya tenían
`inFlight=null`, cola vacía, cero pendientes y los mismos mapas de hashes que
antes de esos runs. El código registra `inFlight` antes de cada POST al
receptor; por ello no hay evidencia de un POST de sincronización ambiguo en
esos ciclos. La causa original anterior al fallo de cierre no quedó en Actions:
el `finally` sustituye el error previo por `DAILY_GATE_CLOSE_FAILED`. Los runs
posteriores terminan en `DAILY_HALTED_REVIEW_REQUIRED` antes de abrir el gate.

En D1, `import_gateway_identity` coincidió con `docentetuc-db` y su UUID
autorizado. `import_gate_lease` no tenía fila activa en la lectura. El estado
de sincronización sigue `OK` por el último éxito antiguo: INFoD 64, CeNET 44 y
FDCI 244 en `sync_state`; las publicaciones visibles en D1 son 65, 50 y 270,
respectivamente. FDCI conserva 270 publicaciones y último éxito el 11/10.

El repositorio informa `FDCI_WORKFLOW_ENABLED=false` y
`FDCI_AUTOMATION_ENABLED=false`; además, el cron FDCI está comentado. Por eso
no hay recolección diaria FDCI habilitada. La vía de importación FDCI separada
requiere un dispatch explícito y sus gates propios.

La reparación idempotente preparada es acotada por fuente: conservar todos los
mapas y colas; después de una autorización operativa separada, mover cada
ledger limpio exactamente una generación por CAS, cambiando solo `halted` a
false; permitir una ejecución de fuente y validar el acuse por ID/hash. No
reanudar juntos INFoD y CeNET ni cambiar flags de Actions en esta tarea: dado
que sus schedules están configurados como activos, limpiar el halt provocaría
la siguiente sincronización programada. La autorización actual fue de lectura,
así que los ledgers permanecen detenidos y la frescura aún no se recuperó.
