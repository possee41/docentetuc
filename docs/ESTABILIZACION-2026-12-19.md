# DocenteTuc 1.3 — Plan maestro de estabilización integral (2026-12-19)

**Alcance:** diagnóstico y correcciones candidatas locales; **sin modificar producción, secretos, cron, datos ni despliegues**. Presupuesto adicional: **USD 0**. SIME continúa exclusivamente en recuperación automática.

## 1. Línea base comprobada

| Elemento | Estado observado |
|---|---|
| Worker web productivo | `docentetuc`, versión `d3df7142-56e5-4562-9e24-d1e38e9282d1` (tag `ae17d2cfa27d8b89712b49886dcf6445a1c8cf6b`, 100 %). Rollback conservado: `66434c5e-72eb-44a5-8429-db033e6733ff` (tag `39be631f…`). |
| News Worker / sources | `ac8c5808-f34a-4331-aa70-cdd981d6b660` / `8b9392d3-7f7c-4be3-9afd-0c9216a2b1c6`. `D1_TURSO_MIGRATION_FREEZE=true`; 14 secretos preservados. |
| Rama remota por defecto | `fix/navigation-community-1.1` @ `3968ba63d83b14cfd73ed68511582e61033f113e` (protegida). `main` no existe en GitHub; el `main` local (`c6db1ad9`) es ancestro del desplegado y está 553 commits atrás. |
| Candidata de estabilización local | Rama `stabilization/estabilizacion-20261219`, basada en `ae17d2cf`; commits locales por etapa, sin fusionar ni desplegar. |
| Evidencia de datos | Respaldo privado verificado `docentetuc-private-prod.db` (SHA-256 `a6fb693d…`, integrity ok, solo lectura) + catálogo público real. **No se usa el respaldo para afirmar la paridad actual de Noticias posterior a la purga.** |
| Navegador real | Microsoft Edge headless vía CDP en escritorio y móvil 390 px: sin errores de consola, sin solicitudes fallidas y sin desborde horizontal en Inicio, Noticias, Capacitaciones, Vacantes y Comunidad. |

## 2. Diagnóstico priorizado

| Prioridad | Problema | Evidencia actual | Causa / impacto | Etapa |
|---|---|---|---|---|
| P0 | SIME sigue pendiente de recuperación | Ledger real: `lastAttemptAt=2026-12-19T14:56:10.697Z`, `lastSuccessAt=2026-12-16T04:15:14.922Z`, `pending=1`, `lastRun.code=DAILY_SOURCE_INCOMPLETE`, `halted=false`; próxima ejecución `2026-12-20T09:07Z`. | Fuente externa; no intervenir. El catálogo conserva los 45 registros activos. | Seguimiento continuo (sin cambios) |
| P1 | Ocho fallos preexistentes de pruebas | `lib`: 7 fallos; `workers`: 1 fallo por fixture `0038_turso_news_outbox_only.sql` inexistente (la migración vigente es `0039`). | Fixtures desactualizados, handles nativos libSQL en Windows, y valores `surface-glass` bajo el umbral de legibilidad. Ocultaban la línea base de calidad. | **Etapa 0 (implementada local)** |
| P1 | Paginación SIME ineficiente | `/api/sime` requiere 26 páginas para 45 activos; 23 páginas vacías; el cliente consulta hasta 4 páginas por clic. | El cursor recorre ~3.000 registros históricos finalizados en JS. | **Etapa 1 (implementada local)** |
| P1 | CeNET degradado sin causa registrada | `https://cenet.inet.edu.ar/mod/page/view.php?id=30493` y raíz responden **HTTP 500** (19/12). Workflow 50505588674: probe `CeNET HTTP 500`, omite importación; ledger sin `lastAttemptAt` nuevo; último éxito 18/12 16:27Z. | Fuente externa caída; la guarda evita escrituras/lease, pero el Centro de Incidencias no recibe el intento ni la causa confirmada. | Etapa 2 (propuesta) |
| P1 | FDCI público sin aperturas y estados almacenados obsoletos | 270 registros FDCI; 0 con apertura futura confirmada; 2 con `normalized_status=ACTIVE` ya vencidos; control FDCI `HALTED`. | UI y regla de visibilidad funcionan, pero faltaba aviso global claro y el contexto de vacío podía atribuir a FDCI filtros vacíos de otras plataformas. | **Etapa 3 (implementada local)**; normalización de estados al reanudar importación (propuesta) |
| P1 | Primera carga del clima lenta | Primera llamada medida 1,4–6,9 s; luego 79–263 ms por memo de 5 min. | Consulta METAR con timeout 6 s y recién después Open-Meteo (4,5 s). | **Etapa 4 (implementada local)** |
| P1 | Catálogo público pesado sin caché | `/api/public-app` ~1,5 MB con `Cache-Control: no-store` y `X-Public-App-Cache: BYPASS`; `/api/public-app/trainings` ~1,86 MB. | `PUBLIC_APP_CACHE_ENABLED=false` en producción (configuración de corte Turso). El caché nativo existe pero está apagado. | Etapa 5 (propuesta, requiere autorización y medición) |
| P2 | Cobertura de Padrones desconocida y endpoint masivo | `/api/boards/padrones`: 4.695 únicos en 94 páginas; `coverage=unknown` en las 4 Juntas. La UI de Padrones usa tarjetas estáticas a Drive. | En modo Turso el checkpoint Juntas se guarda en la base privada; la copia pública consultada por el endpoint no recibe esas filas. El endpoint masivo no es la vía principal de la UI. | Etapa 6 (propuesta) |
| P2 | Paridad de Noticias posterior a purga sin verificación autenticada | `/api/news` devuelve 4 vigentes, página 1 vacía; `sync.lastAttemptAt=lastSuccessfulAt=2026-12-19T16:03:51.080Z`, `status=success`; ledger News generación 334, `pending=0`. El respaldo anterior (51 publicadas) es previo a la purga y no representa el estado actual. | Falta conteo privado/público actual posterior a la purga; requiere sesión/consulta autorizada. | Etapa 7 (protocolo de verificación) |
| P2 | Cobertura autenticada del panel pendiente | `/admin` y APIs Admin sin sesión: 401/404; backend y suites verificados sobre respaldo/catálogo reconstruido. | No hay sesión del propietario en el entorno de auditoría. | Etapa 8 (protocolo listo) |
| P1 | Divergencia de ramas publicadas | Default `3968ba63` y desplegado `ae17d2cf` divergen desde `200533a3` (30/11): 48 commits exclusivos de default y 499 del linaje desplegado. | Un próximo despliegue desde default perdería Admin 3.0/Turso/mejoras publicadas; un merge naíf podría pisar arreglos de workflows/seguridad de default. | Etapa 9 (propuesta de consolidación) |

## 3. Etapas, criterios de aceptación y evidencia

### Etapa 0 — Línea base confiable de pruebas (implementada localmente, commit `9d23d497`)

**Cambios:** fixtures de `recent-comunicados` y `workflow-safety` alineados al contrato vigente; test de esquema del outbox usa `0037` + `0038` + `0039` con hash normalizado LF; tests de migraciones Admin usan `node:sqlite` local para liberar handles en Windows (misma semántica SQLite); variables `surface-glass` del tema base y 1.3 elevadas a alfa ≥ 0,9 y test aplicado a `globals.css` + `docentetuc.css`.

**Aceptación local:** `lib/*.test.ts` **840/840**, `workers/*.test.mjs` **62/62**, `tsc --noEmit` OK, árbol limpio. **Evidencia:** `.wrangler/stabilization-stage0-lib-tests-clean.log`, `.wrangler/stabilization-stage0-workers-tests.log`.

**Antes de desplegar:** revisar visualmente en preview claro/oscuro y móvil/escritorio el leve aumento de opacidad de superficies vidrio.

### Etapa 1 — Paginación SIME sin páginas vacías (implementada localmente, commit `64450c90`)

**Cambios:** la vista activa agrega una preclasificación SQL conservadora: excluye filas con estado estandarizado `CLOSED`/`EXPIRED`/`REMOVED_FROM_SOURCE` cuyo `ends_at` ya venció; los filtros exactos de vigencia, consulta, Junta y carácter siguen ejecutándose en JS. La vista `finalizadas` y el índice `(source, external_id)` se conservan.

**Aceptación local:** fixture con 3.000 históricos estandarizados y 25 activos: el recorrido completo requiere **2 páginas** (20 + 5), **0 páginas vacías**, 25 únicos y `scanned=25`; consulta sin coincidencias termina con `nextCursor=null`; `EXPLAIN QUERY PLAN` usa `idx_publications_source_external`; 17 pruebas SIME OK.

**Aceptación en producción (tras autorización):** recorrer `/api/sime` completo para los 45 activos: 3 páginas (20+20+5), sin páginas vacías, mismos IDs sin duplicados, sin cambios en `sync_state`/ledger SIME. **Evidencia requerida:** log de página/ítems/`scanned`, hash del conjunto de IDs antes/después y muestra de headers. **Rollback:** redeploy de la versión anterior; sin migración.

### Etapa 2 — CeNET: degradación externa verificable y Centro de Incidencias confiable (propuesta)

**Objetivo:** registrar el probe fallido como evento externo verificable sin abrir lease, sin escribir catálogo y sin alterar `lastSuccessAt`/cola. Actualizar la clasificación Admin para mostrar “fuente externa HTTP 500” con hora, distinguiéndolo de un error interno; evitar incidencias duplicadas mientras el estado no cambie. Cuando la fuente responda 200, la corrida normal debe sincronizar y cerrar el incidente.

**Aceptación:** probe HTTP 500 → solo se actualiza evidencia acotada del ledger con CAS/checksum, `pending` intacto, cero escrituras de catálogo; incidente Admin con causa externa y timestamp; al recuperar 200, corrida completa con `sync_status=OK` y catálogo actualizado; sin intervención manual de datos. **Evidencia:** log de workflow, ledger antes/después, correlación de incidente y prueba aislada del CAS. **Riesgo:** modificar ledger requiere ejecutar primero la consolidación de ramas y pruebas Workerd; no se implementó en esta tanda.

**SIME P0 (no es etapa de código):** verificar la corrida automática del `2026-12-20T09:07Z`; éxito solo con `boards 1..4`, `pending=0`, nuevo `lastSuccessAt`, sync OK e integridad del catálogo, sin intervenir la cola.

### Etapa 3 — FDCI: estado público claro (implementada localmente, commit `367b1d6f`)

**Cambios:** `fdciCatalogSummary` separa total FDCI de aperturas futuras confirmadas; aviso visible en Capacitaciones cuando hay registros FDCI pero 0 aperturas futuras; el mensaje de vacío de FDCI solo se usa cuando el filtro activo es FDCI (los filtros vacíos de otras plataformas ya no muestran un mensaje FDCI falso). Se conserva el filtro estricto `isFdciUpcomingOpening`.

**Aceptación local:** pruebas de aperturas vencidas/tentativas/futuras y resumen FDCI OK (29 pruebas focalizadas). **Aceptación en producción:** captura de Capacitaciones con aviso “FDCI: sin próximas aperturas confirmadas”, 0 tarjetas FDCI, 116 tarjetas INFoD/CeNET, sin errores de consola; cuando exista una apertura futura confirmada el aviso desaparece y aparece la tarjeta. **Evidencia:** capturas móvil/escritorio claro/oscuro + respuesta de `/api/public-app/trainings`. Los 2 registros `ACTIVE` vencidos y los retirados se normalizarán al reanudar autorizadamente el importador FDCI; no se editó la base ni se levantó `HALTED`.

### Etapa 4 — Clima: primera carga acotada (implementada localmente, commit `3f7970e7`)

**Cambios:** METAR y modelo se solicitan en paralelo; la observación METAR válida mantiene prioridad aunque el modelo llegue antes; si METAR no responde en 2,5 s se usa el modelo ya en curso y se cancela la solicitud restante; si el modelo no es necesario se cancela. Peor caso acotado a 4,5 s (antes 10,5 s).

**Aceptación local:** 16 pruebas de clima/UI OK; tres lecturas frías reales **186–409 ms** (observación METAR). **Aceptación en producción:** primeras llamadas tras deploy < 2,5 s con modelo disponible, sin errores 503, respuesta con fuente y `observedAt` correctos; memo de 5 min. **Evidencia:** mediciones frías/calientes, logs de errores y headers. **Rollback:** redeploy de versión previa; sin datos.

### Etapa 5 — Rendimiento del catálogo público (propuesta, requiere autorización)

**Trabajo:** validar en Workerd el caché nativo existente (`PUBLIC_APP_CACHE_ENABLED=1`, nueva `PUBLIC_APP_CACHE_VERSION`, TTL 60 s, sin datos privados) mediante canary controlado y medición real; evaluar reducción/paginación del payload de 1,5–1,86 MB. No activar a ciegas ni cambiar el contrato JSON sin medición.

**Aceptación:** MISS→HIT con cuerpo idéntico, `Cache-Control: no-store` al navegador, sin campos privados, TTL real, ahorro medido de lecturas Turso/CPU y rollback inmediato con flag `0`. **Evidencia:** prueba `scripts/public-app-cache-d1.test.mjs`/canary, métricas antes/después, comparación de payload. **Riesgo:** medio (caché por centro de datos y presupuesto Turso); no implementado en esta tanda.

### Etapa 6 — Cobertura de Padrones (propuesta, requiere verificación privada autorizada)

**Trabajo:** confirmar en Turso privado los checkpoints reales; diseñar proyección sanitizada de `juntas_import_checkpoint` hacia Turso público (outbox/trigger o escritura idempotente del gateway) sin exponer `state_json`, leases ni errores internos; hacer que `coverage` refleje OK/PARCIAL/última comprobación real. Evaluar si `/api/boards/padrones` (4.695 filas, 94 páginas) conserva consumidores o debe acotarse/retirarse de la ruta pública; la UI actual usa tarjetas oficiales a Drive.

**Aceptación:** las 4 Juntas muestran cobertura `partial` o `complete` con `lastCheckedAt` real, nunca `unknown` mientras existan checkpoints; una fuente caída se refleja como parcial/degradada; sin datos privados en público; pruebas de proyección y rollback. **Evidencia:** consulta privada de solo lectura, respuesta pública antes/después, prueba de checkpoint sintético. **Riesgo:** alto por tocar proyección entre bases; requiere migración/procedimiento aprobado.

### Etapa 7 — Paridad de Noticias posterior a la purga (verificación pendiente del propietario)

**Trabajo:** en ventana autorizada, obtener conteos privado/público actuales de `news_items` por estado y el conjunto de IDs publicados; confirmar cola outbox 0 y `news_sync_status` exitoso; contrastar con `/api/news` (hoy 4 vigentes, página 1 vacía). Repetir tras la siguiente purga de retención (48 h). No usar el respaldo del 19/12 previo a la purga como estado vigente.

**Aceptación:** conteos e IDs publicados idénticos en privado y público en dos instantes posteriores a purga, sin incidente falso, sin modificar filas manualmente. **Evidencia:** dos capturas JSON fechadas (sin datos personales) + log de purga/retención y outbox. **Riesgo:** solo lectura; no se ejecutó por falta de sesión autorizada.

### Etapa 8 — Protocolo de verificación autenticada (documento listo)

Ver `docs/PROTOCOLO-VERIFICACION-AUTENTICADA-2026-12-19.md`.

**Aceptación:** recorrido completo de secciones públicas y 16 administrativas con sesión del propietario; cada sección marcada Operativa / Parcial / No operativa / Deshabilitada intencionalmente con evidencia redactada; sin secretos ni datos personales en capturas; rollback registrado. **Evidencia:** matriz firmada, capturas sanitizadas, respuestas HTTP/JSON permitidas y registro de acciones.

### Etapa 9 — Consolidación de versiones publicadas y `main` (propuesta; no fusionar sin autorización)

**Hallazgo:** el default remoto `fix/navigation-community-1.1` (`3968ba63`) y el código desplegado (`ae17d2cf`) divergen desde `200533a3` (30/11): default tiene 48 commits exclusivos (automatizaciones, cuotas, TLS Ministerio, fixes Juntas/News/CeNET) y el linaje desplegado tiene 499 commits exclusivos (Admin 3.0, Turso, clima/reloj, SIME, retención, etc.). `main` local es ancestro y está 553 commits atrás; no existe rama remota `main`.

**Trabajo:** congelar despliegues; inventariar commits/archivos exclusivos de ambos lados; crear rama de integración desde el linaje desplegado más reciente y portar selectivamente los 48 commits de default preservando secretos/variables/workflows; ejecutar suites, build y auditoría de workflows; luego actualizar la rama por defecto protegida mediante PR autorizado y definir una rama/base `main` solo si el propietario lo decide; prohibir despliegues desde ramas divergentes.

**Aceptación:** todo commit publicado es ancestro de la rama por defecto; no se pierde ningún cambio exclusivo de default ni del desplegado; árbol limpio; CI completo verde; manifiesto de release y tags coinciden con el commit desplegado; rollback verificado. **Evidencia:** grafo de ancestros, inventario de 48/499, diff de workflows/config, logs de pruebas/build y deployment/tag final. **Riesgo:** alto; no se tocaron ramas ni remotos en esta tanda.

## 4. Secuencia recomendada y puertas

1. **Sin autorización:** mantener SIME en recuperación automática; observar corrida 20/12 y CeNET; no desplegar nada.
2. **Revisión y autorización de Etapas 0–1 y 3–4** (cambios locales ya probados): preview visual, suite completa, build y despliegue controlado con rollback; verificar SIME, FDCI, clima y tests en producción.
3. **Consolidación de ramas (Etapa 9) antes de cualquier cambio de workflows/ledger:** sin ella, Etapa 2 y 6 no deben desplegarse desde default.
4. **Ventana con propietario:** Etapas 7–8, ajustes de variables/caché (Etapa 5), proyección Padrones (Etapa 6) y normalización FDCI.
5. **Observación de 7 días** de automatizaciones, SIME/CeNET/Juntas/News, con Centro de Incidencias confiable, respaldo/rollback comprobados, panel autenticado verificado y presupuesto USD 0.

## 5. Estado final de esta tanda

- Producción: **sin cambios**.
- Commits locales: `9d23d497`, `64450c90`, `367b1d6f`, `3f7970e7` en `stabilization/estabilizacion-20261219`.
- Suites: `lib` 840/840 y `workers` 62/62 tras Etapa 0; verificación final del árbol completo en el informe de entrega.
- Pendientes que requieren autorización/ventana: Etapas 2, 5, 6, 7, 8 y 9; no se modificaron datos, secretos, cron ni despliegues.
