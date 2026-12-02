# Optimización de cuota para Comunicados — 02/12/2026

> **Actualización final 02/12/2026 00:35 UTC:** la optimización fue publicada y
> medida en producción. Ver `docs/comunicados-optimization-production-2026-12-02.md`.
> Las secciones siguientes conservan la investigación previa a la publicación.

**Estado histórico de la investigación: candidato local preparado.**
La importación histórica está completa; la automatización diaria sigue
desactivada.

## Resumen de conciliación productiva

Consulta de solo lectura a Wrangler, 02/12/2026 00:14 UTC (01/12 ART):

- Worker `docentetuc`; versión `310e3867-3eef-4ff3-80f9-6d26b843a581` al
  **100%**, sin otra versión con tráfico. Cloudflare informa `Source: Unknown`
  (`version_upload`), por lo que el proveedor no acredita por sí mismo el SHA de
  Git. El SHA informado (`b433451…`) coincide con la cabeza de
  `origin/release/production-consolidated-20261130` en el checkout disponible.
- Binding D1 `docentetuc-db`, ID `baaf5886-0123-4948-96da-aa7106424549`.
  Variables efectivas observadas: `LEGACY_SYNC_PAUSED=true`,
  `PUSH_DISPATCH_MODE=disabled`, IA web deshabilitada. Hay handler `scheduled`,
  pero esta consulta no muestra sus triggers.
- La versión no tiene binding `PUBLIC_SNAPSHOT` ni variable
  `PUBLIC_SNAPSHOT_ENABLED`. El config local antiguo no representa la versión
  activa.
- El checkout `DocenteTuc-news-isolation` de la rama release está cinco commits
  detrás del tracking remoto; `DocenteTuc-prod-general-access` apunta a
  `b433451…` pero tiene cambios locales. El checkout raíz `DocenteTuc` tampoco
  es un release limpio. El candidato elegido es
  `candidate/comunicados-incremental-20261130` en `842a9b6`; no está publicado.
- `origin/HEAD` local apunta a `fix/navigation-community-1.1` (`7684c58`), cuyo
  YAML deja comentado el `schedule` de Comunicados. Noticias conserva un
  `schedule` condicionado por variables productivas. `gh auth` está inválido y
  no permitió verificar el estado, las variables ni las ejecuciones actuales de
  GitHub Actions; la desactivación productiva se toma de la evidencia operativa
  previa, no de una lectura remota actual.

Hay múltiples worktrees y ramas históricas duplicadas. No se eliminaron ni
alteraron, y no se ejecutaron candidatos contra producción.

## 1. Diagnóstico de la cuota

La cuota Free de D1 es **diaria y se reinicia a las 00:00 UTC**. No es una
ventana móvil de 24 horas. Al superar las 5.000.000 de filas leídas, D1 bloquea
consultas hasta el reinicio.

Analytics final del 01/12/2026 UTC:

| Métrica | Valor |
|---|---:|
| Filas D1 leídas | **5.831.126** |
| Límite Free | 5.000.000 |
| Exceso | **831.126 (16,6%)** |
| Filas D1 escritas | 13.193 / 100.000 |
| Consultas D1 | 24.092 |
| Almacenamiento | 30.507.008 B (~29,1 MiB) / 5 GB |

El informe anterior registró 5.681.170; analytics terminó de consolidar
5.831.126.

### Consultas D1 observadas en Cloudflare Insights

`wrangler d1 insights docentetuc-db --time-period 1d --sort-by reads --limit 20 --json`
identificó estas firmas en la ventana móvil de 24 horas consultada el 02/12 UTC:

| Firma / responsable | Ejecuciones | Filas leídas | Promedio | Duración D1 acumulada |
|---|---:|---:|---:|---:|
| `noticePrior` con `id LIKE 'notice:'` (receptor de Juntas) | 626 | **3.303.070** | 5.276 | 7,74 s |
| Verificación de estado con varios `COUNT(*)` (runner de Comunicados) | 101 | **1.567.720** | 15.521 | 1,01 s |
| Lote público de 400 publicaciones | 20 | 241.834 | 12.091 | 2,40 s |

Las dos primeras firmas explican **4.870.790 lecturas observadas**; la consulta
de `noticePrior` sola representa el 56,7% del total diario informado. La tercera
firma coincide con el catálogo público, pero Insights no enlaza cada query con
una ruta HTTP. Las duraciones son tiempo de D1, no CPU del Worker. La atribución
por ejecución se confirma con el SQL del gateway/runner y la ventana de las 77
corridas; no se presenta como etiqueta nativa de Worker.

La firma de varios `COUNT(*)` no aparece en el código de runner/gateway de los
checkouts examinados; corresponde a consultas de auditoría/conciliación
ejecutadas repetidamente durante la importación. Se deben evitar lecturas
completas repetidas para verificar cada lote. El lote público es una consulta
distinta; Insights no da atribución de CPU por ruta.

### Atribución por hora

| Ventana | Lecturas D1 | % del día | Requests receptor | Requests web |
|---|---:|---:|---:|---:|
| 18:00–20:59 UTC (importación) | **5.178.334** | **88,8%** | 7.270 | 254 |
| Resto del día | 652.792 | 11,2% | 156 | ~1.020 |
| Total | 5.831.126 | 100% | 7.426 | 1.274 |

La importación histórica explica **5,18 M de las 5,83 M lecturas**. La web y el
resto de las fuentes no explican el exceso.

### Impacto observado

Antes del reinicio UTC, `/` y `/api/news` respondían 200, pero
`/api/public-app` devolvía **503** por la cuota D1 agotada. Después de las 00:00
UTC, `/api/public-app` volvió a **200**; la guarda de cuota marcó **0 filas
leídas** para el nuevo día. El incidente fue de cuota, no de datos ni de
despliegue.

El 01/12 UTC hubo 7.426 solicitudes al receptor y 1.274 al Worker web. No hubo
errores web/receptor reportados; CPU p99 fue 7,608 ms en receptor y 72,140 ms en
web. El p99 web supera el límite Free de 10 ms y deja riesgo de indisponibilidad,
aunque la muestra posterior al último despliegue no registró 1102.

## 2. Operación responsable

La consulta dominante era `noticePrior` del runner/gateway:

```sql
SELECT id, noticeKey, summary, source_published_at
FROM publications
WHERE source='Padrones y Comunicados'
  AND id LIKE 'notice:' || ? || ':%'
ORDER BY source_published_at DESC, id
LIMIT 1000
```

Plan anterior:

- `SEARCH publications USING INDEX idx_publications_source_external (source=?)`
- filtro `LIKE` sobre todas las filas del source;
- `TEMP B-TREE` para ordenar.

Cada pasada por raíz podía escanear todo el source (~5.539 filas). Repetida en
7 raíces durante 77 corridas históricas, explica el orden de millones.

## 3. Optimización aplicada al candidato

Se reemplazó el `LIKE` por un rango léxico indexado:

```sql
WHERE source='Padrones y Comunicados'
  AND id >= 'notice:' || ?1 || ':'
  AND id <  'notice:' || ?1 || ';'
```

Plan nuevo:

- `SEARCH publications USING INDEX idx_publications_source_id (source=? AND id>? AND id<?)`
- solo recorre las filas de la raíz, no todo el source;
- conserva el `ORDER BY` y el límite de 1.000.

La optimización se aplicó en:

- `scripts/import-juntas-checkpoint.mjs`;
- `workers/juntas-checkpoint-gateway.mjs` (operación `noticePrior`).

El contrato externo no cambia: el gateway sigue recibiendo `op: noticePrior` y
un argumento de raíz.

### Verificación local

- Test de consulta: usa `id >=`, no `id LIKE`.
- Test de reextracción sin cambios después de vencer `refreshAfterMs` (25 h):
  - 1 solicitud de documento;
  - 0 intentos de publicación;
  - 0 consultas `noticePrior`;
  - sin altas ni actualizaciones.
- Test de cambio real después de la ventana:
  - detecta el hash distinto;
  - consulta el prior;
  - aplica el aviso nuevo;
  - usa el rango indexado.

## 4. Coste esperado

### Día sin novedades

Con las siete raíces completas y el `lastDocHash` vigente:

- 7 descargas de documento (una por raíz) cuando vence `refreshAfterMs`;
- 0 consultas de `noticePrior` si el hash no cambió;
- 0 intentos de publicación;
- solo lecturas/escrituras de checkpoint y `sync_state`.

Estimación, aún no medida en producción: **< 10.000 filas D1 leídas/día** para
Comunicados y pocas decenas de escrituras. El presupuesto compartido de web y
otros importadores debe sumarse por separado.

### Día con un cambio real

- Se detecta el hash distinto de la raíz afectada.
- Se consulta el prior solo de esa raíz: como máximo ~240 filas en el caso
  mayor (`com-primaria`), no 5.539.
- Se aplican hasta 20 publicaciones.
- Estimación, aún no medida en producción: **< 1.000–2.000 lecturas D1** y
  ≤ 20 escrituras de publicación, más checkpoints.

### Carga histórica

La carga completa consumió 5,18 M porque repitió consultas de prior sobre todo
el source en 77 corridas. Esa carga **no debe repetirse**. Con el rango indexado,
una reconstrucción equivalente consumiría aproximadamente una fracción de ese
valor, pero no se probará en producción sin autorización.

## 5. Guarda de cuota

Se añadió `scripts/check-d1-free-budget.mjs`:

```powershell
$env:CLOUDFLARE_API_TOKEN = "..."
node scripts/check-d1-free-budget.mjs --max-read 4500000 --max-write 80000
```

- Consulta solo analytics Cloudflare GraphQL.
- No lee ni escribe D1.
- Falla si el día UTC ya superó 4,5 M lecturas o 80 k escrituras.
- Conserva 500 k de margen. El remanente observado el 01/12 fue 652.792 filas,
  aunque incluye las 77 corridas y auditorías; por eso este umbral puede bloquear
  una corrida hasta medir el gasto cotidiano optimizado. Está fijado para fallar
  cerrado, no como capacidad diaria ya certificada.
- Usa hasta 10.000 grupos de Insights y falla cerrado si se alcanza ese límite
  o si falta/malforma una métrica; no interpreta analytics incompletos como cero.
- El workflow manual del candidato ejecuta esta guarda antes de abrir una
  concesión cuando `preflight_only=false`. El schedule continúa comentado.
- La corrida también tiene un límite local de 100.000 filas leídas por
  ejecución; al alcanzarlo deja de pedir más raíces, informa el agotamiento,
  falla el job y cierra la concesión en `finally`.

Estado del nuevo día UTC verificado:

```json
{"ok":true,"rowsRead":0,"rowsWritten":0,"maxRead":4500000,
 "maxWrite":80000,"readHeadroom":4500000,"writeHeadroom":80000}
```

No hay evidencia actual de que `CLOUDFLARE_API_TOKEN` exista en GitHub Actions;
`gh auth` local no permitió leer el estado remoto. En el candidato, la ausencia
del secreto detiene la corrida antes de abrir concesión o contactar fuentes.
La gestión remota del secreto queda pendiente de verificación/gestión
autorizada.

## 6. Comparativa

| Escenario | Antes | Candidato |
|---|---:|---:|
| Consulta prior por raíz | escanea todo el source (~5.539) | rango indexado (~filas de la raíz) |
| Verificación diaria sin cambios | no consulta prior | no consulta prior; 0 intentos |
| Cambio en una raíz | prior de todo el source | prior de la raíz afectada |
| Guarda compartida | inexistente | workflow candidato fail-closed a 4,5 M/80 k |
| Tope por ejecución | 25 solicitudes / 20 publicaciones | añade 100 k filas leídas |
| Carga histórica | 5,18 M lecturas | no repetir; estimación mucho menor |

## 7. CPU web y PublicSnapshot

El p99 de CPU web (72,140 ms) es una métrica nativa de Worker. El insight SQL
de 119,76 ms es latencia D1 y no explica ese CPU. No hay trazas nativas actuales
por ruta para atribuirlo sin especular.

Hay evidencia previa: el 26/11 un despliegue con PublicSnapshot tuvo tráfico al
100%; `/api/public-app` midió 1 ms de CPU Worker y 6–7 ms en el Durable Object
en hit/renovación, con 400 publicaciones y cuerpo de 1.934.914 bytes. La
consolidación del 30/11 retiró el binding y las migraciones DO de su config;
`310e3867…` confirma que no están en la versión activa. El resultado previo
justifica revaluarlo, pero no demuestra que el Worker actual tenga el mismo
mix/carga.

La reactivación requiere verificar namespace/clase, migraciones D1 y un
procedimiento de recuperación/rollback compatible. Por la restricción de no
aplicar migraciones remotas ni tocar producción, queda como candidato
independiente. No se debilitó la protección de release.

## 8. Estado de Comunicados y automatizaciones

- 8.064 publicaciones; 367 Comunicados; 7/7 raíces OK; `sync_state` OK.
- Sin duplicados; 51/51 IDs históricos; otras fuentes intactas.
- Web: `310e3867…`, sin cambios por esta optimización.
- Receptor: `d1d47b58…`, sin cambios.
- `COMUNICADOS_DAILY_ENABLED=false`; schedule comentado en la rama default
  observada localmente. Estado de variables/runs remotos no verificable con las
  credenciales GitHub actuales.
- Sin ejecuciones activas; leases 0.
- El candidato de optimización es local y no está publicado; la guarda exige un
  token Analytics Read que no se pudo verificar remotamente.

## 9. Verificación local y veredicto

- Suites focalizadas de Comunicados y guarda: **28/28**.
- Suite `lib/*.test.ts`: **609/612** aprobadas. Dos canarios Miniflare fallaron
  con `internal error` del runtime local; `production-release-guard` rechazó el
  árbol sucio (`WORKTREE_DIRTY`), como exige la protección. No se debilitó el
  guard para forzar un verde.
- No se ejecutaron pruebas contra producción, migraciones ni despliegues.

**La importación está completa. El diseño incremental reduce la sincronización
sin cambios a descargas de verificación, checkpoint/salud y cero publicaciones;
el rango indexado limita un cambio real a la raíz afectada.** El costo diario
normal proyectado es sostenible, pero todavía no está medido en producción. La
web se recuperó al reiniciar la cuota UTC.

**La activación automática diaria no se autoriza todavía** porque:

1. el token Analytics Read de la guarda no está verificado en el entorno remoto;
2. el candidato no está publicado ni medido en producción;
3. se debe medir el gasto cotidiano compartido tras optimizar las consultas de
   estado antes de evaluar la activación;
4. el schedule debe permanecer desactivado hasta una autorización posterior.

Recomendación: publicar el candidato, configurar la guarda de cuota con un token
de solo lectura, ejecutar una verificación manual diaria durante algunos días y
luego solicitar la activación del Cron.
