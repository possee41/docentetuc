# DocenteTuc — Pendientes registrados al 2026-12-15

**Estado de producción:** versión `e594c0ba-946a-405e-ad2e-5f9a568b4a05` (#193), deployment `736b24aa-cecb-4bda-8136-4152294c7cba`, commit estable `a89fce97fdf825e26a3c2748ffab91006cc20e96`, tag `production-2026-12-15-a89fce9`.  
**Costo:** USD 0. **No iniciar nuevas funcionalidades fuera de los pendientes aprobados.**

## 1. Token administrativo de GitHub

- **Estado:** pendiente. `GITHUB_AUTOMATION_TOKEN` no está configurado en el Worker; las acciones de sincronización manual/reintento de Noticias que dependen de GitHub permanecen deshabilitadas con motivo visible.
- **Alcance autorizado cuando se habilite:** fine-grained PAT solo para `possee41/docentetuc`, permisos mínimos `Actions: Read and write` + `Metadata: Read-only`, expiración corta. Cargarlo como secreto `secret_text` del Worker mediante archivo temporal `0600`/`wrangler versions upload --secrets-file`, nunca en repo, logs, capturas ni variables públicas.
- **Verificación previa:** allowlist canónica `news`, `infd`, `cenet`; SIME, Juntas y FDCI siguen bloqueados para despacho manual. Probar sin disparar sincronizaciones reales sin autorización adicional.

## 2. Seguimiento de SIME y Juntas

- **Estado:** seguimiento operativo pendiente; no ejecutar importaciones manuales ni reintentos productivos sin autorización específica.
- **SIME:** degradado por falla reciente HTTP 503 al leer metadatos; reintento automático en próxima corrida programada. Revisar resultado de la próxima ejecución y logs si persiste.
- **Juntas:** cobertura parcial actual sin errores (Comunicados con documentos en curso; Padrones con carpetas en cola). Mantener ejecuciones programadas acotadas y revisar checkpoints reales en Administración.
- **Regla:** no crear importadores nuevos, no reactivar FDCI/Llamados legacy/Resoluciones y no borrar registros históricos.

## 3. Habilitación segura de notificaciones push

- **Estado:** `PUSH_DISPATCH_MODE=disabled`; vistas previas y producción conservan push deshabilitado.
- **Antes de habilitar:** revisar claves VAPID (ya configuradas como secretos del Worker), entregas fallidas y recuperación segura; habilitar solo con aprobación explícita y ventana controlada, sin duplicar envíos.
- **No reactivar desde la vista previa local**; la recuperación de filas no envía si el despacho está deshabilitado.

## 4. Optimización de caché meteorológica antes de escalar

- **Estado actual:** navegador 10 min fresco / 12 h desactualizado con deduplicación `inFlight` por pestaña; servidor con memo de 5 min por isolate, `Cache-Control: no-store`, sin single-flight ni caché compartida entre isolates.
- **Riesgo:** cada isolate puede consultar la fuente hasta ~12 veces/hora en régimen y una vez al arrancar en frío; al crecer tráfico/isolates las consultas se multiplican.
- **Acción futura:** implementar single-flight en `loadWeatherSnapshot` y caché compartida (Cache API/KV/D1) o instantánea periódica; medir llamadas antes de campañas de alto tráfico. No es bloqueante para el tráfico actual.

## 5. Sustitución del respaldo meteorológico no comercial antes de monetizar

- **Estado actual:** primario NOAA AWC METAR SANT (gratuito, sin clave, sin SLA; estación a ~11,8 km) y respaldo Open-Meteo Free etiquetado como estimación.
- **Restricción:** Open-Meteo Free es solo para uso no comercial (límites 10 000/día, 5 000/hora, 600/min; atribución CC BY 4.0).
- **Acción futura obligatoria antes de publicidad, patrocinios, suscripciones o cualquier monetización:** contratar plan comercial de Open-Meteo o migrar el respaldo a un proveedor compatible; reevaluar términos y costos antes de activar.

## 6. Desarrollo exclusivo de Android 1.4

- **Estado:** próximo desarrollo permitido; no iniciar otras funcionalidades.
- **Base:** el proyecto Android está en `android/` y apunta a la versión pública de DocenteTuc (TWA). En Windows, la firma release requiere clave y contraseña fuera del repositorio (`..\DocenteTuc-signing\` en el procedimiento existente); respaldar la clave y credenciales en un gestor seguro, nunca en Git ni en el respaldo compartido.
- **Alcance:** coordinar con el contrato de experiencia pública 1.3 actualmente publicado; no modificar Administración 3.0 ni clima salvo corrección aprobada.
