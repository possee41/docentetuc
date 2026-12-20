# DocenteTuc Admin 1.0 — Segunda etapa: gestión operativa e incidencias

**Estado:** candidata local en revisión. **No desplegada en producción.**
**Base visual:** se conserva el diseño, identidad, colores, navegación lateral y temas aprobados de la primera candidata (`e71eec0`).
**Producción:** sin cambios ni migraciones aplicadas.

## 1. Capacidades operativas implementadas

### Centro de incidencias
Nueva sección **Centro de incidencias** en la navegación lateral. Detecta problemas reales a partir de las bases privada y pública de Turso/D1 y del estado de configuración, sin inventar causas:
- Fuentes con recorrido parcial, error de red, actualización antigua o sin verificación.
- Recolección automática de Noticias fallida, parcial o sin éxito reciente.
- Noticias candidatas o aprobadas pendientes de publicación.
- Bloqueo de importación de Noticias vencido por una importación interrumpida.
- Entregas de notificaciones push con error.
- Desfasaje entre Noticias publicadas en la base privada y el catálogo público.
- Moderación de Comunidad pendiente.

Cada incidencia muestra: qué ocurrió, cuándo, servicio afectado, impacto sobre usuarios, causa confirmada o pendiente de diagnóstico, gravedad, evidencias, posibles soluciones, clasificación, acciones disponibles y resultado de intervenciones. Clasificaciones: **Solucionable desde Administración**, **Requiere configuración**, **Externo al sistema**, **Requiere programación** e **Incidencia resuelta** (las resueltas quedan en el historial auditado). No se presentan hipótesis como causas definitivas.

### Operaciones reales y auditadas
Ruta nueva `POST /api/admin/operations` con lista blanca estricta de acciones, autorización de administrador, mismo origen, cuerpo JSON acotado, clave de idempotencia única y registro en `admin_operations`:
- **`run_diagnostics`**: comprueba base privada y tablas, catálogo público, recolección de Noticias, publicación automática, fuentes, paridad de Noticias privadas/públicas, notificaciones, moderación de Comunidad, bloqueo de importación, IA y consumo de Turso. Es de solo lectura; informa `ok / warning / failed / not_verified`.
- **`recover_expired_lease`**: libera únicamente un bloqueo de importación de Noticias **ya vencido** (`expires_at <= ahora`). Nunca libera un bloqueo vigente ni ejecuta una importación.
- **`publish_eligible_candidates`**: reutiliza la política conservadora existente (`news-auto-v1`) y publica como máximo 5 candidatas aptas; registra eventos editoriales y devuelve cuántas quedaron pendientes. No duplica publicaciones ni eventos.
- **`set_news_automation`**: activa o desactiva la publicación automática de Noticias con confirmación y auditoría; si el estado ya coincide informa «sin cambios».

Cada operación devuelve estado (`success`, `no_change`, `warning`, `failed`), resumen, resultado estructurado y si resolvió una incidencia. Las ejecuciones duplicadas con la misma clave devuelven el resultado ya registrado sin repetir la operación. El historial y las incidencias resueltas se consultan desde la interfaz. No se ejecuta código, comandos ni SQL arbitrario desde el navegador.

### Diagnóstico desde otras secciones
- Resumen general: acceso directo al Centro de incidencias.
- Fuentes y automatizaciones e Infraestructura y consumo: botón **Ejecutar diagnóstico** y acceso a incidencias.
- Notificaciones: acceso a incidencias relacionadas.
- Noticias, Comunidad y Avisos conservan todas sus operaciones reales existentes (flujo editorial, moderación preventiva/reportes y avisos con auditoría).

### Informe para OpenCode o Codex
En el detalle de cada incidencia se genera un informe técnico en texto listo para copiar con: versión del sistema, objetivo de la corrección, contexto, error/situación observada con causa confirmada o pendiente, servicio afectado, impacto, evidencias, acciones intentadas en Administración, posibles soluciones y restricciones. El texto se redacta para excluir correos y valores sensibles; no incluye secretos, credenciales ni datos privados. El botón **Copiar informe** funciona con clic real en navegador (con alternativa de selección y Ctrl+C cuando el portapapeles automático no está disponible). Las incidencias que requieren programación, configuración o intervención externa muestran un aviso explícito de escalamiento.

## 2. Navegación e historial
- Botón **Volver** visible en la barra superior de todas las secciones y vistas de detalle, más botón **Volver a incidencias** en el detalle.
- Ruta de navegación **Administración / sección / Detalle** con enlace directo a Resumen general y al listado de incidencias.
- Historial real del navegador con `pushState`/`popstate`: Atrás y Adelante restauran sección, detalle y posición de desplazamiento.
- Al cambiar de sección se desplaza al inicio; al volver a un listado se restaura la posición guardada.
- Filtros de Usuarios, Oportunidades, Capacitaciones e Incidencias se conservan en la sesión del navegador al regresar al listado.
- Navegación móvil equivalente mediante menú lateral, botón Volver y rutas accesibles sin desborde horizontal.

## 3. Seguridad operativa
- Conserva `authorizedAdmin` (sesión Better Auth válida y rol `admin` verificado en servidor) y `isSameOriginMutation`; el cuerpo acotado se lee antes de responder 401/403.
- Nueva tabla aditiva `admin_operations` (`migrations/0040_admin_operations.sql`) con índice único de idempotencia, resultado acotado a 16 KiB y referencia al actor con `ON DELETE SET NULL`. **No aplicada en producción.**
- Los diagnósticos no escriben en tablas de negocio; las operaciones mutantes reutilizan funciones existentes con sus propias condiciones y auditoría.
- No se reintentan notificaciones push en masa para evitar avisos duplicados; no se ejecutan sincronizaciones manuales ni cambios de infraestructura/credenciales. Todo eso se escala mediante informe técnico.
- El acceso a la vista previa sigue siendo privado por Tailscale con código temporal y cookie de vista previa; no se expone la cookie firmada de Better Auth al navegador.

## 4. Vista previa privada con datos sintéticos
- URL: `http://100.81.144.98:8080/admin` (redirecciona al ingreso privado de Tailscale si no hay sesión).
- Datos 100 % sintéticos en D1 local (`PUBLIC_APP_BACKEND=d1`), sin consultar Turso de producción.
- Para demostrar el flujo completo, la semilla local incluye: 9 incidencias activas (3 solucionables desde Administración, 6 técnicas/configuración/externas), un bloqueo de importación vencido, 2 noticias candidatas aptas sintéticas, 1 entrega push fallida con despacho deshabilitado, moderación pendiente y fuentes con atención. El código temporal de acceso se entrega al titular por el canal de la conversación y no se guarda en el repositorio.

## 5. Verificación realizada
- **TypeScript:** `tsc --noEmit` OK.
- **ESLint:** 0 errores.
- **Build:** `npm run build` OK.
- **Pruebas de migración/exportación:** `audit-d1-sql-export.test.mjs` 6/6 y `d1-export-migration.test.mjs` 16/16 OK.
- **Pruebas unitarias específicas:** 74/74 OK (Admin 1.0, Admin 2.0, Noticias, Comunidad, Navegación), incluyendo 8/8 de `lib/admin-operations.test.ts` (detección, clasificación, diagnóstico, permisos, idempotencia, bloqueo vencido/vigente, publicación con política, configuración, redacción del informe y ruta/panel).
- **Pruebas funcionales en navegador (Firefox, sin inyección de cookies):** 35/35 OK — login privado, centro de incidencias, diagnóstico general, detalle técnico, informe y copiado, resolución de bloqueo vencido, publicación de 2 candidatas sintéticas reflejadas en `/api/news?home=1`, activación/desactivación de publicación automática, rechazo de acción arbitraria, Atrás/Adelante, filtros, Volver, ruta de navegación, restauración de desplazamiento y móvil.
- **Seguridad de API:** 20/20 OK — 401 sin sesión, 403/404 para moderador no admin, 403 sin Origin/Origin ajeno, 400 acción arbitraria/idempotencyKey inválida, idempotencia sin reejecución, cabeceras privadas y ausencia de secretos/código de acceso.
- **Accesibilidad axe WCAG 2.1 AA:** 0 violaciones en 5 escenarios (incidencias escritorio claro, detalle técnico claro, detalle resoluble claro, listado móvil, detalle móvil), sin desborde horizontal. Capturas adicionales claro/oscuro.
- **Copiado real:** clic confiable en Firefox copió el informe (`copied=true`, `auto=true`).
- **Evidencia:** `evidencia-1.3/admin-2.0-e2e.json`, `admin-2.0-security.json`, `admin-2.0-axe.json`, `admin-2.0-copy-check.json`, y capturas `admin-2.0-incidents-desktop-{light,dark}.png`, `admin-2.0-incident-technical-desktop-{light,dark}.png`, `admin-2.0-incident-lease-desktop-light.png`, `admin-2.0-incidents-mobile-light.png`, `admin-2.0-incident-detail-mobile-light.png`.

## 6. Operativas vs. pendientes
**Operativas y verificadas:** diagnóstico general, liberación segura de bloqueo vencido, publicación de hasta 5 candidatas aptas con política existente, cambio autorizado de publicación automática, historial de resultados e incidencias resueltas, informe técnico copiable, navegación con historial/filtros/scroll, y todas las acciones previas de Noticias/Comunidad/Avisos.

**Pendientes y motivos:**
- Disparar o reintentar sincronizaciones de fuentes externas (SIME, FDCI, INFoD, CeNET, Juntas) desde el panel: no existe un disparador autorizado en el Worker; hacerlo requeriría integración con GitHub Actions/credenciales y controles antiduplicado específicos. Se clasifica como técnico y se genera informe.
- Reintentar entregas push fallidas en masa: riesgo de notificaciones duplicadas y despacho deshabilitado en la configuración vigente; se escala como configuración/técnica.
- Cambiar roles, suspender usuarios o modificar credenciales/infraestructura: no existe modelo/API y está fuera del alcance seguro del panel.
- Telemetría Android, monetización y pagos: sin implementación en la plataforma; se mantienen informativas como en la etapa anterior.

## 7. Alcance exacto
- `migrations/0040_admin_operations.sql` (nueva, aditiva).
- `lib/admin-operations.ts` y `lib/admin-operations.test.ts` (nuevos).
- `app/api/admin/operations/route.ts` (nueva ruta), `app/api/admin/data/route.ts` (sección `incidents`).
- `components/admin/admin-incidents-section.tsx` (nuevo), `components/admin/admin-ui.tsx`, `components/admin/admin-sections.tsx`, `components/admin-panel.tsx`, `app/admin/admin.css`.
- `scripts/audit-d1-sql-export.mjs`, `scripts/d1-export-migration.mjs`, `config/production-release.json`, `scripts/d1-export-migration.test.mjs` (registro/manifiesto y prueba del inventario de tablas para la migración aditiva).
- `turso/private-migrations/0004_private_runtime_state.sql` (misma tabla `admin_operations` para el destino privado del importador; sin impacto en producción).
- `docs/ADMIN-2.0-CANDIDATA-2026-12-15.md`.

**No modifica** la experiencia pública 1.3, Turso como autoridad productiva, automatizaciones productivas, bindings, secretos ni datos de producción. **No desplegar sin aprobación explícita.**
