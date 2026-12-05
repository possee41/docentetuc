# Auditoría de independencia respecto de D1

## Alcance y ejecución

Auditoría local, sin red ni credenciales: recorre imports locales desde cada ruta API y busca accesos runtime a `getD1`, `getDb`, `env.DB` y módulos de base de datos. También inventaría bindings/Cron de Wrangler, workflows con referencias a recursos D1 y scripts que acceden a D1.

```sh
pnpm audit:d1-independence
pnpm test:d1-independence
```

El modo estricto valida el runtime local independiente: requiere una configuración Turso sin binding D1, todas las rutas clasificadas por adaptadores revisados y las guardas de Cron. Los bindings heredados aparecen separados como transición o canary:

```sh
node scripts/d1-independence-audit.mjs --assert-independent
```

## Hallazgos reproducibles

- El repositorio no define una variante independiente: `.openai/hosting.json` contiene `d1: "DB"`; `wrangler.cloudflare.jsonc` vincula `DB` a `docentetuc-db`.
- El análisis transitivo recorre 43 rutas API y encuentra un camino que puede alcanzar D1 en las 43. Hay dependencias compartidas a través de `db/index.ts`, `db/d1.ts`, `lib/current-user.ts` y `lib/community-route.ts`, además de rutas con consultas directas. Es una clasificación estática; no significa que toda petición ejecute SQL ni que D1 sea obligatorio en cada ruta.
- Las referencias se separan para revisión en: rutas/runtime con posible camino D1; adaptadores que pueden seleccionar Turso; bindings y workflows de transición; y herramientas locales de prueba, benchmark, auditoría o migración. Un adaptador dentro del grafo no demuestra por sí solo que todos los flujos de una ruta sean independientes: el inventario mantiene esos caminos visibles.
- Better Auth y los datos privados tienen backend Turso opcional. La prueba integrada `lib/private-domain-independence.integration.test.ts` usa un binding D1 que lanza ante cualquier acceso y valida identidad/sesiones, preferencias, guardados, avisos, comunidad y roles contra libSQL local. D1 sigue siendo el modo predeterminado en producción.
- Los lectores públicos seleccionan Turso en las rutas adaptadas y devuelven `503` si su origen no responde; el smoke integrado valida búsqueda y Noticias con filas sintéticas y valida el `503` ante una caída simulada.
- `wrangler.cloudflare.jsonc` conserva binding D1 y Cron de transición. `wrangler.d1-independent.local.jsonc` selecciona ambos backends Turso y no declara binding D1 ni Cron. El smoke integrado ejecuta Workerd con SQLite sintético por Hrana HTTP local; prueba Inicio, búsqueda, Noticias, estado de Better Auth, retención y push. Comprueba que métricas ausentes bloqueen antes de acceder a SQL. Los contadores de la API de consumo son sintéticos, no mediciones reales de Turso.
- Se detectan 20 workflows con referencias a D1 o recursos, 28 componentes de importación/runner/gateway, 15 módulos Worker, 11 scripts operativos/locales con patrones D1 y 7 pruebas históricas con referencias D1. El informe expone permisos declarados; la auditoría nueva requiere solo `contents: read` y desactiva credenciales persistentes del checkout. El inventario no ejecuta esos procesos.

## Protecciones añadidas

- Grafo transitivo de módulos de cada API route con aliases `@/` e imports relativos.
- Configuración Wrangler local sin binding D1 ni Cron. Ejecutar `pnpm build` y luego `pnpm test:d1-independent-workerd`; usa datos sintéticos, no requiere conexión ni credenciales remotas.
- Baseline con huella SHA-256 del inventario de rutas, módulos alcanzables, bindings heredados, Cron, workflows/permissions y scripts D1. Las rutas API se clasifican como adaptadores condicionales o rutas sin clasificar; estas últimas bloquean el modo independiente.
- Prueba runtime de pérdida de D1 en la ruta de catálogo público y prueba del Cron con despacho deshabilitado.
- Workflow GitHub Actions de solo lectura en `push` y `pull_request` cuando cambian rutas, módulos, bindings, scripts o workflows.

La huella de baseline corresponde a este candidato y no representa autorización para usar D1; solo registra dependencias observadas para detectar cambios. Una variación requiere revisión antes de actualizarla.

## Límites conocidos

La auditoría detecta imports estáticos locales y patrones de acceso nombrados; no resuelve código generado, imports calculados, aliases nuevos distintos de `@/`, ni SQL enviado indirectamente a un servicio HTTP. Si cambia el mecanismo de acceso a datos o la estructura del repo, hay que ampliar el detector antes de actualizar el baseline.

El smoke Workerd cubre las rutas enumeradas, no todas las rutas ni el servicio oficial Turso: el servidor simula el subconjunto Hrana usado por estos flujos. La prueba del binding D1 rechazante de `lib/private-domain-independence.integration.test.ts` corre en integración Node, no como binding dentro de Workerd. El modo estricto acredita configuración y clasificación estática. Persisten además importadores/transiciones y editores administrativos cuyo propietario de escritura debe revisarse antes de retirar D1.
