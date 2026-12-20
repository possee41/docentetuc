# Política de integración candidata y liberación del Worker principal

**Actualizada:** 2026-12-07

**Alcance:** integración y protección de `candidate/turso-stage7-consolidated-20261202`; Worker principal `docentetuc`.
**Límite:** esta política no cambia reglas alojadas en GitHub ni autoriza mantenimiento, Apply o despliegues.

## Evidencia live de solo lectura

Lectura autenticada de la API GitHub el 2026-12-07. La rama predeterminada es `fix/navigation-community-1.1`.

- El ruleset `28748777` (`DocenteTuc Turso Protection`) está activo solo para `refs/heads/fix/navigation-community-1.1`. Exige PR, al menos una aprobación, descarta revisiones obsoletas, conserva la aprobación adicional para cambios no atribuibles y protege contra borrado/force-push; `bypass_actors` está vacío.
- El ruleset `28923624` (`DocenteTuc Candidate Protection`) está activo solo para `refs/heads/candidate/turso-stage7-consolidated-20261202`. Exige PR, `required_approving_review_count: 0`, el check `audit` con política estricta de rama actualizada, conserva la aprobación adicional condicional para cambios no atribuibles y protege contra borrado/force-push; `bypass_actors` está vacío.
- La API de reglas efectivas confirma los mismos controles por rama. `d1-independence-audit.yml` dispara `audit` en todos los PR hacia la candidata, sin filtro de rutas en `pull_request`.
- PR #16 figura integrado. No había PRs abiertos hacia la candidata al consultar el estado.

La lectura de `bypass_actors` requiere acceso autenticado al ruleset; el endpoint de reglas efectivas por sí solo no publica ese dato. Esta evidencia es puntual y debe repetirse inmediatamente antes de cualquier operación futura. No se modificó ningún ruleset.

## Política que debe conservarse

La configuración live ya coincide con la política autorizada. No cambiarla:

- Default: PR y aprobación independiente (mínimo una), borrado/force-push bloqueados.
- Candidata: PR obligatorio, cero aprobaciones ordinarias obligatorias (permanece la protección condicional para cambios no atribuibles), `audit` obligatorio y rama actualizada, borrado/force-push bloqueados.
- Ambas: cero bypass.

## CI del candidato

`d1-independence-audit.yml` se ejecuta en todo PR cuyo destino sea la rama candidata, sin filtro de rutas. El job estable `audit` ejecuta auditoría, pruebas de preparación y congelación, configuración del Worker, build y smoke test. El filtro de rutas se conserva únicamente para `push`, donde no puede omitir el check de un PR. El ruleset live de la candidata hace obligatorio el contexto `audit` y exige actualizar la rama antes de integrar.

## Integración y despliegue

1. Integrar las correcciones de gates mediante PR normal hacia la candidata; exigir `audit` exitoso y rama actualizada. No se requiere aprobación de rama en la candidata; la aprobación protegida del job Apply sigue siendo independiente.
2. Un cambio posterior en la rama predeterminada requiere otro PR y conserva su aprobación independiente. La integración a la candidata nunca equivale a integrar al default.
3. La corrección del verificador afecta solo scripts/pruebas/CI; no modifica el Worker, su configuración canónica, el manifiesto de release ni las migraciones. No requiere nuevo despliegue del Worker principal.
4. La configuración canónica del Worker principal es `wrangler.cloudflare.jsonc`, indicada por `config/production-release.json`. `wrangler.1.2-web-production.jsonc` se mantiene como espejo verificado por prueba. Se preservan `DB`, assets, el cron productivo `*/5 * * * *`, variables de autenticación/IA y `keep_vars`; no se recrean Durable Objects ni migraciones retirados.
5. Cualquier despliegue futuro requiere autorización productiva separada, SHA/build/pruebas aprobados y revisión read-only de bindings, variables, rutas y Cron. Esta corrección no activa mantenimiento, Apply ni despliegue.

## Verificadores

- `pnpm d1:operational-readiness`: preflight de preparación; solo lectura, no requiere el flag de congelación ni consulta ejecuciones/reglas de GitHub. La salida identifica explícitamente que no verifica el freeze estricto.
- `scripts/verify-d1-writer-freeze.mjs`: verificación estricta para Apply; exige el freeze activo, ausencia de ejecuciones de escritores, gates de workflows, protecciones diferenciadas de ambas ramas y gate efectivo en las siete versiones activas. Default requiere ≥1 aprobación y descarte de revisiones obsoletas; candidata exige exactamente 0 aprobaciones ordinarias, la protección condicional de cambios no atribuibles, `audit` y checks estrictos. Cualquier dato no verificable bloquea. La comprobación de bypass se acredita por lectura autenticada de los rulesets; el endpoint de reglas efectivas no la expone.
