# Comunicados — Optimización publicada y corrida diaria controlada

**Estado: optimización publicada y operativa. Corrida diaria controlada medida.**
La programación automática permanece desactivada hasta aprobación explícita.

## 1. Versiones productivas

| Componente | SHA / versión |
|---|---|
| Runner publicado | `6a935ced3855c4a453b743ec84504289a245a395` |
| SHA aprobado | `6a935ce…` |
| Web | `310e3867-3eef-4ff3-80f9-6d26b843a581` (sin cambios) |
| Receptor de fuentes | `0876932d-4ef2-4786-a6a1-f1b5a68943bf` |
| Rollback receptor | `d1d47b58-8e90-4cb7-b449-68533ffd3829` |
| Rama manual | `release/comunicados-automaticos-20261127` |

El receptor se desplegó con `keep_vars`; se conservaron
`DAILY_SOURCES_ENABLED=true`, `SIME_IMPORT_ENABLED=true`, secretos de Juntas,
SIME, INFoD y CeNET. El primer intento de deploy perdió `workers_dev` y se
corrigió inmediatamente a `workers_dev:true`; el receptor volvió a responder
`401` autenticado.

## 2. Optimización aplicada

`noticePrior` ya no escanea todo el source:

```sql
WHERE source='Padrones y Comunicados'
  AND id >= 'notice:' || ?1 || ':'
  AND id <  'notice:' || ?1 || ';'
ORDER BY source_published_at DESC,id LIMIT 1000
```

Plan:

- antes: `idx_publications_source_external (source=?)` + filtro `LIKE` sobre
  todas las filas del source;
- después: `idx_publications_source_id (source=? AND id>? AND id<?)`, solo las
  filas de la raíz.

Aplicado en el runner y en el gateway receptor `0876932d…`.

Además, el runner tiene un tope automático de **100.000 filas D1 leídas por
corrida**. Es independiente de Analytics y se evalúa con las métricas del
gateway antes de cada raíz, por lo que protege incluso si Analytics viene
retrasado.

La guarda previa `scripts/check-d1-free-budget.mjs` sigue disponible para
operadores (4,5 M lecturas / 80 k escrituras). No se integró al workflow porque
requeriría un secreto `CLOUDFLARE_API_TOKEN` nuevo; no se creó ni expuso ninguna
credencial.

## 3. Corrida diaria productiva

- Run: `46779765399`.
- SHA: `6a935ce…`.
- Conclusión: **success**.
- Fecha: 02/12/2026 00:32–00:33 UTC.

Resultado:

```json
{"created":0,"updated":0,"unchanged":0,"sourceRequests":0,
 "publicationAttempts":0,"failures":[],"budgetExceeded":false,
 "d1":{"queries":22,"rowsRead":104,"rowsWritten":0},"closed":true}
```

- Altas/actualizaciones: 0/0.
- Intentos de publicación: 0.
- Solicitudes a fuentes: 0.
- Lecturas D1: **104**.
- Escrituras D1: **0**.
- Cap 100k: no alcanzado (`budgetExceeded:false`).
- Lease final: 0; gateway cerrado.

La corrida ocurrió dentro de la ventana de refresh (las raíces ya estaban OK),
por lo que no descargó documentos. El camino “después de vencer la ventana” se
verificó localmente: sin cambios no consulta el prior ni publica; con un cambio
real consulta solo la raíz afectada y aplica el aviso.

## 4. Estado de las raíces y datos

| Comprobación | Resultado |
|---|---|
| Raíces OK | **7/7** |
| `sync_state` Comunicados | **OK** |
| Publicaciones totales | 8.064 |
| Comunicados | 367 |
| Contenedores | 4 |
| Leases | 0 |
| Migraciones | 34 |
| Otras fuentes | sin cambios |

No se eliminaron publicaciones ni se reiniciaron checkpoints.

## 5. Salud y cuota

Endpoints después de la corrida:

- `/` → 200.
- `/api/news?latest=1` → 200.
- `/api/public-app` → 200.

Guarda de analytics del nuevo día (`02/12`):

```json
{"ok":true,"rowsRead":128231,"rowsWritten":0,
 "maxRead":4500000,"maxWrite":80000,
 "readHeadroom":4371769,"writeHeadroom":80000}
```

El consumo del día incluye la corrida y tráfico normal; queda muy por debajo
del límite Free.

## 6. Pruebas

| Control | Resultado |
|---|---|
| Runner/gateway/checkpoint/guarda | **27/27** |
| Comparación de plan de consulta | rango indexado confirmado |
| Sin cambios después de 25 h | 1 descarga, 0 prior, 0 intentos |
| Cambio real después de 25 h | detectado, prior de la raíz, aviso aplicado |
| Guard de release | árbol limpio requerido; se validará tras el commit documental |

La suite `juntas-production-integration.test.mjs` mantiene sus dos fallos
preexistentes de comparación contra la base histórica; no afectan Comunicados.

## 7. Protecciones y rollback

- Schedule automático: desactivado.
- `COMUNICADOS_DAILY_ENABLED=false`.
- Cap automático: 100.000 lecturas D1 por corrida.
- Guarda manual de cuota: 4,5 M lecturas / 80 k escrituras.
- Sin credenciales nuevas.
- Rollback del receptor: `wrangler rollback d1d47b58-8e90-4cb7-b449-68533ffd3829 --name docentetuc-sources-1-2`.
- Rollback del runner: restaurar `COMUNICADOS_APPROVED_SHA=11d42e57…` y el workflow anterior.
- No restaurar D1 ni eliminar publicaciones. El schedule debe seguir apagado.

## 8. Veredicto

La optimización está **publicada y operativa**, el receptor mantiene las demás
fuentes, la corrida diaria tuvo **104 lecturas y 0 escrituras**, las siete raíces
siguen OK y la web está operativa.

**APTO para solicitar la activación de una única corrida diaria**, con el cap
automático de 100k y el schedule todavía desactivado. La activación definitiva
requiere aprobación explícita; no se activó el Cron. Si se autorizan corridas
manuales adicionales, debe ejecutarse antes la guarda de analytics.
