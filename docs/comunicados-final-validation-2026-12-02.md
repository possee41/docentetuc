# Comunicados — validación final del candidato

**Corte:** 02/12/2026 UTC. Esta nota complementa y corrige los estados históricos de
`comunicados-quota-optimization-2026-12-01.md`.

## Referencias confirmadas en producción

Lecturas de solo consulta a Wrangler y GitHub Actions:

| Componente | Estado observado |
|---|---|
| Worker web | `docentetuc`, versión `310e3867-3eef-4ff3-80f9-6d26b843a581`, 100% |
| Worker receptor | `docentetuc-sources-1-2`, versión `0876932d-4ef2-4786-a6a1-f1b5a68943bf`, 100% |
| Receptor anterior para rollback | `d1d47b58-8e90-4cb7-b449-68533ffd3829` |
| Runner aprobado en GitHub | `6a935ced3855c4a453b743ec84504289a245a395` |
| Rama manual | `release/comunicados-automaticos-20261127` |
| SHA aprobado y cabeza remota observados | `6a935ced3855c4a453b743ec84504289a245a395` |
| Programación diaria | YAML sin `schedule`; `COMUNICADOS_DAILY_ENABLED=false` |

El run manual `46779765399` terminó `success` el 02/12 00:33 UTC. Sus métricas
del runner fueron 22 consultas, 104 filas leídas, 0 filas escritas, cero
solicitudes a fuentes y lease cerrado. Ocurrió dentro de la ventana de refresh:
valida el camino sin trabajo y la identidad aprobada, no la descarga tras
vencer el plazo. Esa expiración y la detección de un cambio real se validaron
con pruebas locales.

El índice `idx_publications_source_id` está presente en la base productiva. La
comprobación de `sqlite_schema` devolvió `changed_db:false`, 178 filas leídas y
cero escrituras. No se aplicaron migraciones.

## Optimización y evidencia de lecturas

`noticePrior` conserva su operación y argumentos, pero cambia en el runner y
gateway de `id LIKE 'notice:' || root || ':%'` a un rango lexicográfico sobre
`idx_publications_source_id` (`id >= prefix ':' AND id < prefix ';'`). El plan
nuevo limita el recorrido a la raíz solicitada.

Insights registró antes de la optimización 3.303.070 filas leídas en 626
ejecuciones de la firma anterior (promedio 5.276). La comparación local
reproducible con Workerd D1 sembró 5.539 filas del source y los avisos de las
siete raíces: el SQL anterior leyó 39.566 filas agregadas; el SQL indexado,
1.592, reducción medida de **95,98%**. Ambos devolvieron exactamente los mismos
resultados y escribieron cero filas. La evidencia y los planes por raíz están
en `docs/evidence/comunicados-notice-prior-local-2026-12-02.json`.

La medición local es una comparación controlada de los dos SQL, no una lectura
posterior de Insights en producción. No se presenta como ahorro ya medido en
producción. El run de 104 filas confirma el costo del camino sin trabajo antes
del vencimiento del refresh.

## Compatibilidad, idempotencia y casos de uso

- Las pruebas de checkpoint cubren preservación de IDs históricos, incluidos
  identificadores sin `noticeKey` y avisos previamente conciliados.
- El test de ciclo productivo equivalente confirma que repetir el ciclo no
  crea duplicados ni cambia IDs existentes.
- Sin cambios después de vencer el refresh: una solicitud de documento, cero
  búsquedas `noticePrior`, cero intentos de publicación y cero altas/cambios.
- Cambio real después del refresh: el hash distinto se detecta, se lee el
  prior de esa raíz con el rango y se aplica el aviso.
- Presupuesto insuficiente: la rutina se detiene antes de contactar más
  fuentes; el runner informa `COMUNICADOS_D1_BUDGET_EXCEEDED` y cierra la
  concesión en `finally`.
- La corrida productiva observada conservó 7/7 raíces OK, `sync_state` OK,
  8.064 publicaciones y cero leases. No se reiniciaron checkpoints ni se
  borraron filas.

## Cuota compartida y Analytics

El runner fija un máximo de 100.000 filas D1 leídas por ejecución y lo revisa
antes de empezar cada raíz. Es una protección por corrida, no una reserva
diaria compartida: no incluye lecturas simultáneas de web u otras fuentes, y
las métricas del gateway/Analytics pueden llegar tarde. Al agotarse el límite
diario D1 puede rechazar consultas hasta el siguiente reinicio UTC; el cap de
una rutina no garantiza que otras funciones mantengan presupuesto.

El workflow actual no ejecuta `scripts/check-d1-free-budget.mjs`. La lista de
secretos del entorno `juntas-production` mostró `JUNTAS_IMPORT_SECRET`, pero no
`CLOUDFLARE_API_TOKEN`. Wrangler interactivo pudo leer D1 Insights con OAuth;
esto no prueba que GitHub Actions tenga un token o permisos Analytics Read.
El helper de Analytics es solo manual y requiere un token proporcionado por el
operador. No se creó ni se mostró ninguna credencial.

Conclusión: el runner limita daños de una corrida aislada, pero la protección
de cuota compartida no está demostrada con la configuración actual. Mantener el
cron apagado. Antes de cualquier futura ejecución automática debe autorizarse y
configurarse una lectura de Analytics en Actions (o un contador compartido
equivalente), verificar datos suficientemente recientes, reservar margen para
consumo concurrente y fallar cerrado si la ventana está incompleta o atrasada.

## Componentes y alcance

- **Runner:** `6a935ce` incorpora el límite por ejecución y los escenarios de
  checkpoint. Actualmente coincide con el SHA remoto aprobado.
- **Gateway/receptor:** `0876932d` implementa el rango indexado de `noticePrior`;
  tiene que permanecer alineado con el runner. Ya figura activo en Cloudflare.
- **Workflow:** no requiere cambios para el lookup; el schedule sigue
  desactivado. Su manual dispatch está limitado al SHA aprobado y el preflight
  por defecto no importa. El preflight de Analytics compartido falta y requiere
  decisión/autorización de credenciales.
- **Web:** sin cambios. `PublicSnapshot` fuera de alcance.
- **D1:** índice ya existente; no hace falta migración remota.

## Criterio de salida

La reducción de `noticePrior`, compatibilidad de IDs, detección de novedades y
fallo seguro por presupuesto quedan demostrados localmente. El código de runner
y receptor optimizado ya está desplegado según las referencias anteriores; no
se desplegó ni escribió en producción durante esta validación. La automatización
diaria **no queda certificada para activación** mientras falte una protección
de cuota compartida sensible al retraso de Analytics y a concurrencia.

Procedimiento productivo acotado para una futura autorización: mantener cron
apagado; validar primero la aprobación exacta del SHA y el estado de salud,
consultar Analytics reciente con margen conservador; ejecutar como máximo una
comprobación manual de una sola corrida con cap 100k; revisar siete raíces,
IDs, duplicados, leases, lecturas/escrituras y salud de endpoints; cerrar la
concesión aun ante fallo; comparar el consumo post-corrida; no activar el cron
hasta completar una ventana diaria observada y aprobar explícitamente la
protección compartida.

## Suite local final

- Suite completa `node --experimental-strip-types --test lib/*.test.ts`:
  **612/612** aprobadas.
- Focal runner/checkpoint/guarda/compatibilidad histórica:
  **35/35** aprobadas.
- Benchmark Workerd D1 aislado: resultados equivalentes, **95,98%** menos filas
  leídas agregadas, cero escrituras.
- Las dos pruebas Miniflare que habían fallado de forma transitoria pasan en la
  suite completa final. El guard de release también pasó con el checkout
  limpio; no se debilitó.
