# Activación controlada de automatizaciones Turso

Este documento describe el procedimiento previsto. No es una autorización para
activar ni evidencia de que las condiciones ya se cumplieron.

## Alcance separado por fuente

Cada automatización se habilita con su propia variable y su propia aprobación
inmutable. Habilitar una no habilita a las demás.

| Automatización | Ejecutor | Aprobación | Estado del código |
|---|---|---|---|
| SIME diario | `scripts/daily-sources.mjs` | `DAILY_PRODUCTION_SIME_APPROVED_SHA` | listo |
| INFoD diario | `scripts/daily-sources.mjs` | `DAILY_PRODUCTION_INFD_APPROVED_SHA` | requiere reconciliar ledger |
| CeNET diario | `scripts/daily-sources.mjs` | `DAILY_PRODUCTION_CENET_APPROVED_SHA` | requiere reconciliar ledger |
| Juntas | `scripts/juntas-production.mjs` | `JUNTAS_APPROVED_SHA` | listo |
| Noticias | `scripts/news-via-receiver.mjs` | `NEWS_PRODUCTION_APPROVED_SHA` | listo |
| FDCI | `scripts/import-gate.mjs` | `FDCI_IMPORT_APPROVED_SHA` | listo |
| Sources gateway | `workers/source-import-gateway.mjs` | — | listo, gates cerrados |
| Push/cron | `/api/push/dispatch` | `PUSH_DISPATCH_MODE=worker` | código listo, canario pendiente |

## Estados históricos que deben preservarse

- SIME: ledger `daily-state-production-sime`, generación 971, 668 pendientes y
  413 confirmados al momento de este documento. La transición de SHA debe
  conservar cola y confirmados sin reiniciar.
- INFoD: ledger `daily-state-production-infd` suspendido en generación 143.
  `pending=0`, `inFlight=null`; la suspensión vino de un fallo de identidad previo
  al lease, no de una escritura incierta. La evidencia de solo lectura confirmó
  `import_gate_lease` vacío.
- CeNET: mismo caso, generación 105, `pending=0`, sin lease activo.
- Nunca se reinicia una cola ni se repiten importaciones históricas.

## Condiciones previas

- Mantener operativo el Worker principal y `D1_TURSO_MIGRATION_FREEZE=true`
  mientras exista cualquier workflow capaz de escribir en D1.
- Integrar el código en la rama desde la que GitHub ejecuta los cron. Los
  workflows usan `github.event.repository.default_branch` y la aprobación por
  variable, no revisiones fijadas en el YAML.
- Revisar el código y los bindings de las seis versiones auxiliares desplegadas
  antes de sustituirlas. Las configuraciones candidatas no prueban equivalencia
  con la versión activa.
- Validar CI y pruebas Workerd sin binding D1 antes de cada etapa.
- Preparar credenciales Turso de mínimo alcance, fuera del repositorio, y
  verificar presupuesto gratuito con sobrecuotas desactivadas.

## Comprobación obligatoria antes de actualizar un SHA aprobado

Ningún cambio de una variable `*_APPROVED_SHA` se publica sin ejecutar primero
la comprobación de coherencia (solo lectura hasta la transición autorizada):

```text
GH_TOKEN=... node --experimental-strip-types scripts/preflight-runtime-publication.mjs \
  <source> <approvedSha>
```

Matriz de mecanismos en `config/runtime-publication-mechanisms.json`:

- **SIME, INFoD, CeNET y Noticias:** ledger Git `daily-state-production-<source>`
  con `codeSha` persistido. Un SHA distinto exige la transición CAS
  `scripts/apply-daily-runtime-transition.mjs`; un ledger suspendido, con lease,
  `inFlight` o `pending` inconsistente se rechaza antes de tocar la variable.
- **Juntas y Comunicados:** checkpoints Turso (`juntas_import_checkpoint`) sin
  `codeSha` persistido. No requieren transición de ledger Git, pero exigen
  revisión explícita de compatibilidad de esquema/lease y las compuertas
  `JUNTAS_SCHEMA_READY`/revisión obligatoria.
- **FDCI:** control separado (`fdci_import_checkpoint`), aislado de la secuencia
  diaria; su compatibilidad se revisa por separado.
- Los workflows diarios y Noticias verifican además el `codeSha` del ledger antes
  del checkout y fallan cerrado con `LEDGER_RUNTIME_TRANSITION_REQUIRED` si la
  variable aprobada se adelantó al estado persistido.

## Secuencia

1. **Reconciliar ledgers suspendidos (INFoD, CeNET).** Solo cuando el SHA
   aprobado ya existe:
   ```
   node --experimental-strip-types scripts/reconcile-daily-halt-cli.mjs probe evidence.json
   # guardar el ledger de la generación anterior como prior.json
   GH_TOKEN=... node --experimental-strip-types scripts/reconcile-daily-halt-cli.mjs \
     apply infd <oldSha> <newSha> prior.json evidence.json proposal.json
   ```
   El comando exige que el estado actual sea exactamente la suspensión limpia,
   que la evidencia sea Turso privado, fresca (<30 min), de solo lectura y con
   cero leases. No aplica a SIME, Juntas ni Noticias.

2. **Transicionar el ledger SIME.** Sin cambios de cola ni confirmados:
   ```
   GH_TOKEN=... node --experimental-strip-types scripts/apply-daily-runtime-transition.mjs \
     apply sime <oldSha> <newSha> proposal.json
   ```
   SIME conserva sus 668 pendientes y 413 confirmados. El comando rechaza un
   ledger suspendido: para INFoD/CeNET se usa la reconciliación del paso 1.

3. **Desplegar cada auxiliar por separado**, sin binding D1, sin cron y con gates
   cerrados. Verificar versión, bindings, identidad Turso y rechazo sin permiso.

4. **Canario por fuente** (SIME, Juntas, Noticias, Sources, FDCI) con límites
   acotados. Verificar lease abierto/cerrado, ACK, ledger y destino; confirmar
   ausencia de escrituras D1. No repetir una escritura ambigua.

5. **Canario de push dirigido** con `dispatchPushCanary` a un único usuario y
   endpoint. Verificar una sola entrega y cero entregas a otros dispositivos.
   Recién después habilitar `PUSH_DISPATCH_MODE=worker`.

6. **Habilitar una variable por vez** y observar una ejecución completa. Si falla
   una comprobación, cerrar esa automatización y conservar evidencia.

Nunca registrar tokens, endpoints de suscripción push ni datos privados en
artefactos o logs. No activar otros cron como efecto lateral de un despliegue.

## Rollback de Workers y coherencia de runtimes

- La referencia web productiva vigente al preparar el planificador es la
  versión Cloudflare **#196** `8d7094ae-3990-46d3-9ecf-0df7b86f3f71`, deployment
  `ae17213b-b002-47fd-8093-df240dd23948`, SHA
  `e90192b0bfa702c8df7321a64cefbb4a62d3233a`. Incluye las correcciones SIME
  publicadas y **preserva el reloj, clima, Noticias y bindings existentes**.
- **No utilizar automáticamente la versión #195**
  (`3d4d9c2c-b990-4831-b7e1-d00e6b036498`, deployment
  `ed17bbf3-df0c-4adf-a7ef-593c7329ba76`) como baseline de rollback del
  planificador: perdería las correcciones SIME publicadas. Antes de cualquier
  activación futura, registrar la versión/deployment inmediatamente anterior y
  promocionar únicamente una versión explícitamente elegida que conserve las
  correcciones publicadas.
- Para suspender el planificador, primero retirar el flag o la fuente de
  `AUTOMATION_CLOUD_SCHEDULER_ENABLED`/`AUTOMATION_CLOUD_SCHEDULER_SOURCES`
  para restaurar los crons nativos; esto no cambia el Worker ni la web. Sólo si
  se requiere rollback de código, promocionar con config temporal `keep_vars`
  la versión previamente registrada y verificar deployment al 100 %, handlers,
  bindings, variables y crons sin cambios. No usar `--force` ni sincronizar
  variables no versionadas.
- **Coherencia de runtime en todo rollback:** cualquier cambio de una variable
  `*_APPROVED_SHA`, hacia adelante o hacia atrás, debe pasar por
  `scripts/preflight-runtime-publication.mjs`. Para SIME, INFoD, CeNET y
  Noticias, si el `codeSha` del ledger no coincide con el SHA aprobado, primero
  debe ejecutarse la transición CAS autorizada
  (`scripts/apply-daily-runtime-transition.mjs apply <source> <oldSha> <newSha>
  proposal.json`; para ledger suspendido, la reconciliación correspondiente) y
  sólo después actualizar la variable. Nunca revertir únicamente la variable
  dejando el ledger en otro SHA: el importador fallará cerrado con
  `DAILY_STATE_INVALID`/`LEDGER_RUNTIME_TRANSITION_REQUIRED`.
- Juntas y Comunicados usan checkpoints Turso sin `codeSha` persistido: su
  rollback exige revisar compatibilidad de esquema/lease y conservar
  `PREVIOUS_RUN_REQUIRES_REVIEW` y el entorno protegido. FDCI mantiene su
  control separado y no se modifica desde esta secuencia.
- Un rollback de código no borra ni reinicia ledgers, colas, confirmaciones,
  checkpoints ni datos Turso. No ejecutar migraciones, SQL destructivo ni
  restauraciones automáticas como parte del rollback del planificador.
