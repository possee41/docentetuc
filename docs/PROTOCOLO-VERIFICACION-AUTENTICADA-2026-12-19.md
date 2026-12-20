# Protocolo de verificación autenticada — DocenteTuc 1.3

**Uso:** ejecutar únicamente con el propietario presente y su sesión de Google autorizada. **No** compartir contraseñas, cookies, tokens ni capturas con datos personales. Las comprobaciones de escritura se hacen en entorno aislado o con autorización explícita; este protocolo no habilita despachos reales ni cambios de datos.

## 1. Preparación (antes de abrir el panel)

1. Confirmar commit/versión activa y registrar el deployment/versión anterior para rollback.
2. Confirmar que no hay workflows de sincronización en curso y que SIME sigue en recuperación automática.
3. Registrar respaldo reciente de Turso privado y público (fuera del repo, cifrado/acceso restringido) y verificar integridad local; no subirlo a chats ni GitHub.
4. Confirmar `D1_TURSO_MIGRATION_FREEZE` y que no se cambiarán secretos, cron ni variables durante la ventana.
5. Abrir el navegador del propietario en el dominio canónico; no usar cookies copiadas ni automatizaciones que introduzcan credenciales.

## 2. Sesión y protección

- Iniciar sesión manualmente con Google.
- Verificar en la pestaña Red/Consola (solo estado, sin copiar cookies):
  - `/api/auth/status` → `configured:true`, `authenticated:true`, `isAdmin:true`.
  - Sin sesión previa (ventana privada): `/admin` no muestra datos y las rutas `/api/admin/*` responden `401` con `Cache-Control: no-store, private`.
- Registrar hora UTC/ART, versión y navegador.

## 3. Recorrido público (solo lectura)

Para cada sección: cargar en escritorio y móvil (390 px), comprobar contenido real, consola limpia, sin overflow horizontal, y guardar captura sanitizada.

| Sección | Comprobación mínima | Evidencia |
|---|---|---|
| Inicio | Reloj Tucumán 24 h, clima con fuente, avisos, noticias y oportunidades; carga < 2,5 s percibida | Captura + Network (sin tokens) |
| Noticias | 4 vigentes actuales o conteo del día, detalle, filtros, sin duplicados | Captura + `/api/news` |
| Conseguir cargo / Actos / Llamados | Filtros, enlaces oficiales, estado vacío correcto si no hay vigentes | Captura |
| Inscripciones SIME | 45 activos o conteo vigente, paginación sin páginas vacías, filtros y detalle | Captura + conteo por página |
| Padrones / Comunicados | Tarjetas Drive, 379 comunicados, revisiones y enlaces oficiales | Captura |
| Capacitaciones | FDCI con aviso de 0 aperturas si corresponde; INFoD/CeNET con 116 visibles; filtros | Captura móvil/escritorio |
| Buscador | Consulta, tipo inválido 400, paginación sin duplicados | Captura + respuesta |
| Perfil / registro | Solo con la cuenta del propietario: ver preferencias, guardar un cambio reversible y verificar sincronización | Captura sin datos sensibles |
| Comunidad | Reglas, estado vacío o publicación de prueba solo en entorno aislado; sin escrituras reales salvo autorización | Captura |
| IA | `/api/ai` configurado; **no** enviar consultas facturables sin autorización expresa; si se autoriza una sola consulta acotada, registrar costo 0/uso | Captura |
| Notificaciones | Indicador deshabilitado intencionalmente; no activar push real | Captura |
| PWA / Android | Manifest, service worker, instalación/assetlinks; Android solo si hay dispositivo tester | Captura |

## 4. Centro de Administración (16 secciones)

Recorrer con la sesión del propietario, en escritorio y móvil. Guardar captura de cada sección y, si se muestra JSON, solo contadores agregados (nunca correos, IDs personales, tokens ni payloads privados).

| Sección | Comprobación | Valor de referencia del corte |
|---|---|---|
| Resumen general | Carga, contadores, frescura | 16 cuentas, 10 sesiones vigentes, 827 perfiles |
| Estadísticas y crecimiento | Altas 7/30, perfiles personalizados/automáticos, métricas no disponibles con motivo | 8/8; 61/766; `null` explícito |
| Centro de Incidencias | Incidencias reales, causa confirmada/pendiente, sin duplicados | SIME pendiente externo; CeNET degradado; revisar si aparece paridad Noticias |
| Seguridad y configuración | Controles activos/no disponibles, un administrador | 1 admin, 7 controles, 2 no disponibles |
| Oportunidades docentes | Pestañas SIME/Actos/Llamados/Padrones/Comunicados | Conteos coherentes con públicas |
| Capacitaciones | Resumen por plataforma y control FDCI | FDCI `HALTED`; 270/50/66 |
| Noticias | Publicadas/candidatas/rechazadas/archivadas y automatización | Sin candidatas pendientes; revisar post-purga |
| Avisos de Inicio | Listado y estado | 0 activos |
| Comunidad | Reportes/cola preventiva | 0 pendientes |
| Usuarios | Búsqueda y conteos sin exportar datos | 16 cuentas |
| Automatizaciones | Tarjetas, historial y versión; no disparar sin aprobación | 6 tarjetas |
| Fuentes y automatizaciones | Estado por fuente, checkpoints y fechas | SIME degradado; CeNET degradado; INFoD OK; Juntas parcial |
| Notificaciones | Modo deshabilitado y historial | `disabled`, 3 suscripciones |
| Inteligencia artificial | Proveedor/modelo y privacidad; no consultas de prueba sin autorización | Configurado |
| Android | Versión 1.3.0/código 13 y métricas no disponibles | Métricas `null` |
| Infraestructura y consumo | Backends, filas y recursos; verificar cuota actual | Confirmar en vivo; el respaldo no mide cuota |
| Monetización futura | Estado no activado | Deshabilitada intencionalmente |

**Operaciones administrativas:** solo ejecutar “Diagnóstico” (`run_diagnostics`) si el propietario lo autoriza; verificar que quede una fila de auditoría y que no se dispare SIME, Juntas, News, FDCI ni push. Cualquier escritura de prueba se hace en entorno aislado, no en producción.

## 5. Paridad de Noticias posterior a la purga (solo lectura)

1. Registrar hora UTC y confirmar que pasó la purga de retención de 48 h.
2. En consulta autorizada de solo lectura a Turso privado: contar `news_items` por `status`, obtener lista de IDs `published` y el estado de `news_sync_status`.
3. En Turso público: mismo conteo y lista de IDs publicados; confirmar `news_sources` y cola `turso_public_catalog_outbox` vacía.
4. Contrastar con `/api/news` (vigentes) y `/api/news?page=1`.
5. Repetir después de la siguiente purga. **No usar el respaldo previo a la purga como estado vigente.**

**Aceptación:** mismos conteos e IDs publicados en ambas bases, cola 0, sync exitoso y sin incidente falso. Guardar dos capturas JSON sanitizadas.

## 6. Cierre

- Registrar cada sección como Operativa / Parcialmente operativa / No operativa / Deshabilitada intencionalmente / Pendiente de verificación, con observaciones y evidencia.
- Confirmar que no quedaron archivos temporales con secretos y que no se ejecutaron escrituras no autorizadas.
- Si se aprueba una corrección, registrar commit, build, versión desplegada y versión de rollback; observar automatizaciones al menos 7 días.
