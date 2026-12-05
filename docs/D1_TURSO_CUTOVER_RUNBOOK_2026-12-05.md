# D1 → Turso: procedimiento de corte y bloqueos operativos

## Estado del candidato

- Base local validada: `002ad1d533fd511e0fb48529bf128dc00d69ad66`.
- Rama local de revisión: `codex/d1-cutover-prep-20261205`.
- El conversor y la recuperación sintéticos están implementados en `scripts/d1-export-migration.mjs`.
- El flujo actual por workflow transfiere páginas de catálogos públicos; todavía no existe un workflow único que exporte el D1 completo, ejecute el conversor de dos destinos y persista cursor/recibos. No presentar el workflow de Noticias como migración integral.
- D1 sigue siendo el lector y propietario productivo. Esta guía no ejecuta exportaciones, SQL ni cambios de lector.

## Exportación oficial y efecto

La ruta preferida es el CLI oficial, porque escribe el dump a un archivo y no requiere imprimir contenido SQL en consola:

```bash
pnpm exec wrangler d1 export docentetuc-db --remote \
  --output "$RUNNER_TEMP/docentetuc-d1-export.sql" --skip-confirmation
```

El comando requiere autenticación de Cloudflare y acceso al D1 correcto del `wrangler.cloudflare.jsonc`. Wrangler debe esperar la finalización y descargar el archivo antes de continuar. La API oficial permite polling y devuelve un enlace firmado temporal.

Cloudflare documenta que D1 puede quedar **sin atender consultas mientras se genera la exportación** y que la exportación en curso debe sondearse continuamente para que no se cancele. Por eso se debe tratar como una ventana de mantenimiento con escritores detenidos; no ejecutarla durante el uso normal ni iniciar varias exportaciones. La documentación no cuantifica aquí un cargo de filas ni garantiza que la operación sea gratis para cualquier plan: antes de operar, el preflight Cloudflare debe aprobar presupuesto con reserva conservadora. Si el margen no puede acreditarse o el costo potencial contradice USD 0, NO-GO.

La CLI no debe subir el `.sql`, SQLite temporal, core dumps ni logs que contengan SQL a GitHub Artifacts, caches, PRs o Actions logs. En el job aprobado: guardar el archivo en `$RUNNER_TEMP`, desactivar `set -x`, capturar/redactar stdout/stderr, publicar solamente recibos agregados y borrar el directorio temporal al terminar. Para el flujo completo, exportación, conversión e importación deben ocurrir en el mismo job aislado, con un solo environment Apply aprobado; no pasar el dump entre jobs.

## Preparación y ejecución futura

1. Revisar el PR y fijar el SHA; ejecutar los dos preflights existentes con el mismo `operation_id`, SHA, `run_id`, repositorio y ref. Exigir `decision=allow`, frescura vigente y `verifyProviderPreflightPair` exitoso. La aprobación humana se conserva en `turso-news-canary-apply`; no se omite ni se reemplaza por un booleano de workflow.
2. Confirmar primero el inventario de bases/credenciales. El catálogo público productivo documentado es `docentetuc-public-prod`, con `TURSO_SYNC_AUTH_TOKEN` en `turso-news-canary-apply`. No encontré en el checkout una URL/credencial ni una base Turso privada productiva. El secreto de catálogo público no se usa para usuarios/sesiones.
3. Verificar sin revelar valores que el environment Apply dispone de los dos destinos: URL/token de escritura público y URL/token de escritura privado. También debe poder consultar la métrica de organización por el token de lectura de plataforma. Las credenciales guardadas en otro environment no son visibles para un job de Apply. Reutilizar un token existente requiere configurarlo en el environment del job; GitHub no permite recuperar el valor guardado. No crear tokens ni bases hasta confirmar esa necesidad y la capacidad Free.
4. Verificar que el token Cloudflare existente autoriza el export oficial. `D1_READ_TOKEN` funciona para lecturas D1 ya preparadas, pero su permiso para iniciar export no está acreditado en este checkout. Probar primero el permiso en un preflight sin descargar ni transferir contenido; no pedir otro token antes de ese resultado.
5. Antes del export, detener cron/importadores que escriban en D1 y activar una ventana de mantenimiento de escritura. Sin congelar escrituras, no hay outbox privado que capture todas las mutaciones posteriores al snapshot. Mantener el freeze hasta terminar importación, conciliación y cambio de backend. No existe corte privado sin indisponibilidad acotada mientras Better Auth y las mutaciones sigan escribiendo solo D1.
6. Ejecutar una única exportación con el CLI anterior. Tras completarse, validar localmente sin imprimir valores:

   ```bash
   node scripts/audit-d1-sql-export.mjs --input "$RUNNER_TEMP/docentetuc-d1-export.sql"
   ```

   Rechazar tablas/triggers desconocidos, FK rotas, vistas, virtual tables o esquema distinto. El archivo es información privada y solo permanece en almacenamiento temporal protegido.

7. Aplicar —con aprobación— las migraciones Turso privadas pendientes, incluida `turso/private-migrations/0004_private_runtime_state.sql`, y verificar el esquema público existente. El ejecutor debe llamar `openD1SqlExport`, importar páginas de máximo 100 filas / 10 MiB, guardar cursor y conteos acumulados, y persistir `appendD1MigrationReceipt` antes de cada batch. Serializar con el lease de la migración.
8. Aprobar el presupuesto proyectado antes del primer write y reservar el costo máximo de toda la operación. Usar los límites Free actuales y los multiplicadores conservadores ya probados; detenerse ante métricas ausentes, reservas insuficientes, error de transporte o conflicto. La protección Cloudflare/Turso, la evidencia y la operación deben compartir identidad de run y SHA.
9. Ejecutar `reconcileD1Export` hasta coincidencia exacta de IDs/columnas/hash, revisar privacidad y relaciones de sesiones, y guardar recibos sanitizados. Solo después de una autorización separada cambiar lectores; no cambiar todos los backends en el mismo release.
10. Si algo falla antes del cambio de lector, mantener D1 como autoridad, ejecutar `rollbackD1ExportImport` contra Turso usando el recibo, o descartar el destino sintético/aislado; reabrir escrituras D1. El rollback verifica hashes y no borra filas editadas después. No borrar D1 ni el respaldo hasta cerrar la ventana de reversión.

## Decisión y pendientes estrictos

**NO-GO para corte productivo actualmente.** Faltan: publicación del branch de revisión; un job único protegido para exportación + importación integral; confirmación de permiso de export del token Cloudflare existente; destino privado productivo con sus credenciales; ubicación del token de métricas Turso de solo lectura para que el guard pueda acreditar el presupuesto del mismo Apply; presupuesto vigente; y pruebas de costo/capacidad con volumen real. No se necesita crear credenciales nuevas si los valores existentes pueden asignarse a los environments adecuados.

No comenzar hasta resolver esos puntos en un PR revisado y aprobado. La operación de primer corte debe ser un solo job/env Apply y una sola aprobación; fallar cerrado si preflight expira esperando aprobación. El flujo de Noticias no cubre sesiones, usuarios ni datos privados.

Fuentes oficiales: [export/import de D1](https://developers.cloudflare.com/d1/best-practices/import-export-data/) y [API de exportación/polling](https://developers.cloudflare.com/api/typescript/resources/d1/subresources/database/methods/export/).
