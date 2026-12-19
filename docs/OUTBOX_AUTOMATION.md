# Outbox de Noticias: drenaje automático

El catálogo público se actualiza desde `turso_public_catalog_outbox`
(`docentetuc-private-prod`) mediante el consumidor existente
`workers/turso-public-catalog-outbox.mjs`.

## Componente desplegado

- Worker: `docentetuc-outbox-1-2`
  (`https://docentetuc-outbox-1-2.possee41.workers.dev`).
- Cron: `*/10 * * * *` (cada 10 minutos).
- Configuración versionada: `wrangler.turso-outbox-production.jsonc`.
- Alcance: todos los tipos de evento del outbox; los upserts son idempotentes
  por hash y los borradores privados nunca se proyectan.

Variables públicas:

- `TURSO_OUTBOX_SYNC_ENABLED=true`
- `AUTH_DATABASE_BACKEND=turso`
- `TURSO_PRIVATE_DATABASE_URL`, `TURSO_DATABASE_URL`
- `TURSO_ORGANIZATION_SLUG=possee41`

Secretos de Cloudflare (no se guardan en el repositorio):

- `TURSO_PRIVATE_AUTH_TOKEN` (lectura del outbox y borrado del acuse)
- `TURSO_SYNC_AUTH_TOKEN` (escritura del catálogo público)
- `TURSO_PLATFORM_READ_TOKEN` (control de cuota gratuita antes de escribir)

## Comportamiento

1. Verifica el presupuesto gratuito de Turso (`checkTursoFreeResourceBudget`).
2. Toma hasta 100 eventos, valida el payload público y aplica el lote remoto.
3. Recién después borra los eventos confirmados del outbox privado.
4. Si falla la escritura o el acuse, los eventos permanecen para el siguiente
   ciclo. El lease de 10 minutos evita ejecuciones simultáneas.

## Corrección aplicada

`crypto.randomUUID` se invocaba sin receptor y Workerd rechazaba la llamada con
`Illegal invocation`. Ahora se usa un envoltorio explícito
(`() => crypto.randomUUID()`), lo que permite ejecutar el consumidor tanto en
Workers como en Node.

## Verificación

- Invocación local del handler con las mismas variables y secretos: `status=ok`.
- Evento de prueba insertado en el outbox y drenado por el cron desplegado.
- `news_sync_status` de la base pública refleja el estado privado.
