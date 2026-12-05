# Independencia D1: cierre local y transición futura

## Estado de esta revisión

Validación sintética local sobre Workerd; no exporta ni consulta D1 productiva, no conecta con Turso remoto, no aplica migraciones remotas, no cambia lectores productivos y no activa cron.

El conversor de exportación oficial procesa el SQL local con auditoría previa, rechaza tablas no clasificadas y aplica límites por página y acumulados. Importa identidades, sesiones y datos privados al almacén privado; proyecta únicamente columnas públicas aprobadas al catálogo público. `news_items` y `news_sources` conservan la fila editorial íntegra en privado y publican solo registros vigentes. `sync_state` y `turso_catalog_transfer_state` pertenecen al catálogo público. Los estados operativos privados se versionan en `0004_private_runtime_state.sql`.

La suite sintética genera el inventario de 58 tablas desde los esquemas Turso versionados y verifica 62 proyecciones de propietario. También cubre cuentas y sesiones, borradores frente a noticias publicadas, privacidad de fuentes, cursores/reanudación, repetición idempotente, límites acumulados, integridad de FK, recibos durables, conciliación exacta y rollback que se detiene ante cambios posteriores sin borrar parcialmente.

## Ejecución reproducible

```powershell
pnpm test:d1-export-migration
pnpm test:d1-independent-gateways-workerd
pnpm test:news-ai-workerd
pnpm test:d1-independent-workerd
pnpm test:turso-canary
pnpm test:fdci-automation-bridge-workerd
pnpm test:d1-independence
node scripts/d1-independence-audit.mjs --assert-independent
pnpm test
pnpm exec tsc --noEmit
pnpm lint
pnpm build
```

El smoke integral corre sin binding D1 y valida lecturas/escrituras sintéticas, autenticación y sesión, perfil, agenda, guardados, seguimiento, Comunidad, administración, IA sin proveedor, push, retención, catálogos públicos y respuesta cerrada cuando un almacén falla. Los smokes específicos cubren además los gateways, leases, checkpoints, cuotas, ciclo editorial de Noticias y proyecciones incrementales. La prueba `test:fdci-automation-bridge-workerd` cubre por separado el puente legado con D1 sintética; se conserva como prueba de transición y no cuenta como evidencia de independencia.

La ruta Workerd real `/api/ai/chat` se probó con éxito HTTP 200 y error de proveedor 503; el smoke intercepta solo la URL del proveedor y deja pasar las solicitudes a los almacenes sintéticos. También verifica 401 anónimo, 503 sin configuración y contabilización de las dos llamadas en el límite privado de IA. No se realizan llamadas a proveedores externos.

## Operación futura, sujeta a autorización

1. Confirmar margen vigente en Cloudflare y Turso con ambas guardas, reservar cuota para tráfico de la aplicación y aprobar un único lote. Si Analytics no acredita margen, no iniciar exportación ni consulta SQL.
2. Programar una ventana de exportación consistente. La exportación oficial puede bloquear temporalmente consultas D1 mientras se genera; pausar escritores antes de exportar y conservar el archivo en almacenamiento local cifrado. Ver [Cloudflare D1: importar y exportar datos](https://developers.cloudflare.com/d1/best-practices/import-export-data/) y [API de exportación D1](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/export/).
3. Validar el archivo localmente con `auditD1SqlExport`/`openD1SqlExport`. Rechazar cualquier tabla desconocida, FK inválida, trigger/vista no reconocidos o esquema que no tenga migración Turso compatible. No editar ni publicar el dump.
4. Con aprobación del environment Apply, instalar las migraciones públicas y privadas pendientes y verificar sus inventarios. La migración `0004_private_runtime_state.sql` es aditiva y aún requiere aplicar remotamente en una futura ventana aprobada.
5. Importar una página por vez con `importD1ExportPage`. Persistir el cursor y contadores acumulados fuera del proceso; `beforeWrite` debe llamar `appendD1MigrationReceipt` en almacenamiento local durable y privado antes de cada batch. Serializar escritores con el lease existente. Rechazar la operación al alcanzar presupuesto, límite acumulado, conflicto o métricas incompletas.
6. Ejecutar `reconcileD1Export` hasta igualdad exacta de filas y hashes. Conservar dump y recibos durante la ventana de rollback. D1 permanece como autoridad hasta que una aprobación separada cambie el lector.
7. Habilitar un único lector de catálogo con el workflow/release protegido. Verificar catálogo, detalle, filtros, paginación, sesión y disponibilidad; no cambiar otros módulos ni activar cron como parte del mismo lote.
8. Ante error, restablecer el lector D1. Si se decide quitar la copia de Turso, `rollbackD1ExportImport` solo elimina filas declaradas en el recibo, exige igualdad de hash y aborta ante ediciones posteriores. No borra ni restaura D1. Mantener D1 y los respaldos hasta validar la migración privada, las sesiones y un rollback de aplicación independiente.

## Pendientes operativos

- Confirmar presupuesto vigente y autorizar explícitamente el primer export/import productivo.
- Obtener y proteger un export oficial en una ventana aceptada, sin distribuirlo.
- Aplicar remotamente el esquema privado aditivo y completar la conciliación real.
- Validar cuotas Free de Turso para el volumen y tráfico real antes de cambiar el modo predeterminado.
- Aprobar aparte cualquier cambio de lector, sincronizador, despliegue o retiro de D1.
