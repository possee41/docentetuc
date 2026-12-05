# Auditoría de independencia respecto de D1

## Alcance y ejecución

Auditoría local, sin red ni credenciales: recorre imports locales desde cada ruta API y busca accesos runtime a `getD1`, `getDb`, `env.DB` y módulos de base de datos. También inventaría bindings/Cron de Wrangler, workflows con referencias a recursos D1 y scripts que acceden a D1.

```sh
pnpm audit:d1-independence
pnpm test:d1-independence
```

El modo estricto está disponible para una configuración independiente futura; debe fallar mientras el proyecto conserve el binding actual:

```sh
node scripts/d1-independence-audit.mjs --assert-independent
```

## Hallazgos reproducibles

- El repositorio no define una variante independiente: `.openai/hosting.json` contiene `d1: "DB"`; `wrangler.cloudflare.jsonc` vincula `DB` a `docentetuc-db`.
- El análisis transitivo recorre 43 rutas API y encuentra un camino que puede alcanzar D1 en las 43. Hay dependencias compartidas a través de `db/index.ts`, `db/d1.ts`, `lib/current-user.ts` y `lib/community-route.ts`, además de rutas con consultas directas. Es una clasificación estática; no significa que toda petición ejecute SQL ni que D1 sea obligatorio en cada ruta.
- Better Auth y los datos privados tienen backend Turso opcional. La prueba integrada `lib/private-domain-independence.integration.test.ts` usa un binding D1 que lanza ante cualquier acceso y valida identidad/sesiones, preferencias, guardados, avisos, comunidad y roles contra libSQL local. D1 sigue siendo el modo predeterminado.
- Los lectores públicos pueden seleccionar Turso en las rutas adaptadas y fallar con `503` cuando falta su origen. La prueba de pérdida de D1 incluida aquí no demuestra cobertura de todos los lectores, filtros ni rutas públicas.
- `wrangler.cloudflare.jsonc` mantiene Cron `*/5 * * * *`. El wrapper puede despachar tareas sin binding D1 si se seleccionan los almacenes Turso; la cobertura local de retención/push y los límites por tarea están en `lib/scheduled-task.test.ts` y `workers/automation-turso.test.mjs`. Esto no prueba cuotas reales ni elimina el binding del Worker web.
- Se detectan 20 workflows con referencias a D1 o recursos, 28 componentes de importación/runner/gateway, 15 módulos Worker y 17 scripts con patrones D1. El informe expone permisos declarados; la auditoría nueva requiere solo `contents: read` y desactiva credenciales persistentes del checkout. El inventario no ejecuta esos procesos.

## Protecciones añadidas

- Grafo transitivo de módulos de cada API route con aliases `@/` e imports relativos.
- Baseline con huella SHA-256 del inventario de rutas, módulos alcanzables, bindings, Cron, workflows/permissions y scripts D1. Una variación requiere revisión explícita de la referencia.
- Prueba runtime de pérdida de D1 en la ruta de catálogo público y prueba del Cron con despacho deshabilitado.
- Workflow GitHub Actions de solo lectura en `push` y `pull_request` cuando cambian rutas, módulos, bindings, scripts o workflows.

La huella de baseline corresponde a este candidato y no representa autorización para usar D1; solo registra dependencias observadas para detectar cambios. Una variación requiere revisión antes de actualizarla.

## Límites conocidos

La auditoría detecta imports estáticos locales y patrones de acceso nombrados; no resuelve código generado, imports calculados, aliases nuevos distintos de `@/`, ni SQL enviado indirectamente a un servicio HTTP. Si cambia el mecanismo de acceso a datos o la estructura del repo, hay que ampliar el detector antes de actualizar el baseline.

El auditor es una comprobación estática y no prueba el funcionamiento integral de la aplicación sin D1. Este candidato todavía conserva el binding, los caminos heredados y módulos con accesos D1; el modo estricto debe permanecer bloqueado hasta retirar esas dependencias y probarlas de extremo a extremo.
