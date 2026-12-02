# Etapa 5 — preparación de la transición híbrida

Fecha: 2 de diciembre de 2026. Rama: `feat/turso-secondary-db`. Esta entrega prepara código y migraciones locales; no consulta D1 productiva, no exporta registros reales, no aplica migraciones remotas, no despliega y no configura cron.

## Cambios implementados

- `/api/personalized` obtiene las publicaciones desde el backend público seleccionado. El perfil se sigue leyendo en D1.
- `/api/app` lee en D1 las relaciones privadas por usuario y luego hidrata sus IDs desde el catálogo seleccionado. No envía IDs de usuario ni relaciones a Turso. Las acciones de guardar/seguir/agenda y los perfiles continúan en D1; la validación de publicaciones de vacantes y capacitaciones y la salud de fuentes pueden leerse desde Turso.
- La IA recupera publicaciones y estado público de fuentes desde el catálogo seleccionado. Perfil, límites de uso, agenda, seguimiento y sesión continúan privados en D1.
- `/api/sync` devuelve salud desde el catálogo público seleccionado tras autenticar; no inicia importadores.
- Los errores de sesión ausente siguen siendo 401. Fallas conocidas de D1/libSQL, bloqueo SQLite y backend de autenticación se clasifican como indisponibilidad 503 en rutas protegidas; no invalidan ni borran sesiones/datos.
- `migrations/0036_turso_public_catalog_outbox.sql` agrega un outbox D1 para publicaciones públicas. Triggers en la transacción del importador registran upserts, cambios de elegibilidad y eliminaciones con el ID estable. No copia tablas privadas. No se aplicó.
- `workers/turso-public-catalog-outbox.mjs` procesa hasta 100 eventos idempotentes por lote, verifica el presupuesto organizacional Turso antes de leer D1, valida el payload público, aplica primero el lote remoto y recién entonces confirma los eventos en D1. Si el acuse D1 falla, el evento queda para reintento; los upserts usan hash y los IDs estables. Tiene límites locales por lote y está deshabilitado salvo activación explícita. `wrangler.turso-outbox-canary.jsonc` no tiene cron y apunta a un binding ficticio.

Las tablas `news_items`, `news_sources`, revisiones de Padrones y checkpoints siguen usando la reconciliación preparada. El outbox nuevo cubre `publications`; falta extender el journal a esas proyecciones si su coste de reconciliación D1 resulta material. El consumidor no se puede ejecutar contra producción mientras falte la migración remota, presupuesto D1 fresco y una ejecución autorizada. Sin cron ni cambios de importadores en producción, no altera las actualizaciones actuales.

## Pruebas locales ejecutadas

- `pnpm exec tsc --noEmit`: pasó.
- Pruebas focalizadas del catálogo, control de recursos, clasificador de autenticación, resolución de identidad y lectura de publicaciones personales: 22/22 pasaron.
- Prueba del outbox con cliente Turso simulado: 4 casos pasaron; upsert, delete, bloqueo por cuota y privacidad ante payload sensible. El caso de acuse D1 fallido comprobó que no se confirma el evento.
- Prueba SQLite local de `0036`: 1 caso pasó; alta, actualización, tombstone, IDs estables y exclusión de clase privada/canónica.
- `pnpm test`: 632/634 aprobadas. Se actualizaron las aserciones estáticas de `/api/sync` para exigir el adaptador público. Las únicas dos fallas son del guard de promoción de producción: rechaza correctamente la migración D1 nueva porque aún no está autorizada para release (`UNAUTHORIZED_MIGRATION_CHANGE`). El árbol estaba limpio al repetir la suite después del commit. No se usó ese guard para desplegar.

No se repitieron benchmarks remotos ni se consultó el panel Turso. Las mediciones de Etapa 3/4 conservan su alcance sintético y sus límites en [`TURSO_STAGE3.md`](./TURSO_STAGE3.md) y [`TURSO_STAGE4.md`](./TURSO_STAGE4.md).

## Consumo y ahorro: estimación sin métricas productivas

La prueba sintética anterior de 10.000 publicaciones produjo aproximadamente 20.402 cambios entre carga y limpieza; el panel llegó a mostrar 181.645 filas escritas acumuladas durante el benchmark, valor que no se atribuye a producción ni se reutiliza como tasa lineal. La latencia y bytes de Etapas 3/4 tampoco equivalen a CPU o filas facturables.

El outbox nuevo aporta una fila escrita en D1 por cambio público elegible, y una fila escrita en Turso por upsert/delete; agrega además dos actualizaciones de lock Turso por lote. Como orden de magnitud, 100.000 cambios al mes representan cerca de 100.000 writes Turso de contenido y unos 2.000 writes de lock en lotes de 100 (≈1,02 % de los 10 millones Free). Un millón de cambios serían ≈1,02 millones (≈10,2 %). Al 75 % de la cuota, la guarda debe parar; el margen interno equivale a unos 7,35 millones de cambios mensuales antes de contar la carga inicial, otras tablas y verificaciones. Es una proyección aritmética del diseño, no un consumo medido.

La lectura Turso depende de `rows_read` reales de cada consulta, no del tamaño del JSON: 100.000 consultas que lean 400 filas serían 40 millones (8 % de 500 millones); si cada una leyera 4.000 serían 400 millones y la guarda de 75 % las detendría antes. El selectivo real depende de índices, filtros, lookahead y paginación. No hay conteo productivo permitido, por eso no afirmo ahorro porcentual de D1 total. Cuando Turso ya responda las rutas públicas, estas lecturas públicas salen de D1; el reconciliador/outbox transitorio todavía consume writes D1 y la autenticación/datos privados permanecen allí.

## Límites operativos actuales

- Turso org usage y la guarda Free ya fueron validados en Etapa 4; no se repiten aquí. La protección Turso solo confirma el presupuesto Turso. La protección central Cloudflare continúa obligatoria por separado.
- En la evidencia previa, el preflight combinado de Turso pasó pero Cloudflare no pudo entrar al environment desde `feat/turso-secondary-db`; la regla de rama del environment lo bloqueó. El preflight Cloudflare autorizado más reciente encontró lecturas D1 desactualizadas, por lo que `safeToStart=false`. No se debe ejecutar el reconciliador ni el outbox con D1 real hasta que el preflight central confirme cuota reciente y margen.
- El requisito USD 0 sigue dependiendo del plan Free y sobrecuotas deshabilitadas en Turso y de los topes gratuitos de Cloudflare. Ninguna guarda de Turso sustituye la cuota D1.
- La indisponibilidad de D1 ya no debe bloquear búsquedas/listados públicos cuando `PUBLIC_APP_BACKEND=turso` y sus credenciales/configuración estén presentes. Iniciar sesión y funciones que leen/escriben estado personal siguen necesitando D1 por diseño. El catálogo público no filtra a D1 automáticamente si Turso falla.
- La copia del catálogo no tiene una cadencia habilitada. Para inscripciones inmediatas, el objetivo es publicar el delta luego de cada importación de fuente y medir el desfase por fuente; no sirve prometer seis horas. El outbox vuelve recuperable el delta tras un corte, pero todavía falta programar/autorizar su consumidor y acordar latencia operativa.

## Fuente de verdad y destino

En esta etapa D1 sigue siendo la fuente de verdad de publicaciones porque los importadores actuales confirman allí. Turso es una réplica pública. El outbox evita una lectura completa D1 por cada cambio futuro, pero no elimina por sí solo toda dependencia de D1 ni convierte a Turso en propietario. Para la fuente de verdad final, cada recolector debe poder confirmar en Turso los registros normalizados, IDs y tombstones; la transición de propietario debe ser por catálogo y mantener en D1 solo relaciones privadas que referencian el mismo ID. No mantener indefinidamente doble escritura desde el mismo importador.

La migración inicial todavía requiere un procedimiento aparte de extracción controlada y verificación. En esta etapa no se consultó D1, por lo que no hay datos, conteos ni hashes reales disponibles para importar o comparar. Las noticias editoriales, documentos/revisiones de Padrones y checkpoints necesitan el mismo contrato incremental antes de considerar completa la cobertura de escritura.

## Procedimiento propuesto de transición

1. **Preflight**: el operador confirma costo USD 0, Free, sobrecuotas apagadas y periodo/cuotas de Turso. El preflight central Cloudflare debe correr desde una rama autorizada y marcar `safeToStart=true` con métricas D1 recientes. Si cualquiera falla o está stale, detenerse sin leer datos.
2. **Preparar canary aislado**: completar revisión de seguridad, migrar `0036` solo en un entorno aprobado, verificar identidad/índices y fijar límites de lote bajos. No usar `docentetuc-public-test` para datos productivos.
3. **Carga inicial por catálogo**: autorización explícita posterior para exportar un catálogo a la base aprobada. Calcular conteos, IDs únicos, huellas de filas públicas y lista de exclusión; nunca exportar perfiles, cuentas, sesiones ni relaciones. Cargar por lotes reintentables y comparar conteos/hash y filas muestra.
4. **Canary de delta**: iniciar primero un catálogo de baja criticidad. Activar triggers tras la carga inicial y consumir outbox con ambos preflights vigentes. Verificar que el mismo ID se actualiza una vez, los tombstones se aplican y el acuse solo borra eventos tras confirmar Turso. Registrar retraso desde fin del importador y contadores Turso antes/después.
5. **Lectura**: cambiar una sola ruta pública a Turso; validar filtros, cursores, detalles, frescura y 503 ante endpoint inaccesible. Mantener rutas privadas en D1. Aumentar cobertura por fuente/catálogo solo con margen bajo el umbral interno de 75 %.
6. **Propiedad final**: adaptar el importador para que Turso sea destino canónico público; validar reintentos y consistencia de IDs antes de desactivar la proyección D1. No duplicar escrituras indefinidamente.

## Rollback

Antes de mover la fuente de verdad, volver `PUBLIC_APP_BACKEND=d1` restaura lecturas públicas D1, pero solo con cuota Cloudflare fresca suficiente. No hacer fallback automático a D1 en fallas de Turso.

Para el outbox, desactivar `TURSO_OUTBOX_SYNC_ENABLED` detiene consumo y conserva la cola en D1. Si Turso confirmó pero el acuse falló, volver a consumir es seguro por IDs y hashes. No borrar la cola ni tablas durante rollback. Después de convertir Turso en dueño del catálogo, restaurar escrituras a D1 solo con un procedimiento de reconciliación inversa por IDs/tombstones y validación de cuotas; no se implementa una migración destructiva inversa.

## Condiciones pendientes para la primera migración productiva

- Rama autorizada para encadenar ambas protecciones; preflight Cloudflare fresco, `safeToStart=true`, y margen confirmado por el operador. Hoy no se cumple.
- Autorización expresa para consultar/exportar un catálogo productivo y aplicar una migración D1 aditiva; hoy no está autorizada.
- Validación del outbox sobre todas las variantes de importadores, carga inicial con reconciliación, operación a mitad de lote y cola acumulada.
- Journal incremental para Noticias, revisiones y checkpoints públicos.
- Token Turso de escritura limitado a la base y tablas públicas; la guarda de plataforma conserva solo lectura. No pedirlo en esta etapa.
- Definición aprobada de propietario por catálogo, cadencia/latencia máxima SIME y capacitaciones, métricas/alertas y criterio de vuelta.
- Commit y SHA de esta entrega aún deben publicarse en la rama independiente; publicación no equivale a deploy.
