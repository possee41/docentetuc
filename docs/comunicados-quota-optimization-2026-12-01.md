# Optimización de cuota para Comunicados — 02/12/2026

**Estado: candidato local de optimización preparado. No publicado ni desplegado.**
La importación histórica está completa; la automatización diaria sigue
desactivada.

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

Estimación: **< 10.000 filas D1 leídas/día** y pocas decenas de escrituras.
Muy por debajo de 5 M.

### Día con un cambio real

- Se detecta el hash distinto de la raíz afectada.
- Se consulta el prior solo de esa raíz: como máximo ~240 filas en el caso
  mayor (`com-primaria`), no 5.539.
- Se aplican hasta 20 publicaciones.
- Estimación: **< 1.000–2.000 lecturas D1** y ≤ 20 escrituras de publicación,
  más checkpoints.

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
- Deja 500 k de margen para la web y las demás funciones.

Estado del nuevo día UTC verificado:

```json
{"ok":true,"rowsRead":0,"rowsWritten":0,"maxRead":4500000,
 "maxWrite":80000,"readHeadroom":4500000,"writeHeadroom":80000}
```

No hay un secreto `CLOUDFLARE_API_TOKEN` configurado en GitHub Actions, por lo
que la guarda no puede integrarse automáticamente en el workflow sin una
autorización de secreto. Por ahora es una guarda previa obligatoria para
cualquier corrida manual.

## 6. Comparativa

| Escenario | Antes | Candidato |
|---|---:|---:|
| Consulta prior por raíz | escanea todo el source (~5.539) | rango indexado (~filas de la raíz) |
| Verificación diaria sin cambios | no consulta prior | no consulta prior; 0 intentos |
| Cambio en una raíz | prior de todo el source | prior de la raíz afectada |
| Guarda de cuota | inexistente | script previo con umbral 4,5 M |
| Carga histórica | 5,18 M lecturas | no repetir; estimación mucho menor |

## 7. Estado de producción

- 8.064 publicaciones; 367 Comunicados; 7/7 raíces OK; `sync_state` OK.
- Sin duplicados; 51/51 IDs históricos; otras fuentes intactas.
- Web: `310e3867…`, sin cambios por esta optimización.
- Receptor: `d1d47b58…`, sin cambios.
- `COMUNICADOS_DAILY_ENABLED=false`; schedule desactivado.
- Sin ejecuciones activas; leases 0.
- El candidato de optimización es local y no está publicado.

## 8. Veredicto

**La importación está completa y el circuito diario es económicamente viable**
con una corrida diaria: sin cambios no consulta el prior ni publica; con cambios
solo procesa la raíz afectada. La web se recuperó al reiniciar la cuota UTC.

**La activación automática diaria no se autoriza todavía** porque:

1. la guarda de cuota requiere un secreto de analytics o una ejecución manual
   previa;
2. el candidato de optimización no está publicado ni validado en producción;
3. el schedule debe permanecer desactivado hasta una autorización posterior.

Recomendación: publicar el candidato, configurar la guarda de cuota con un token
de solo lectura, ejecutar una verificación manual diaria durante algunos días y
luego solicitar la activación del Cron.
