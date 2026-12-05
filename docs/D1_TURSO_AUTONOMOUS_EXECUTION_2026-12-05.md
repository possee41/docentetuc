# Independencia D1: avance autónomo del 5 de diciembre

## Referencia

Este candidato parte del commit `988274e23763a253d1e58f39a4a7c9f1992301a4` de `candidate/turso-stage7-consolidated-20261202`. El cambio local resultante debe identificarse por el SHA final del commit de esta rama. No se hizo merge a una rama protegida.

## Cambios de esta ejecución

- El diagnóstico recupera la URL y el secreto de sincronización públicos existentes y ejecuta únicamente `SELECT 1 AS probe`; no imprime valores de configuración. No crea credenciales. La verificación de reservas recibe `GH_TOKEN` limitado por los permisos declarados del workflow.
- La identidad de D1 se valida por UUID inmutable. El nombre es una comprobación secundaria cuando está configurado, por lo que su ausencia no invalida un UUID correcto.
- El diagnóstico recibe `D1_TURSO_MIGRATION_FREEZE` mediante `vars`, no consulta endpoints de Variables de GitHub que `GITHUB_TOKEN` no puede leer.
- El verificador del Apply comprueba el flag de freeze, no encuentra otras corridas activas (incluidas `queued`, `in_progress`, `waiting`, `requested` y `pending`), lee desde la rama por defecto las condiciones de los 15 workflows escritores y confirma versión, bindings y código efectivo de mantenimiento en los siete Workers que escriben D1. La cobertura de estados coincide con el filtro documentado de la API de GitHub ([REST API de workflow runs](https://docs.github.com/en/rest/actions/workflow-runs)). Falla cerrado si falta cualquier comprobación.
- La inspección de gates analiza la condición real del job YAML y el código JS activo; los comentarios, pasos auxiliares o frases sueltas no cuentan como compuertas.
- El ejecutor comprueba el freeze antes de inicializar el ledger privado, vuelve a comprobarlo antes de exportar y lo verifica de nuevo durante las etapas protegidas. La falta de freeze no puede iniciar una exportación.
- El flag de mantenimiento detiene todas las rutas `/api/` del Worker principal, las rutas de Juntas, gateways de fuentes, el receptor FDCI y Cron, antes de abrir las bases. La shell pública estática continúa disponible. Los workflows escritores quedan bloqueados cuando el flag global está en `true`; el workflow aprobado de migración sigue siendo ejecutable.
- SIME actualiza los estados `EXPIRED`/`CLOSED` aunque el hash de contenido no cambie. El outbox de Noticias ahora prueba fallo parcial, reintento e idempotencia antes del acuse.

## Evidencia remota vigente

La corrida diagnóstica de solo lectura `47505723072` es evidencia de estado, no autorización para migrar:

- Metadatos D1 respondieron HTTP 200 y reportaron aproximadamente 30,5 MB. No se ejecutó SQL D1 ni exportación.
- Cloudflare devolvió Analytics con 35 intervalos sin observación y `ANALYTICS_GAP_TOO_LARGE`; ese presupuesto no está acreditado.
- Turso confirmó plan Starter con plan Free efectivo, sobrecuotas deshabilitadas y control organizacional. La reserva no se preparó por falta de `GH_TOKEN` en ese paso; el workflow ya lo mapea.
- La consulta pública no encontró `TURSO_READ_AUTH_TOKEN` en Apply; este candidato usa el secreto sync existente solo para una lectura constante `SELECT 1`. No se reutiliza para escribir en diagnóstico.
- Los cinco Workers tenían settings legibles, pero no todos demostraban el gate en el código activo. El candidato ahora valida el código de cada versión, pero no despliega ni modifica Workers.

La observación de Analytics no se reemplazó por cero ni por una estimación. No se hicieron nuevas consultas contra D1 porque la frescura y el margen siguen sin probarse.

## Validación local

Todo lo siguiente usa datos sintéticos o archivos de configuración locales. No demuestra disponibilidad remota ni consumo facturable:

- Workerd sin binding D1: lista y detalle de catálogos, sesión/autenticación, perfiles, agenda, seguimiento SIME, comunidad, administración, retención y push. Con mantenimiento activado, el shell respondió 200, las rutas API y mutaciones respondieron 503 y no hubo solicitudes SQL.
- Importadores Workerd: SIME, FDCI, Juntas/Padrones, CeNET/INET e INFoD/AulaS-TIC crearon cinco registros sintéticos; estado de Juntas, CeNET e INFoD quedó `OK`. Control privado: 61 lecturas/81 escrituras; catálogo público: 11 lecturas/39 escrituras. No hubo tabla privada `user` en el esquema público.
- Noticias e IA Workerd: ciclo crear/editar/aprobar/publicar/actualizar/retirar y proyecciones outbox aprobados; permisos de IA y proveedores simulados aprobaron éxito y fallo; notificaciones privadas conservaron aislamiento e idempotencia; dispatch de push terminó con cero envíos.
- Suite completa: 755/755; suite Turso canary: 63/63. TypeScript y build: aprobados. ESLint: cero errores y ocho advertencias ya existentes. Actionlint 1.7.12 validó todos los workflows; se verificó el checksum oficial del binario. Auditoría estricta: `independentBlockers: []`, configuración local sin bindings D1 ni cron.

El código conserva adaptadores D1 para transición y rollback; la evidencia de Workerd demuestra que las rutas ejercitadas no los usan cuando D1 está ausente. Los módulos productivos aún no se declaran recuperados: sincronizadores y Cron siguen cerrados.

## Secuencia operativa pendiente

1. Revisar y aprobar el PR de este candidato. Antes de una migración, los gates de workflows deben estar presentes en la rama por defecto; el verificador de Apply lee y exige esa referencia. No usar bypass.
2. Autorizar el despliegue del release que incorpora las compuertas en los siete Workers escritores. El despliegue por sí solo conserva los procesos cerrados; habilita el gate de mantenimiento del código.
3. Configurar `D1_TURSO_MIGRATION_FREEZE=true` y `DOCENTETUC_MAINTENANCE_MODE=true` en los siete Workers. Una comprobación de Apply debe confirmar flag, ejecuciones vacías, contenido activo con gate y budgets frescos antes de exportar. Cualquier Worker sin gate detiene la operación.
4. Esperar Analytics D1 suficientemente fresca y con margen conservador sobre el límite de cuota; no sustituir intervalos faltantes por cero. Mantener límites `D1_TURSO_MAX_ROWS=750000` y `D1_TURSO_MAX_BYTES=200000000`; el recuento y los bytes del dump se vuelven a controlar localmente antes de importar.
5. Confirmar que el runtime Cloudflare dispone del secreto de lectura pública `TURSO_READ_AUTH_TOKEN` ya autorizado. El token de sincronización del workflow se mantiene separado para las escrituras del importador.
6. Ejecutar el workflow `turso-public-catalog-migrate.yml` desde la rama revisada con `mode=diagnose`, `execute=false`. Solo cuando ambos preflights y el diagnóstico estén frescos y `READY_FOR_REVIEW`, autorizar una corrida `mode=migrate`, `execute=true` en Apply. No iniciar mientras Cloudflare siga bloqueado.
7. La transferencia y conciliación no cambian lectores. Para el corte se requiere una segunda autorización explícita; rollback previo o posterior conserva sus compuertas y debe obtener un par de cuotas fresco.

## Bloqueos que siguen fuera del código

- **Cloudflare:** el historial Analytics con huecos no acredita el presupuesto actual de D1. Sin nueva observación suficientemente fresca, GO permanece denegado.
- **Costo de reanudación:** un nuevo intento del job completo vuelve a ejecutar `wrangler d1 export`; el tamaño del dump se verifica después de exportar y las métricas físicas de esa exportación no están en el ledger acumulado. No se ejecutará exportación productiva hasta establecer presupuesto operativo para esa operación o confirmar oficialmente su contabilización.
- **Workers:** su código activo en producción todavía requiere un release aprobado. El candidato no hizo despliegue ni activó freeze.
- **Rama por defecto:** aún debe incorporar las compuertas del workflow por PR revisado antes de que el ejecutor pueda acreditar que los escritores existentes obedecen el freeze.
- **Credenciales runtime:** el token público de lectura debe estar configurado en el runtime destino; no se genera ni se solicita su valor por chat.
- **Datos:** exportación D1, inicialización remota adicional, importación, cambio de autoridad, activación de lectores y Cron continúan sin ejecutar.

## CI del candidato

El primer chequeo del PR detectó un cambio esperado en la huella estricta del inventario: se añadieron tres workflows de escritura con el gate de freeze y el smoke sintético de importadores. La ruta/inventario de permisos no cambió. Se actualizó únicamente el SHA-256 revisado; los recuentos de rutas y rutas que conservan adaptadores D1 siguen en 43/43. La prueba local estricta pasó 6/6 y el chequeo del PR pasó en [run 47512483948](https://github.com/possee41/docentetuc/actions/runs/47512483948); el push asociado también pasó en [run 47512480813](https://github.com/possee41/docentetuc/actions/runs/47512480813).
