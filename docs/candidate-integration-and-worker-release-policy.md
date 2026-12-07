# Política de integración candidata y liberación del Worker principal

**Preparada:** 2026-12-07

**Alcance:** PR #16 hacia `candidate/turso-stage7-consolidated-20261202`; Worker principal `docentetuc`.
**Límite:** esta política no cambia reglas alojadas en GitHub ni autoriza mantenimiento, Apply o despliegues.

## Evidencia de estado

Lectura de solo consulta del ruleset activo `28748777` (`DocenteTuc Turso Protection`):

- Incluye `candidate/turso-stage7-consolidated-20261202` y la rama predeterminada `fix/navigation-community-1.1`.
- Exige PR, una aprobación, protege contra eliminación y force-push; no tiene actores de bypass.
- PR #16 está abierto contra la rama candidata, sin decisión de aprobación y bloqueado por `REVIEW_REQUIRED`.
- El workflow `d1-independence-audit.yml` tenía un filtro `paths` en `pull_request`; un PR sin rutas coincidentes podía dejar sin ejecutar el check.

Esta evidencia es una observación puntual; volver a consultarla antes de cualquier cambio administrativo.

## Política GitHub preparada (no aplicada)

Para permitir integración por un único mantenedor sin bypass y sin reducir la protección predeterminada:

1. Mantener en `28748777` las mismas reglas y parámetros, pero limitar su ámbito a `refs/heads/fix/navigation-community-1.1`. No cambiar ninguna condición o regla efectiva para la rama predeterminada.
2. Crear un ruleset independiente, activo y limitado a `refs/heads/candidate/turso-stage7-consolidated-20261202`, con:
   - PR obligatorio; `required_approving_review_count: 0` para permitir que el único mantenedor complete el flujo normal de PR.
   - Checks obligatorios: contexto `audit`, con política estricta de rama actualizada.
   - Protección contra eliminación y force-push.
   - Sin actores de bypass.
3. Confirmar mediante lectura que el default conserva el ruleset y la aprobación requeridos y que el candidato tiene solo el conjunto independiente esperado.

**No se debe crear un segundo ruleset permisivo mientras `28748777` siga aplicando una aprobación al candidato:** las reglas se acumulan y el bloqueo persistiría. La política requiere autorización explícita de un administrador para re-encuadrar `28748777` y crear la regla candidata. Sin ella, la alternativa segura es obtener una aprobación válida de otra persona; no hay ni se propone bypass.

## CI del candidato

`d1-independence-audit.yml` se ejecuta en todo PR cuyo destino sea la rama candidata, sin filtro de rutas. El job estable `audit` ejecuta auditoría, pruebas de preparación y congelación, configuración del Worker, build y smoke test. El filtro de rutas se conserva únicamente para `push`, donde no puede omitir el check de un PR. La regla candidata propuesta hace obligatorio el contexto `audit`.

## Integración y despliegue

1. Actualizar/releer PR #16, exigir `audit` exitoso y comprobar que el destino siga siendo exclusivamente la rama candidata.
2. Aplicar la política GitHub anterior solo después de la autorización indicada. Integrar PR #16 mediante el flujo normal, sin bypass. Si no se autoriza, no integrar.
3. Para llevar el candidato a `fix/navigation-community-1.1`, abrir después un PR separado; mantener intacta la aprobación y el resto de protecciones del default. La integración a la rama candidata no equivale a integrar al default.
4. La configuración canónica del Worker principal es `wrangler.cloudflare.jsonc`, indicada por `config/production-release.json`. `wrangler.1.2-web-production.jsonc` se mantiene como espejo verificado por prueba. Se preservan `DB`, assets, el cron productivo `*/5 * * * *`, variables de autenticación/IA y `keep_vars`; no se recrean Durable Objects ni migraciones retirados.
5. Antes de un despliegue, validar el SHA aprobado, build, pruebas y `scripts/verify-production-release.mjs`; hacer una revisión de solo lectura del estado activo y comprobar que el plan no cambia bindings, variables, rutas ni cron. Usar el procedimiento de upload/versionado aprobado y conservar un rollback documentado.
6. El despliegue real requiere autorización productiva separada y verificación inmediata previa. Esta tarea no activa mantenimiento, no ejecuta Apply y no despliega.

## Verificadores

- `pnpm d1:operational-readiness`: preflight de preparación; solo lectura, no requiere el flag de congelación ni consulta ejecuciones/reglas de GitHub. La salida identifica explícitamente que no verifica el freeze estricto.
- `scripts/verify-d1-writer-freeze.mjs`: verificación estricta conservada para Apply; exige el freeze activo, ausencia de ejecuciones de escritores, gates de workflows, protecciones de ambas ramas y gate efectivo en las siete versiones activas. Cualquier dato no verificable bloquea.
