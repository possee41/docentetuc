# Comunicados — guarda de cuota D1 compartida

## Cambios preparados en el candidato local

La guarda `scripts/check-d1-free-budget.mjs` ahora consulta
`d1AnalyticsAdaptiveGroups`, agrupado cada quince minutos y sin filtro por
database ID. Así suma las filas leídas/escritas de todas las bases de la cuenta
D1, que comparten los límites Free. Requiere una respuesta completa con grupos
y timestamps válidos, y bloquea ante errores GraphQL/HTTP, respuesta vacía,
truncamiento en 10.000 grupos, timestamp futuro o métrica de más de 30 minutos.
No trata una consulta fallida como consumo cero y no escribe en D1.

La proyección conserva este presupuesto antes de autorizar una corrida:

| Reserva | Lecturas | Escrituras |
|---|---:|---:|
| Tope de esta corrida | 100.000 | 10.000 |
| Reserva operativa web | 1.500.000 | 20.000 |
| Otros consumidores/concurrencia | 1.000.000 | 20.000 |
| Retraso/intervalo no observado de Analytics | 500.000 | 10.000 |

Con los límites D1 Free observados por Cloudflare (5.000.000 lecturas y
100.000 escrituras diarias), la guarda permite continuar solo si los valores
actuales más estas reservas permanecen estrictamente bajo el límite. La
reserva web de 1,5 M supera en más del doble las 652.792 lecturas observadas
fuera del pico de la importación histórica. La reserva de concurrencia no es
un lock distribuido: absorbe consumo de otras funciones hasta ese margen.

El límite operativo de frescura de 30 minutos es una decisión conservadora del
candidato; Cloudflare no publica aquí un SLA de demora de D1 Analytics. Si la
telemetría se demora más, la ejecución se bloquea y requiere reintento tras una
nueva lectura válida. El trigger schedule sigue desactivado.

## Flujo GitHub Actions

- El job `preflight` conserva `contents: read` y `actions: read` para validar
  SHA/cabeza y leer el environment de GitHub.
- `quota` obtiene el secreto de Analytics solo desde el environment
  `juntas-production`, lo entrega únicamente al paso del checker y no recibe el
  secreto de importación de Juntas.
- `maintain` depende del éxito del job `quota` cuando `preflight_only=false`.
  Si falta el token o Analytics no acredita headroom, el runner no arranca ni
  abre concesión. El camino `preflight_only=true` sigue siendo de solo lectura y
  no necesita el token de Analytics.
- El job de importación conserva su cap de 100.000 filas leídas, el máximo de
  25 solicitudes oficiales y 20 publicaciones; el cierre de concesión sigue en
  `always()`.
- La concurrencia GitHub serializa las ejecuciones de este workflow. La reserva
  de otras funciones cubre el consumo que no comparte esa concurrencia.

GitHub Actions `GITHUB_TOKEN` no autentica Cloudflare. El checker necesita un
token Cloudflare separado. La configuración mínima del operador es:

1. Crear un token custom de Cloudflare con permiso **Account → Account
   Analytics → Read**, limitado al account de DocenteTuc
   (`6bbc3dae7e111660f0c835677ceffb69`). No agregar D1 Read/Write, Workers,
   Zones ni permisos de escritura. Definir una expiración y una rotación.
2. En GitHub, abrir `possee41/docentetuc` → **Settings → Secrets and variables →
   Actions → Environments → juntas-production → Environment secrets**.
3. Crear el secreto `CLOUDFLARE_API_TOKEN` y pegarlo directamente allí. No
   incluir el valor en chat, variables de texto, archivos ni logs.
4. Confirmar que el workflow aprobado y su `COMUNICADOS_APPROVED_SHA` apunten a
   la misma revisión publicada de este candidato antes de iniciar un dispatch.

La lectura actual de secretos del environment encontró solamente
`JUNTAS_IMPORT_SECRET`; `CLOUDFLARE_API_TOKEN` todavía no está configurado.
Wrangler OAuth pudo consultar Insights interactivamente, pero eso no habilita
la autenticación de GitHub Actions.

## Verificación local del candidato

Prueba sintética del checker: Analytics reciente suficiente permite la corrida;
datos faltantes, atrasados, futuros, incompletos, truncados, GraphQL/HTTP fallido
y presupuesto insuficiente bloquean. La prueba confirma que la query no filtra
por una sola base y que usa la fecha UTC actual. También valida que el token no
se usa sin valor y que no se imprimen respuestas crudas de la API.

Suite focalizada: `node --experimental-strip-types --test
scripts/check-d1-free-budget.test.mjs scripts/comunicados-production.test.mjs`
— **24/24 aprobadas**. La suite completa `lib/*.test.ts` (612/612) corresponde
al runner previo, que no cambió. No se ejecutó importación ni escritura
productiva para esta validación.

## Activación de una comprobación real

Queda pendiente la creación/configuración del secreto anterior y la publicación
aprobada de este candidato. Tras esos pasos y una autorización específica de
escritura productiva, esperar a que venza el refresh de Comunicados y ejecutar
un solo `workflow_dispatch` con SHA exacto y `preflight_only=false`. El job de
cuota debe registrar consumo agregado, timestamp de frescura y margen calculado
sin registrar token. Solo entonces el job `maintain` puede correr. Revisar su
resumen de lecturas/escrituras y confirmar siete raíces OK, IDs y checkpoints
preservados, cero duplicados, lease cerrado y endpoints web saludables. Ante
frescura o margen insuficientes, no se inicia; no repetir ese día hasta obtener
telemetría reciente y una nueva autorización operativa.
