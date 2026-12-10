# Validación de seguridad, integridad y recuperación D1 → Turso

Base solicitada: `d6ff42d211ab45f8a283d22f14649d472152dc9c`. Trabajo en rama independiente `codex/d1-turso-security-recovery-20261205`. Toda validación fue local y sintética: sin datos productivos, red, despliegue, credenciales nuevas ni migraciones remotas.

## Resultado

**GO para las pruebas locales del protocolo; NO-GO para un corte o retorno productivo.** La simulación demuestra reanudación después de commit con ACK perdido, replay sin duplicar, conflicto concurrente sin sobreescritura, rechazo antes de escritura al agotar el presupuesto, aislamiento de tablas privadas, conservación de cuentas/sesiones y bloqueo del retorno a D1 si hay escrituras posteriores en Turso aún no replicadas. El gate ya no acepta `writers.paused=true` autodeclarado: requiere dos atestaciones del estado live, una antes del export y otra antes de conciliar.

El candidato no acredita las condiciones operativas del corte. El repositorio todavía carece de un ledger único que contabilice todas las mutaciones privadas posteriores a autoridad Turso y de un reverse-sync integral de cuentas, sesiones y datos personales. Por eso, tras el corte, un contador de escrituras desconocido o no conciliado obliga a NO-GO para volver a D1. La copia inicial y `rollbackD1ExportImport` no recuperan escrituras nuevas aceptadas en Turso.

## Pruebas reproducibles

En una instalación normal con dependencias disponibles, las pruebas nuevas se ejecutan así:

```bash
node --test scripts/d1-cutover-recovery.test.mjs scripts/d1-turso-cutover-gate.test.mjs
```

También se validaron las suites existentes de exportación, migración de identidad, transferencia pública, presupuestos de recursos, presupuesto Cron y plan Turso. Resultado combinado: **33 pruebas aprobadas**. Las suites con `@libsql/client` y Better Auth usaron dependencias locales ya instaladas en otro checkout; no se instalaron paquetes.

Cobertura añadida en `scripts/d1-cutover-recovery.test.mjs`:

- Caída simulada luego del commit antes del ACK; replay y reanudación por cursor sin filas duplicadas.
- Dos transferencias idénticas concurrentes conservan una sola identidad; un valor competidor produce conflicto y no sobrescribe.
- Límite acumulado agotado antes del primer batch deja ambos destinos sin cambios.
- Cuenta, proveedor, token y vencimiento de sesión se preservan; el catálogo público no contiene tablas de identidad.
- Mutaciones sintéticas posteriores al cambio de autoridad bloquean el retorno hasta reverse-sync y reconciliación exacta; luego se comprueba que los cambios permanecen en D1.

El test preexistente `scripts/d1-independent-migration.test.mjs` además crea una sesión con Better Auth, la valida en el destino, reconcilia ambos almacenes, ejecuta recuperación sintética y comprueba privacidad.

## Gate GO/NO-GO

`scripts/d1-cutover-go-no-go.mjs` consume evidencia JSON agregada y saneada. No realiza conexiones ni migraciones. Para `d1-to-turso`, exige una attestation Turso `allow` reciente (máximo 10 minutos), ligada al mismo run, SHA y operation ID que el freeze; valida plan Free, sobrecuotas apagadas, presupuesto organizacional y las cuatro métricas. No exige el presupuesto ni el preflight D1 pareado para un cambio de autoridad que no ejecuta operaciones D1. El retorno `turso-to-d1` conserva el preflight pareado fresco y su reserva D1. En ambas direcciones exige aprobación humana, aprobación independiente para cambiar autoridad, dos atestaciones del freeze, importación completa y dos fingerprints SHA-256 de 64 dígitos hexadecimales idénticos (ledger fuente y snapshot exacto), además de igualdad de recuentos/hashes/FK, validación de sesión activa y aislamiento de almacenes.

Para retorno `turso-to-d1`, exige un contador conocido de escrituras posteriores. Si el valor es mayor que cero, requiere reverse-sync completo, sin conflictos, con hashes y sesiones conciliadas. Rechaza claves que sugieran credenciales, PII o dumps y solo imprime decisión/códigos:

```bash
node scripts/d1-cutover-go-no-go.mjs ./cutover-evidence.sanitized.json
```

Sin evidencia, el CLI responde `NO-GO`. En esta tarea no se generó evidencia productiva, así que no hay GO para cambiar autoridad.

## Cambios y límites

`scripts/verify-d1-writer-freeze.mjs` verifica el flag `D1_TURSO_MIGRATION_FREEZE=true`, que todas las variables `*_ENABLED` de automatizaciones estén desactivadas, que no haya corridas GitHub activas en paralelo y que `DOCENTETUC_MAINTENANCE_MODE=true` esté desplegado en siete Workers de producción. Falla cerrado sin datos completos o permisos. Requiere `actions:read` y Cloudflare **Workers Scripts Read**; la API lo documenta en [Get Worker Script and Version Settings](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/script_and_version_settings/methods/get/). El job Apply debe recibir el token Cloudflare existente; no crea ni imprime credenciales.

Los cambios son auxiliares: gate de evidencia, protección de pausa, y ampliación del runbook con condiciones de corte y retorno. La barrera todavía depende de evidencia suministrada y no reemplaza un ledger que cuente todas las mutaciones privadas posteriores al corte. Ese journal y el reverse-sync privado integral siguen pendientes para declarar seguro un retorno productivo después de aceptar escrituras Turso.
