# DocenteTuc Admin 1.0 — primera candidata navegable

**Estado:** candidata local en revisión. **No desplegada en producción.**
**Producción preservada:** Worker `docentetuc`, versión `4552d485-5585-4df5-bbc5-c018a2b0b84c` (100 %), deployment `e5dc511a-7e00-450d-8c04-e6ae479554b9`. Se verificó el 2026-12-15 que el sitio público sigue sirviendo `index.NZNvNF0z.css` y `docente-app-C5DR4Nz6.js` (HTTP 200), sin cambios respecto de la línea base `4d77c07`.
**Rama:** `feat/docentetuc-1.3-experience`. **Base:** `4d77c07f2dbe6e3e97275574417ea1cd60e85726`.

## 1. Diagnóstico del panel anterior

- Una sola pantalla con barra horizontal de pestañas; en escritorio las últimas secciones quedaban cortadas y en móvil se reducía a un `<select>`.
- Mezclaba métricas de catálogo, sincronización y diagnóstico técnico sin explicar qué requería acción ni distinguir datos verificados de no disponibles.
- Estilos azul/slate fijos (`#f4f9fe`, `#0878be`, `border-sky-*`) con poca adaptación al tema oscuro: las tarjetas quedaban con contraste insuficiente (evidencia `admin-before-desktop-dark.png` y `admin-before-mobile-dark.png`).
- No usaba el logo oficial ni controles de tema; el enlace de retorno era el único elemento de navegación externo.
- Las vistas heredadas `dashboard` y `sync` fallaban (HTTP 500) contra la proyección pública de Turso porque `sync_state` público no conserva `item_count` ni `error_code`. Se corrigió con una consulta de respaldo compatible.
- Faltaban áreas solicitadas: Oportunidades docentes, Capacitaciones, Fuentes y automatizaciones, Android, Monetización futura, Infraestructura y consumo, Seguridad y configuración. Tampoco había una vista central de tareas pendientes ni historial de notificaciones.

## 2. Nueva estructura

Centro de administración `DocenteTuc Admin 1.0` con identidad DocenteTuc (logo oficial, paleta violeta/lavanda, Fraunces + Manrope), navegación lateral agrupada por responsabilidad y adaptación móvil con menú desplegable y overlay. Temas automático/claro/oscuro sincronizados con `lib/theme.ts` y `localStorage` (`docentetuc-theme`).

- **General:** Resumen general · Seguridad y configuración.
- **Contenido y personas:** Oportunidades docentes · Capacitaciones · Noticias · Avisos de Inicio · Comunidad · Usuarios.
- **Operación:** Fuentes y automatizaciones · Notificaciones · IA.
- **Plataforma:** Android · Infraestructura y consumo · Monetización futura.

Cada sección nueva muestra encabezado en español cotidiano, fecha de consulta, tarjetas de estado, estados vacíos explícitos y un bloque plegable **«Diagnóstico avanzado»** para códigos, identificadores, tablas técnicas y piezas de configuración. El CSS nuevo está aislado bajo `.dt-admin` en `app/admin/admin.css`; no modifica estilos globales ni la experiencia pública.

## 3. Capacidades reales y módulos reutilizados

- **Resumen general:** tareas pendientes reales (candidatas de Noticias, reportes abiertos, revisión preventiva, fuentes con atención, entregas push fallidas), métricas de usuarios/perfiles/catálogo, estado de servicios, fuentes con atención, actividad reciente auditada y resumen de consumo de Turso.
- **Usuarios:** directorio con búsqueda por nombre/correo, rol, sesión vigente, perfiles, cuenta vinculada e instalaciones; último acceso informado como «no disponible» porque Better Auth no lo persiste.
- **Oportunidades docentes:** pestañas SIME, Actos de designación, Llamados abiertos, Padrones, Comunicados, Otras de Juntas y Todo; filtros por estado/texto, paginación, avisos de datos faltantes (SIME sin cierre, clasificación pendiente, capacitaciones sin fecha) y enlaces oficiales solo HTTPS. Solo lectura.
- **Capacitaciones:** totales y desglose por plataforma (FDCI, INFoD, CeNET/INET), filtros, listado paginado, estado de fuentes y control FDCI saneado. Solo lectura.
- **Noticias:** se reutiliza íntegramente `NewsAdminPanel` con su flujo editorial, confirmaciones, automatización y auditoría existentes, ahora dentro del nuevo marco visual y con estilos oscuros coherentes.
- **Avisos de Inicio:** CRUD existente reutilizado (crear, editar, programar, activar/desactivar, sin borrado físico) con auditoría; probado de punta a punta en la vista previa local.
- **Comunidad:** se reutiliza `CommunityAdminPanel` con moderación preventiva, reportes, contexto, ocultar/restaurar y restricción con auditoría; integrado al tema claro/oscuro.
- **Fuentes y automatizaciones:** salud por fuente (operativa, recorrido parcial, actualización antigua, sin verificación), estado de noticias y control FDCI/checkpoint; sin prometer horarios no disponibles y sin controles nuevos.
- **Notificaciones:** estado del despacho, entregas agregadas, historial reciente de 25 intentos, suscripciones activas, preferencias y plataforma aproximada. No muestra endpoints, destinatarios ni credenciales.
- **IA:** disponibilidad por configuración, consultas agregadas de la ventana activa, búsqueda web, fuentes de conocimiento y nota de privacidad; proveedor/modelo solo en diagnóstico avanzado. No expone claves ni conversaciones.
- **Android:** versión 1.3.0 / código 13, distribución de prueba cerrada, enlaces de prueba y soporte, ausencia de listado público y de funciones exclusivas; métricas marcadas como no disponibles porque no hay telemetría nativa.
- **Monetización futura:** estado «no activada», sin planes, sin pagos y sin botones simulados.
- **Infraestructura y consumo:** consumo de Turso mediante `checkTursoFreeResourceBudget` con fuente, fecha, plan y métricas reales; si falta credencial o el umbral de resguardo no se cumple se informa «no verificado» y no se inventan cifras. Backends, volumen de datos, límites y Worker.
- **Seguridad y configuración:** cuentas admin/moderación, controles de seguridad, acciones no disponibles y configuración de solo lectura. Sin claves, tokens ni identificadores de bases.

## 4. Capacidades pendientes y motivos

- **Cambio de rol, suspensión o borrado de usuarios desde el panel:** no existe modelo/API de estados ni mutación de roles; se informa explícitamente y no se simula.
- **Historial completo de accesos:** Better Auth no guarda un último acceso confiable.
- **Envío masivo / segmentos guardados de notificaciones:** no implementado; solo se muestra segmentación aproximada y se aclara que no hay envío masivo.
- **Telemetría de instalaciones Android:** la app no envía métricas nativas; no se muestran estimaciones.
- **Consumo de facturación Cloudflare:** no se consulta API de facturación ni se muestran límites de CPU/requests.
- **Monetización/pagos:** etapa futura sin definición ni integración; deshabilitada por diseño.
- **Historial de corridas y contadores de altas/cambios por fuente:** no están expuestos en la proyección pública de `sync_state`; se muestran notas y solo el estado disponible.
- **Próxima ejecución por fuente:** no puede inferirse con fiabilidad; no se muestran horarios estimados.

## 5. Backend, autorización y seguridad

- Se conserva `authorizedAdmin` (sesión Better Auth válida + rol `admin` verificado en servidor) para `/admin` y todas las rutas `/api/admin/*`.
- `/api/admin/data` mantiene las secciones heredadas (`dashboard`, `users`, `publications`, `sync`, `config`) y agrega `overview`, `directory`, `opportunities`, `trainings`, `sources`, `notifications`, `ai`, `android`, `monetization`, `infrastructure`, `security`; todas responden con `Cache-Control: no-store, private` y `Vary: Cookie`.
- Las mutaciones existentes de Noticias, Comunidad y Avisos mantienen `isSameOriginMutation`, cuerpo JSON acotado, control de versión, confirmaciones y auditoría. No se agregaron mutaciones nuevas.
- Las respuestas no exponen secretos, tokens, claves de IA, endpoints push, sesiones, correos de suscriptores ni filas crudas de error. `adminSyncStatus` solo devuelve códigos controlados.
- El consumo de Turso se cachea 5 minutos por aislamiento del Worker para evitar consultas repetidas; las consultas del panel son agregadas y acotadas.

## 6. Verificación local (entorno privado, sin tocar producción)

- Vista previa local en `http://127.0.0.1:8787` / proxy Tailscale `http://100.81.144.98:8080`, con build candidato en `/tmp/opencode/dt-13/dist/server`, D1 local sembrada con datos sintéticos de prueba (usuarios, perfiles, publicaciones locales, noticias, avisos, comunidad, notificaciones) y sesión local firmada con secreto de prueba. El catálogo público se leyó en modo solo lectura desde Turso mediante la configuración de vista previa existente. No se modificó ninguna base de producción.
- **TypeScript:** `tsc --noEmit` OK.
- **ESLint:** 0 errores (9 advertencias preexistentes ajenas al cambio).
- **Build:** `npm run build` OK.
- **Pruebas específicas Admin/Comunidad/Noticias/Navegación/PWA:** 66/66 OK; incluye 12/12 de `lib/admin-console.test.ts` con fixture SQLite completo, separación de datos, redacción de secretos, métricas no verificadas y estructura del panel/ruta.
- **Suite completa:** 918/934 OK; las 16 fallas son preexistentes de la línea base y ajenas a este cambio (legibilidad de `globals.css` con definiciones heredadas, guard de release que exige árbol limpio/tag, `recent-comunicados` 503, workflow-safety y tests de extracción D1/Turso). No hay fallas en pruebas de Admin, Noticias, Comunidad, Navegación ni PWA.
- **Pruebas funcionales en navegador (Firefox BiDi):** 22/22 OK — carga de resumen, logo oficial, cambio de tema claro/oscuro/automático, navegación lateral, búsqueda de usuarios, pestañas de oportunidades, apertura de ficha editorial de Noticias, panel de Comunidad y contexto de reporte, alta y desactivación real de un aviso local con auditoría, menú móvil accesible con Escape y cierre al navegar, y carga móvil de Infraestructura.
- **Seguridad de API:** 64/64 OK — 401 sin sesión, 403/404 para moderador no admin, 200 y cabeceras privadas para las 16 secciones, 404 en sección desconocida, 403 sin Origin o con Origin ajeno en mutaciones, 400 con mismo origen y cuerpo inválido, ausencia de secretos/tokens en respuestas y superficie pública 200.
- **Accesibilidad:** axe-core WCAG 2.1 AA sin violaciones (0) en 9 escenarios: resumen escritorio/móvil claro y oscuro, oportunidades claro, noticias oscuro, comunidad oscuro, avisos claro y Android oscuro. Sin desborde horizontal en móvil.
- **Evidencia visual:** `evidencia-1.3/admin-before-{desktop,mobile}-{light,dark}.png` y `admin-1.0-{overview-desktop-light,overview-desktop-dark,overview-mobile-light,overview-mobile-dark,mobile-menu,overview-mobile-tasks,opportunities-desktop-light,trainings-desktop-dark,sources-desktop-dark,notifications-desktop-dark,ai-desktop-light,android-desktop-dark,monetization-desktop-light,infrastructure-desktop-dark,security-desktop-dark,users-desktop-light,notices-desktop-light,news-desktop-dark,community-desktop-light,community-desktop-dark,opportunities-mobile-light}.png`. Reportes: `admin-functional.json`, `admin-api-security.json`, `admin-axe.jsonl`.

## 7. Alcance exacto del cambio

- `app/admin/page.tsx` (importa CSS aislado del admin).
- `app/admin/admin.css` (nuevo; estilos bajo `.dt-admin`).
- `app/api/admin/data/route.ts` (nuevas secciones y compatibilidad).
- `components/admin-panel.tsx` (nuevo marco, navegación, tema, menú móvil; conserva módulos existentes).
- `components/admin/admin-ui.tsx`, `components/admin/admin-sections.tsx`, `components/admin/admin-notices-section.tsx` (nuevos).
- `lib/admin-console.ts` (nuevas funciones de consulta agregada y redacción; **nuevo**).
- `lib/admin-console.test.ts` (nuevo; pruebas de backend, ruta y panel).
- `lib/admin-data.ts` (respaldo compatible de `adminSyncStatus` para la proyección pública de Turso; sin cambiar firmas ni exports).
- `docs/ADMIN-1.0-CANDIDATA-2026-12-15.md` (este documento).

**Sin cambios** en Workers de producción, bindings, automatizaciones, migraciones, base de datos de producción, permisos, servicios pagos ni experiencia pública. **Pendiente de aprobación explícita antes de cualquier despliegue.**
