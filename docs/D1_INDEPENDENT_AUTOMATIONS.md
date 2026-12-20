# Automatizaciones sin D1

Base: candidato Turso `d2d08e6` (incluye `819737f`, traslado previo de coordinación de importaciones). Este trabajo no leyó ni cambió servicios productivos.

## Contrato y almacenamiento

Las automatizaciones conservan sus rutas HTTP y cargas de trabajo. Se reemplaza únicamente el almacén de coordinación cuando `AUTH_DATABASE_BACKEND=turso`:

| Estado | Almacén Turso | Escritor de publicaciones |
|---|---|---|
| Identidad del gateway, leases y control de automatización | Turso privado | — |
| Cursor/checkpoint FDCI y checkpoint de Juntas | Turso privado | — |
| Catálogo, recibos y propiedad por fuente | Turso público | Importador ya existente, vía owner por catálogo |
| Estado público de sincronización | Turso público | Integración existente del catálogo |

Los importadores siguen llamando los mismos endpoints (`import-identity`, `import-gate`, `fdci-checkpoint`, `juntas-checkpoint` y las rutas de importación) y conservan su lógica de extracción, normalización y reintento. El gateway valida identidad, lease y propietario Turso; no reimplementa el importador. La selección Turso falla cerrada si faltan credenciales, identidad o propiedad de escritura. No hay fallback silencioso a D1. D1 sigue disponible como backend heredado cuando Turso no está seleccionado.

En Turso, el gateway común crea el cliente privado y verifica el presupuesto una vez por solicitud entrante. La delegación interna de FDCI ahora reutiliza esa misma instancia de gateway, base privada y comprobación, sin abrir una segunda conexión ni repetir dos consultas de uso de la organización por suboperación. El receptor de Noticias recibe el mismo almacén privado por la inyección ya existente.

Los cambios funcionales de este worktree son acotados: esa reutilización en la delegación y pruebas de ciclo FDCI sin binding D1; además, el wrapper del Cron se extrajo a `createScheduledHandler` para poder verificarlo con entorno Turso sin `DB`.

## Consistencia y recuperación

- La apertura FDCI cambia el control de automatización y crea la lease en un solo `batch` de escritura del almacén privado. Las solicitudes concurrentes no pueden obtener dos propietarios.
- Una re-apertura por el mismo propietario devuelve la lease existente y conserva su vencimiento. Otro propietario recibe conflicto.
- Los checkpoints comparan `revision`, cursor y lease activa antes de actualizar. Un ACK perdido se recupera leyendo la revisión persistida; una revisión antigua no avanza dos veces.
- Las escrituras del catálogo siguen usando las claves idempotentes y los hashes del importador existente. El estado de coordinación privado no duplica los datos públicos.
- Una lease expirada rechaza nuevas mutaciones. La automatización FDCI ante una respuesta ambigua queda en `HALTED` y requiere reautorización operativa en un slot posterior; no reintenta automáticamente una publicación cuyo ACK se perdió.
- La purga de Comunidad es idempotente y limita cada ejecución a 25 comentarios y 25 publicaciones. El despacho push limita cada ejecución a dos entregas. Los intentos de entrega usan claves únicas, backoff y tope de tres intentos por destino/evento.

### Requisitos de configuración para Cron

`scripts/worker-entry.mjs` solo despacha `1 * * * *` a retención y `2-57/5 * * * *` a push; no lee D1. Retención resuelve el almacén privado con `getPrivateD1()` (que selecciona el backend Turso); push requiere también lector público Turso para títulos del catálogo. Para operación sin binding D1, configurar al menos `AUTH_DATABASE_BACKEND=turso`; en push, `PUBLIC_APP_BACKEND=turso` y las credenciales/selección del catálogo público deben estar disponibles. Retención no toca el catálogo público.

El `DB` de Cloudflare puede permanecer definido en el manifiesto mientras existan rutas web heredadas; estas tareas programadas no lo usan en modo Turso. La independencia completa del Worker web no se afirma en este cambio.

## Presupuesto Free y límites operativos

La tabla de precios oficial consultada el 4 de diciembre de 2026 publica para Free: 500 millones de filas leídas/mes, 10 millones escritas/mes, 5 GB de almacenamiento y 3 GB de sincronización ([Turso Pricing](https://turso.tech/pricing)). La comprobación de recursos existente calcula el consumo agregado de la organización y bloquea al 75 % por defecto, si falta una métrica, no se puede comprobar el plan o los overages están habilitados. Ese guard se usa antes de la automatización/gateway Turso. El colchón operativo restante hasta el límite nominal es 25 %; las bases públicas y privadas comparten el mismo presupuesto de organización.

Proyección de disparadores para un mes de 31 días (aritmética de las expresiones cron, no consumo medido):

| Tarea | Frecuencia | Ejecuciones/mes | Límite por ejecución | Máximo lógico mensual |
|---|---:|---:|---:|---:|
| Retención | 1/h | 744 | Hasta 25 comentarios y 25 publicaciones; 4 sentencias en un batch | Hasta 18.600 comentarios + 18.600 publicaciones (37.200 registros máximos; no equivale a filas físicas facturadas) |
| Push | 12/h | 8.928 | 2 entregas | 17.856 intentos de entrega |
| Total Cron | — | 9.672 | — | No incluye API/webhook externos ni lecturas del cliente |

La proyección no atribuye filas físicas leídas/escritas ni bytes de sincronización: el adaptador libSQL no expone esos contadores por sentencia. No se simula que sean cero. Deben observarse en la API de uso de Turso antes de habilitar automatizaciones persistentes y mantenerse bajo el 75 % agregado; no se consultó ninguna métrica productiva en este trabajo. El gateway de importación y los owners públicos verifican el presupuesto antes de operar. El Cron de retención/push no llama esa API en cada tick; aplica sus topes por lote, así que su activación requiere revisar el saldo agregado en Turso y conservar un mecanismo operativo para pausar esos Cron antes del 75 %. El límite de dos envíos por tick y las páginas acotadas de retención limitan el trabajo por invocación, pero no reemplazan el preflight de cuenta.

## Validación local

Se añadieron pruebas SQLite/libSQL locales; no usan la red ni D1 remota:

- `workers/automation-turso.test.mjs`: ciclo de apertura, reintento idempotente, bloqueo de segundo propietario, lectura/avance/finalización de checkpoint, cierre y finalización de control con `DB` ausente; también confirma que presupuesto bloqueado no abre conexión Turso.
- `workers/source-import-gateway.test.mjs`, `workers/juntas-checkpoint-gateway.test.mjs` y `workers/news-only-gateway.test.mjs`: identidad, leases y checkpoint Juntas sin D1.
- `lib/scheduled-task.test.ts`: Cron reenvía la tarea con backend Turso y sin binding D1; conserva pruebas de expresiones, pausa de push, tarea retirada y fallo aislado por tarea.

Resultado enfocado: **8/8 pruebas aprobadas**. No mide cuota remota, latencia Cloudflare/Turso, CPU de producción, volumen real de los Cron ni despliega automatizaciones. La ejecución local necesitó resolver `@libsql/client` desde dependencias ya presentes en el otro checkout; no se instaló ningún paquete. El resolvedor temporal usado para esa ejecución se eliminó del worktree.

## Estado y riesgos

El contrato de aplicación es compatible con los importadores existentes y esta modificación no los duplica ni cambia sus mensajes. La prueba cubre el ciclo de coordinación con un archivo libSQL sintético y ausencia real del binding `DB`; no valida concurrencia distribuida en el servicio Turso ni el comportamiento ante una interrupción de red real. D1 todavía está declarado en `wrangler.cloudflare.jsonc` porque el Worker mantiene consumidores web heredados. No se elimina el binding ni se activa el modo Turso en ningún entorno.

Antes de activación hace falta una integración aprobada en el Worker destino, con credenciales/roles separados, identidad sembrada en el almacén privado, propietario por catálogo en Turso público, migraciones Turso aplicadas solo a recursos autorizados y una lectura verificable del margen mensual agregado. Este candidato no se desplegó.
