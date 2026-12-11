# Activación controlada de automatizaciones Turso

Este documento es un plan, no una autorización para activar ni evidencia de que
las condiciones se cumplieron. El PR #33 permanece en borrador mientras existan
ejecutores históricos, rutas o configuraciones sin validar.

## Condiciones previas

- Mantener operativo el Worker principal y `D1_TURSO_MIGRATION_FREEZE=true`.
  No desactivar el freeze mientras algún workflow antiguo pueda escribir en D1.
- Integrar selectivamente el código y los workflows en la rama desde la que
  GitHub realmente ejecuta los cron. La base candidata del PR no es esa rama;
  no integrar sus diferencias completas ni saltar protecciones.
- Revisar el código y los bindings de las seis versiones auxiliares desplegadas
  antes de sustituirlas. Las configuraciones `wrangler.sources-production.jsonc`
  y `wrangler.fdci-receiver-production.jsonc` son propuestas cerradas, no una
  prueba de equivalencia con las versiones activas.
- Sustituir los ejecutores históricos fijados por SHA por versiones revisadas,
  manteniendo sus límites de fuente, leases, aprobaciones, estado persistente,
  compare-and-swap y comportamiento ante escrituras ambiguas. Definir y probar
  explícitamente la transición de SHA del ledger sin borrar cola ni confirmados.
- Validar CI completo y pruebas Workerd sin binding D1, incluidos fallos de
  identidad, cuota, credenciales, red, reintentos y aislamiento público/privado.
- Preparar credenciales Turso con mínimo alcance y vencimiento, fuera del
  repositorio; comprobar acceso de escritura necesario y documentar rotación.
  Verificar presupuesto gratuito y sobrecuotas desactivadas antes de cada etapa.

## Secuencia

1. Registrar versiones y configuración actuales sin revelar secretos; comprobar
   salud de portada, autenticación y datos privados. Conservar un procedimiento
   de reversión a la versión previa sin restablecer datos.
2. Desplegar cada auxiliar por separado, sin binding D1, sin cron y con sus gates
   cerrados. Verificar versión, bindings, identidad Turso y rechazo sin permiso.
   Ante cualquier diferencia inesperada, detener la secuencia y mantener cerrado.
3. Para cada fuente, ejecutar un único canario acotado y autorizado. Verificar
   cuotas, apertura y cierre del lease, ACK, ledger y resultados en los destinos
   correctos; confirmar ausencia de escrituras D1. Investigar todo estado incierto
   sin repetir automáticamente una escritura ambigua.
4. Validar recordatorios y push con un canario dirigido exclusivamente al
   dispositivo autorizado. La cola global no sirve como canario dirigido.
   Comprobar deduplicación y no entrega a otros dispositivos antes de habilitar
   el despacho general. Una prueba push individual manual no valida este flujo.
5. Habilitar una automatización o cron por vez, observar una ejecución completa,
   sus límites y salud del servicio. Si falla una comprobación, cerrar esa
   automatización y conservar evidencia y estado para revisión.

Nunca registrar tokens, endpoints de suscripción push ni datos privados en
artefactos o logs. No activar otros cron como efecto lateral de un despliegue.
