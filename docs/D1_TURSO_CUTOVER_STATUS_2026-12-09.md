# D1 → Turso: estado del corte productivo — 2026-12-09

## Decisión

**NO-GO para cambiar autoridad o desplegar.** El import y la conciliación local están completos, pero aún falta enlazar un snapshot D1 actual con el fingerprint fuente del ledger y comparar ese snapshot, por filas y claves, con ambos destinos Turso. La nueva evidencia verifica los gates de los siete Workers ahora, pero no certifica retrospectivamente el intervalo histórico entre exportaciones.

No se repitió el export ni la importación. El único export adicional autorizado **todavía no se ejecutó**. No se modificaron D1, backups, recibos, credenciales, autoridad productiva ni automatizaciones. No se desplegó el candidato.

## Evidencia confirmada

- Audit Logs registra la exportación del D1 de destino como `complete` a las **10:11:43 UTC**, con esquema y datos; el bookmark de finalización coincide con el bookmark inicial.
- La operación `second-migration-20261209-e5a26dc4d1525a9d` figura como `reconciled`: **15.769 filas**, **33.829.040 bytes**, los 15.769 hashes auditados coinciden con sus recibos y no hay violaciones de FK.
- La variable global `D1_TURSO_MIGRATION_FREEZE` sigue en `true`.
- El diagnóstico de solo lectura `48293361400` observó Turso en scope organizacional, plan Free (`starter`), sobrecuotas apagadas y las cuatro métricas bajo el límite configurado. Sin embargo, el mismo diagnóstico rechazó el preflight conjunto por `D1_SHARED_BUDGET_INSUFFICIENT`; no es una attestation independiente de autorización para el corte.
- El endpoint de Custom Domains confirmó `docentetuc.com.ar` asociado a `docentetuc`.
- El run de diagnóstico de solo lectura [48341608710](https://github.com/possee41/docentetuc/actions/runs/48341608710), a las **15:52 UTC**, confirmó identidad D1, Custom Domains y los siete Workers con versión activa verificada, gate efectivo y mantenimiento `true`. El chequeo separado de writers históricos/globales no se ejecutó en ese diagnóstico.
- En ese mismo run, Turso emitió `allow` organizacional ligado al SHA `445c1e229a39abd45638d920d85ebb34595d86bc` y a `d1-turso-diagnose-48341608710`; los dos destinos respondieron `SELECT 1` y la reserva cubrió el presupuesto Turso configurado. El resumen del diagnóstico terminó `failure` solo por `D1_SHARED_BUDGET_INSUFFICIENT`; esa proyección conservadora no se usará como veto exclusivo para el export de verificación autorizado.

## Evidencia faltante y límites

1. **Identidad/equivalencia actual:** no se recuperó ni hasheó el archivo de la exportación histórica. El nuevo flujo de verificación debe producir un snapshot actual, comparar su SHA lógico con `source_sha256` del ledger y comparar conteos+hashes de cada proyección con ambos destinos Turso; todavía no hay resultado.
2. **Freeze histórico:** `docentetuc` dejó mantenimiento a las 08:48 y volvió a mantenimiento a las 10:09:53 UTC. Analytics no certificó escrituras cero durante todo ese intervalo. La decisión es usar, si el freeze global actual pasa, una nueva exportación actual para reemplazar la prueba histórica irrecuperable; esto no se presentará como evidencia retroactiva.
3. **Freeze global inmediato:** el diagnóstico 483416 verificó módulos y gates Worker, pero no consultó corridas activas, 15 gates de workflows y protección de ramas en la misma operación. El nuevo modo de verificación debe volver a comprobarlos y fallar cerrado si falta cualquiera.
4. **Attestation de la exportación:** la attestation Turso de 483416 pertenece a una operación de diagnóstico. El nuevo modo debe obtener `allow` fresco ligado a su propio run/SHA/operation ID; no reutilizar la attestation anterior para el corte.
5. **Runtime productivo:** el inventario de las 11:57 todavía muestra el binding D1 `DB` y no muestra bindings secretos Turso en el Worker principal. El archivo `wrangler.cloudflare.turso-production.candidate.jsonc` es solo candidato; el `dry-run` no valida secretos ausentes ni un artefacto construido para el SHA candidato.

## Cambios locales de protección

En `scripts/d1-cutover-go-no-go.mjs`, el corte `d1-to-turso` ya no requiere el presupuesto D1 ni el preflight pareado; sí exige attestation Turso fresca y ligada al freeze. El retorno `turso-to-d1` conserva el preflight pareado. Ambas direcciones comparan los fingerprints SHA-256 del ledger y del snapshot; si faltan o difieren, el resultado es NO-GO. Las pruebas de gate y recuperación pasan (**14/14**).

Se preparó en local el modo explícito `verify-export` del workflow. No ejecuta `migrate`, no importa ni escribe en D1/Turso, y no consulta el gate de presupuesto D1; requiere confirmación manual, freeze global fresco, attestation Turso `allow` fresca y aprobación del environment Apply. Inicia una sola exportación oficial y no reintenta ante un error ambiguo; solo sondea el mismo bookmark. El SQL se mantiene temporal y se elimina; el artifact contiene únicamente esquema resumido, conteos y SHA-256. La comparación posterior usa exclusivamente tokens Turso read-only y compara ledger, filas, conteos y hashes mediante `SELECT`/`PRAGMA table_info`, sin incluir valores en el reporte. Todavía no se abrió PR ni se despachó el modo.

## Validación local

- Pruebas focalizadas de migración, fingerprint, freeze, workflow y comparación: **59/59**.
- `npm.cmd run lint`: sin errores; conserva **8 warnings preexistentes** en otros archivos.
- `git diff --check`: sin errores de whitespace (solo avisos CRLF de Git).
- `npm.cmd test`: **872/874**; las dos fallas son guardas de release que requieren un worktree limpio y artefactos `dist` construidos, condiciones que este checkout de revisión no cumple. No se construyó ni desplegó ningún artefacto.
- Las aserciones estructurales del workflow pasan; no hay parser YAML/actionlint instalado en el entorno local.

## Próximos requisitos para reanudar

- Publicar y revisar el único PR que incorpora el modo separado de exportación-verificación y el gate D1→Turso actualizado.
- Tras integrar el PR, despachar `verify-export` una sola vez, con `operation_id=second-migration-20261209-e5a26dc4d1525a9d` y confirmación explícita. El modo exige verificación fresca del freeze global; no reintenta el export automáticamente.
- Exigir que el reporte confirme igualdad del fingerprint fuente-ledger y equivalencia completa de filas/conteos/hash en ambos destinos; si hay diferencias, mantener maintenance y resolverlas de forma selectiva, sin reimportar masivamente.
- Resolver de forma segura la configuración Turso del Worker y validar el artefacto exacto, secretos existentes, sesiones, dominios y funcionalidades antes de cualquier despliegue.
- Mantener la aprobación manual y el freeze hasta superar todos los controles. No habilitar automatizaciones hasta verificar cada ciclo tras el cambio de autoridad.
