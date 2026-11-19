# Inscripciones SIME: corrección integral local

Base: `3236495` (`feat/urgent-training-alerts`). Rama de entrega: `fix/sime-inscriptions-integral`.

## Hallazgos y cambios

- `Todas` y `Finalizadas` dependían de las 400 publicaciones recientes de `/api/public-app`. Ahora consultan el catálogo SIME completo mediante `/api/sime`, con cursor, filtros por junta/carácter y búsqueda por palabras; cada página permanece visible al cargar la siguiente.
- `Para mí` reemplazaba los resultados al avanzar. Ahora acumula por ID. La búsqueda usa las mismas palabras normalizadas que el listado general.
- SIME no aporta un circuito territorial confiable: se ignora en los filtros y en el matching SIME, y el detalle ya no presenta un circuito inferido como dato oficial.
- `Para mí` incluye coincidencias SIME inciertas con dos criterios comprobados, uno de materia o cargo, sin incompatibilidades explícitas y respetando el umbral configurado. Inicio mantiene su criterio estricto. Los pedidos con varios cargos se evalúan por cargo completo.
- `Quitar filtros` conserva la pestaña activa. El estado vacío de la fuente se muestra solo cuando el catálogo SIME realmente no devolvió registros.

## Evidencia local

- 59 pruebas focalizadas: matching, catálogo de 7.200 publicaciones, búsqueda, sincronización SIME, alias y seguimiento privado; todas pasaron.
- 23 pruebas adicionales de navegación, estados, Inicio y ciclo de vida; todas pasaron.
- Nueva prueba sobre 501 publicaciones SIME: recorre las cuatro juntas y ambos estados, encuentra registros fuera de la selección inicial, busca cargo/materia en distinto orden y verifica IDs únicos.
- `tsc --noEmit` y ESLint de archivos modificados: sin errores.
- `scripts/verify-sime-local.mjs` con fuente sintética y D1 efímera: primera ejecución crea una publicación visible en la consulta pública; la segunda no escribe ni duplica.

## Pendientes de integración

- Integrar este commit sobre la rama que contiene la sincronización productiva incremental de 48 registros diarios. Esta rama de base conserva una versión anterior del importador; no se modificaron scripts, Cron ni configuración productiva.
- Verificar con datos oficiales ya sincronizados por junta y hacer revisión visual en un entorno de prueba antes de desplegar. No se consultó la fuente remota ni se ejecutó una importación remota.
