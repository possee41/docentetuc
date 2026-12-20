# Excepción unipersonal para aprobar el cambio de autoridad D1 → Turso

**Vigencia:** 2026-12-10  
**Proyecto:** `possee41/docentetuc`  
**Alcance:** exclusivamente la aprobación humana del cambio de autoridad de D1 a Turso para el corte descrito en `D1_TURSO_CUTOVER_RUNBOOK_2026-12-05.md`.

## Decisión del propietario

El propietario de DocenteTuc autorizó adaptar la exigencia de aprobación humana independiente al carácter unipersonal del proyecto. La cuenta GitHub autenticada al registrar esta decisión es `possee41`. La fuente de autorización es la instrucción explícita del propietario en la sesión operativa del 2026-12-10; no se afirma que exista una segunda persona, una firma criptográfica ni una aprobación independiente.

Para este alcance, la aprobación del cambio de autoridad se satisface únicamente con:

1. la autorización explícita del propietario para el corte concreto;
2. la aprobación manual del deployment protegido `turso-news-canary-apply` por `possee41`, conforme a la configuración existente que permite self-review y mantiene desactivado el bypass administrativo; y
3. un resultado `GO` del gate técnico con evidencia saneada ligada al mismo `operation_id`, SHA y ejecución.

La autorización general no convierte por sí sola una operación en `GO`. Si falta cualquiera de estos elementos, se conserva D1 como autoridad y se mantiene el freeze.

## Controles técnicos que no cambian

Esta excepción **no** modifica ni omite:

- la rama candidata protegida, su check `audit`, las reglas de PR, ni las reglas de la rama predeterminada;
- el freeze de GitHub, los gates de los 15 workflows escritores, el drenaje de ejecuciones activas y el mantenimiento efectivo de los siete Workers;
- las dos atestaciones frescas de freeze (`before-export` y `before-reconciliation`), ligadas a la misma ejecución, SHA y operación, con cero flags de automatización habilitados;
- la atestación Turso fresca, el plan Free/Starter sin sobrecuotas, la reserva organizacional completa y el límite proyectado del 75%;
- la identidad de la base, el ledger reconciliado, la equivalencia exacta de fingerprints SHA-256, conteos, hashes, claves foráneas, aislamiento público/privado y sesiones activas;
- el resultado `GO` del gate, el smoke de runtime previo a retirar maintenance y la preservación de D1 y sus respaldos.

No se permite reparar una diferencia, importar masivamente, cambiar la autoridad, retirar el freeze ni restaurar automatizaciones cuando algún control falle o su estado sea desconocido. No se altera la configuración alojada de GitHub ni se habilita bypass alguno.

## Registro de alcance

La autorización operativa del 2026-12-10 cubre preparar el runtime Turso, realizar una única exportación adicional de verificación bajo freeze efectivo y ejecutar el corte/restauración solo si la equivalencia y todos los gates pasan. No autoriza repetir importaciones masivas ni borrar D1 o respaldos. Esta política se limita a este proyecto unipersonal y puede revocarse por el propietario antes del corte.
