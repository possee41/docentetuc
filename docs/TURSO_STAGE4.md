# Etapa 4: cuotas Turso y transición productiva

## Estado

Esta preparación está en `feat/turso-secondary-db`. No se ejecutó SQL ni se leyeron filas de D1 productiva, no se exportaron registros productivos, no se desplegó y no se activó cron ni sincronización productiva. El corte de métricas de Cloudflare Analytics de la validación definitiva se documenta abajo; no consulta filas.

## Acceso a cuotas y consumo observado

El secreto `TURSO_PLATFORM_READ_TOKEN` llegó al job protegido sin que se imprimiera su valor. El token configurado está limitado al grupo `default` con permiso `read`.

- `GET /v1/organizations/possee41/usage` respondió **403**. El scope de grupo no autoriza el uso agregado de la organización.
- `GET /v1/organizations/possee41/databases/docentetuc-public-test/usage` respondió **200**. Devuelve consumo de esa base para el mes calendario, no confirma el total de todas las bases de la organización.
- `GET /v1/organizations/possee41/databases/docentetuc-public-test/stats` respondió **404**; no obtuvimos desglose por consulta.
- La suscripción y el estado de sobrecuotas no pudieron leerse con el token actual.

La API de uso por base informó el 2 de diciembre de 2026, desde el 1 de diciembre UTC hasta la consulta: **326.535 filas leídas**, **181.653 escritas**, **90.112 bytes almacenados**, **0 bytes sincronizados**, **19.584.457 bytes de entrada** y **1.451.385 bytes de salida**. Es el valor observado más reciente para esta base; una lectura anterior coincidía con los contadores del panel enviados por el operador. La transferencia de entrada/salida de la API es distinta de la cuota `bytes_synced`.

Usando los límites Free publicados —500 M lecturas, 10 M escrituras, 5 GB almacenamiento y 3 GB de sync—, el uso de **esta base de prueba** representa aproximadamente 0,065%, 1,816%, 0,002% y 0% respectivamente. Quedan 499.673.467 lecturas, 9.818.355 escrituras, 4.999.909.888 bytes de almacenamiento y 3.000.000.000 bytes de sync. **No son márgenes de toda la organización** mientras la API organizacional siga denegada; no se afirma que el gasto total de la organización sea cero a partir de esos valores.

Evidencia sanitizada: [`platform-access`](./evidence/2026-12-02-turso-stage4-platform-access.json), [`database-usage`](./evidence/2026-12-02-turso-stage4-database-usage.json), [`latest database usage`](./evidence/2026-12-02-turso-stage4-database-usage-latest.json) y [último preflight de lectura](https://github.com/possee41/docentetuc/actions/runs/46841590154).

## Por qué las escrituras superaron la estimación

La estimación de 20.402 era DML lógico de **una** corrida completa: 10.201 inserciones y las mismas 10.201 eliminaciones al limpiar. En Etapa 3 hubo tres intentos con datos confirmados: uno parcial que insertó publicaciones/revisión y luego las limpió (aprox. 20.002 cambios), y dos corridas completas (20.402 cada una). Total esperado a nivel lógico: aproximadamente **60.806** cambios.

Antes de esas corridas, el panel mostraba 22 escrituras. El contador posterior de la base aumentó en 181.623; es **2,987 veces** el total lógico de esas corridas. Por eso el informe de Etapa 3 subestimaba el contador facturable: comparaba DML lógico de una corrida con el contador mensual acumulado después de varios intentos. El resto se parece a amplificación por índices: `publications` tiene tres índices secundarios y cada inserción/eliminación mantiene esos índices. Turso confirma que los índices agregan trabajo en inserciones y eliminaciones, pero la documentación no especifica un multiplicador facturable exacto; el endpoint `stats` no dio un desglose.

El microprobe remoto hizo exactamente una inserción, una actualización y una eliminación de una fila sintética, con limpieza confirmada. Las cuatro lecturas inmediatas de uso devolvieron el mismo valor. El último preflight, que hizo solo lecturas a la Platform API, observó +2 lecturas y +8 escrituras respecto a ese corte anterior. No hay atribución demostrada para el cambio (posible retraso de agregación u otra actividad de la base); por eso el probe **no permite fijar el multiplicador**. No se repitió el benchmark de 10.000 filas. Evidencia: [write accounting probe](./evidence/2026-12-02-turso-stage4-write-accounting-probe.json), [última medición](./evidence/2026-12-02-turso-stage4-database-usage-latest.json), [run 46839653897](https://github.com/possee41/docentetuc/actions/runs/46839653897) y [preflight posterior](https://github.com/possee41/docentetuc/actions/runs/46841590154).

Para el presupuesto se debe usar la métrica facturable, no contar sentencias ni filas de entrada como si fueran equivalentes. Como señal de riesgo, tres corridas de fixture-equivalente a 10.000 filas consumieron cerca de 181,6k escrituras acumuladas. Repetir esa carga completa cada seis horas 120 veces al mes daría un escenario de alrededor de 7,26 M escrituras, cercano al umbral interno del 75% de Free. No es una proyección del tráfico real, pero demuestra que un reconciliador completo frecuente puede consumir el presupuesto. El refresco debe seguir eventos de importación y aplicar deltas, no depender de una copia completa cada seis horas.

## Protección de recursos

`scripts/check-turso-free-usage.mjs` consulta consumo, calcula margen y falla al 75% por defecto. Con token de organización también consulta la suscripción y falla si el plan no es Free o si las sobrecuotas están activadas. El workflow de canary ya exige primero el gate central de Cloudflare y después el de Turso. El token de grupo causa un cierre seguro: no autoriza que continúe la canary.

El Worker aislado también consulta el uso total y la suscripción **antes de abrir Turso o leer D1**. Ante 403, datos incompletos, overages activados o menos de 25% de margen, responde con `resource_budget` y no lee D1. Se mantiene el límite de D1 por corrida/día y el tamaño máximo por lotes. El Worker no está desplegado ni programado. Las pruebas locales verifican el cierre antes de D1/Turso y el paso de una cuota suficiente; no se usó el token remoto para activar el Worker.

El workflow de preflight de cuota está en [turso-usage-preflight.yml](../.github/workflows/turso-usage-preflight.yml). En esta rama se ejecuta por un commit marcado `[turso-usage]`; `workflow_dispatch` requiere que el archivo llegue a la rama predeterminada. Sin un token con scope organizacional, el job informa métricas por base y falla deliberadamente: no puede autorizar una operación que requiere presupuesto de toda la organización. No hay alerta programada mientras cron esté prohibido; el fallo del workflow genera la notificación normal de GitHub Actions.

## Intervención mínima requerida para cerrar el control

El token actual no alcanza para leer todo el presupuesto. Hace falta sustituir el valor del secreto `TURSO_PLATFORM_READ_TOKEN` por un token de Platform API **organization-scoped para `possee41` con el único scope `org:read`**. Turso limita `org:read` a tokens de organización; un token de grupo no puede obtener ese permiso. No requiere permiso SQL ni escritura. Mantener el nombre y environment existentes evita crear otro secreto. Después, ejecutar `turso-usage-preflight` para confirmar el total, `plan=free` y `overages=false`; el Worker y el canary quedarán bloqueados hasta que esa validación pase.

Referencias oficiales: [uso organizacional](https://docs.turso.tech/api-reference/organizations/usage), [permisos y alcance de API tokens](https://docs.turso.tech/api-reference/tokens/create), [suscripción y estado de overages](https://docs.turso.tech/api-reference/organizations/subscription), [uso por base y período](https://docs.turso.tech/api-reference/databases/usage), [uso facturable e índices](https://docs.turso.tech/help/usage-and-billing), [límites Free](https://turso.tech/pricing).

## Fuente de verdad, incrementalidad y recuperación

La proyección completa de `workers/turso-public-catalog-sync.mjs` sigue siendo un reconciliador acotado para preparación. No se presenta como sincronizador incremental ni como fuente de verdad. Para la transición, Turso debe pasar a ser el registro canónico de publicaciones públicas; D1 conserva cuentas, sesiones, relaciones privadas y referencias por ID estable. No se copian perfiles, guardados ni permisos a Turso.

Por cada origen (SIME, capacitaciones, Juntas/FDCI/INFoD/CeNET, comunicados y noticias), la adaptación propuesta es:

1. Al completar validación de una importación, emitir un lote versionado de `upsert` y tombstones con IDs actuales estables, revisión monotónica y hash del contenido.
2. Registrar el lote en un outbox transitorio dentro del commit del importador. Aplicarlo a Turso en transacciones pequeñas e idempotentes; no duplicar toda la publicación de forma permanente en ambos motores.
3. Marcar el lote entregado solo después del commit Turso. Si se corta entre lotes, reanudar el mismo `import_id`; comparar revisión/hash evita sobrescribir un cambio más nuevo. Mantener checkpoint por origen y edad del último éxito.
4. Para vacantes e inscripciones inmediatas, entregar el delta al finalizar cada importación, sin esperar cron. La reconciliación completa queda como reparación manual con presupuesto, no como camino normal.
5. Antes del corte de cada catálogo, comparar conteos, IDs, tombstones, hashes y paginación con fixture sintético; después de un catálogo y una ventana observada, retirar su lectura pública de D1. Las relaciones privadas siguen resolviendo por IDs.

La primera carga productiva queda fuera de esta autorización. Cuando se autorice, debe ser por catálogo, en lotes reanudables y con baseline/lecturas D1 aprobados por el gate de Cloudflare. La migración SQL es aditiva; no borrar las tablas ni los IDs existentes durante la transición.

## Rollback seguro

Mantener un switch de lectura por catálogo. Si Turso está incompleto o no saludable antes del corte, continuar leyendo D1. Una vez cortado, revertir el switch a D1 solo cuando el gate central confirme presupuesto D1 suficiente; no hacer fallback automático ante una caída de Turso si eso puede agotar D1. No deshacer ni borrar la proyección Turso: corregirla mediante la siguiente revisión/outbox y reconciliación autorizada. Las sesiones y relaciones privadas no participan del rollback.

## Verificaciones ejecutadas

- API de uso por base: contadores reales de diciembre actualizados; organization-level 403; Platform API secret presente y nunca impreso. El preflight reportó el corte por base y falló cerrado por falta de scope organizacional.
- Microprobe de escritura: tres operaciones sintéticas, cleanup completo, contadores inmediatos estables.
- Pruebas dirigidas `lib/turso-public-catalog.test.ts`: **13/13** pasaron, incluidas cuota denegada antes de D1/Turso, plan Free y overages apagados.
- `pnpm exec tsc --noEmit`: pasó.
- `wrangler deploy --dry-run --config wrangler.turso-sync-canary.jsonc`: pasó; empaquetó el Worker con la nueva guarda. No publicó.

No se consultaron tablas ni se ejecutó SQL contra D1 productiva, no se exportó catálogo productivo, no se modificaron sincronizadores activos, no se habilitó PublicSnapshot, producción ni cron. La única lectura posterior fue de métricas de cuota de Cloudflare Analytics, no de filas.

## Diagnóstico previo: token con solo `org:read` (2 de diciembre de 2026)

El secreto del environment `TURSO_INIT_AUTH_TOKEN` se actualizó a las 08:53 UTC. La corrida protegida comprobó sin imprimirlo que la credencial es válida (`GET /auth/validate` 200) y que corresponde al token `docentetuc-analytics-org`, organización `possee41`, sin grupo y con el único scope `org:read` (`GET /organizations/possee41/api-tokens` 200). La suscripción respondió 200. Sin embargo, con **ese mismo secreto**, el endpoint de uso organizacional y el fallback de uso por base respondieron **403**. La corrida falló cerrada y no generó márgenes automatizados. Evidencia: [reporte sanitizado](./evidence/2026-12-02-turso-stage4-org-quota-validation.json), [preflight 46847339664](https://github.com/possee41/docentetuc/actions/runs/46847339664).

Una consulta de solo lectura a través de la sesión autenticada del CLI Turso sí recibió el uso agregado exacto: **326.535 filas leídas, 181.653 escritas, 90.112 bytes almacenados y 0 bytes sincronizados**; 19.584.457 bytes de entrada y 1.451.385 de salida. La suscripción respondió **`starter`**, el nombre actual del nivel gratuito, con **overages=false** y ciclo mensual del **2 de diciembre de 2026 05:00 UTC** al **1 de enero de 2027 05:00 UTC**. El plan Free publicado cuesta USD 0 e incluye 500 M lecturas, 10 M escrituras, 5 GB y 3 GB de sync. Para esta organización queda un margen calculado de 499.673.465 lecturas, 9.818.347 escrituras, 4.999.909.888 bytes de almacenamiento y 3.000.000.000 bytes de sync. La evidencia conserva solo métricas y estados; no el token de sesión.

La diferencia de acceso queda aislada: las credenciales de CLI del operador leen el endpoint de uso, pero la credencial de automatización con el scope exacto exigido (`org:read`) no. La [documentación de permisos](https://docs.turso.tech/cli/auth/api-tokens/mint) confirma que el token no está limitado a grupo y que su permiso es `org:read`; la [API de uso organizacional](https://docs.turso.tech/api-reference/organizations/usage) documenta el endpoint, pero la solicitud real devuelve 403 para este token. No se amplió el scope ni se sustituyó por una credencial de sesión más poderosa. **El control automático queda fail-closed hasta resolver esta incompatibilidad de autorización con Turso**; el margen CLI es una medición real, pero no sirve como señal programática para la guarda actual.

Como validación separada de la lógica del Worker, se ejecutó `checkTursoFreeResourceBudget` contra la API real con la sesión local autenticada del CLI, conservada solo en memoria del proceso. El resultado fue `ok=true`, `plan=starter`, `freeTier=true`, `overages=false` y las métricas anteriores; no se guardó la credencial ni se imprimió. Esto valida umbrales y lectura real del guard, **pero no sustituye la validación con el secreto de GitHub**: con ese secreto la API de uso responde 403 y el Worker debe seguir bloqueando.

El chequeo combinado de canary intentó invocar el gate compartido de Cloudflare desde esta rama. GitHub lo bloqueó antes de iniciar el job porque `feat/turso-secondary-db` no está autorizada para el environment `juntas-production`; no se consultaron sus secretos ni se ejecutó el gate desde esa corrida. El job Turso falló por el 403 anterior y la validación sintética quedó omitida: [run 46847565722](https://github.com/possee41/docentetuc/actions/runs/46847565722).

Para comprobar la protección Cloudflare por separado se usó el workflow **manual y de solo lectura** desde la rama predeterminada. Consultó Analytics GraphQL, no ejecutó SQL ni leyó filas. Cerró con `safeToStart=false`: D1 reportó 8.520.065 filas leídas y 78.204 escritas, pero su métrica tenía 5.820.987 ms de antigüedad (la política exige menos de 1.800.000 ms). Workers estaba bajo el presupuesto proyectado; storage respondió `OK`. El gate bloqueó correctamente por métricas D1 vencidas: [run 46847728572](https://github.com/possee41/docentetuc/actions/runs/46847728572). No repetir la consulta hasta que el origen de Analytics vuelva a entregar métricas frescas.

### Condiciones pendientes antes de la primera migración

1. Turso debe confirmar/corregir por qué el API token exclusivo `org:read` obtiene 403 en `GET /organizations/possee41/usage`, o indicar oficialmente un permiso de solo lectura compatible que el operador autorice. No asumir que el margen mostrado por el CLI basta para una guarda automática.
2. El preflight Turso debe devolver uso organizacional y suscripción en una sola corrida, aceptar `starter` como Free, confirmar `overages=false` y pasar bajo el umbral del 75%.
3. GitHub debe permitir que el gate reutilizable de Cloudflare se ejecute desde la rama candidata de forma protegida, o la migración debe partir de una rama autorizada. La métrica D1 debe ser fresca y `safeToStart=true` antes de cualquier lectura productiva.
4. Ejecutar el dry-run funcional y la primera carga de **un catálogo** solo con autorización de migración; comparar conteos, IDs, hashes, tombstones, paginación y latencia, observar una ventana, y tener rollback por catálogo listo. No habilitar cron ni activar PublicSnapshot en esta etapa.

En esta actualización, `TURSO_FREE_RESOURCE_LIMITS` reconoce tanto `free` como `starter`; la guarda no relajó scopes ni el umbral de 75%. `lib/turso-public-catalog.test.ts` pasó **13/13**, `pnpm exec tsc --noEmit` pasó y el Worker aislado empaquetó con `wrangler deploy --dry-run`. No se desplegó.

## Resolución del permiso y estado final (2 de diciembre de 2026)

El token candidato `docentetuc-analytics-org-readcombo-20261202` se emitió con la sesión autenticada de Ubuntu usando exactamente `--org possee41 --scope org:read --scope read`, sin `--group`. **Antes de reemplazar el secreto**, el propio candidato pasó `GET /auth/validate`, apareció en el listado organizacional con ambos scopes exactos, y respondió 200 a uso, suscripción y uso de base. Como el uso quedó por debajo del 75%, plan `starter`/Free y `overages=false`, reemplacé `TURSO_PLATFORM_READ_TOKEN` en `TURSO_INIT_AUTH_TOKEN` por stdin a `gh secret set`, sin poner el valor en argumentos, archivos o logs.

El preflight posterior de GitHub Actions pasó: [run 46880704947](https://github.com/possee41/docentetuc/actions/runs/46880704947). Validó el token del secreto (200), el nombre/scope exacto sin grupo, el uso organizacional (200), la suscripción (200), el margen inferior al 75% y el ciclo de facturación vigente. Tras esa validación revocqué los tokens anteriores `docentetuc-analytics-read` (grupo `default`, solo `read`) y `docentetuc-analytics-org` (solo `org:read`). El listado del CLI dejó únicamente el token combinado. No hay consulta de soporte pendiente para Turso.

### Preflight de Cloudflare sin abrir la allowlist

Las allowlists de GitHub son disjuntas: `TURSO_INIT_AUTH_TOKEN` solo admite `feat/turso-secondary-db`; `juntas-production` admite `feat/1.2-sync-integration`, `fix/navigation-community-1.1` y las ramas `release/*` enumeradas, pero no la rama Turso. La ejecución combinada desde `feat/turso-secondary-db` se bloquea antes de acceder al environment Cloudflare. No cambié ninguna política ni copié secretos.

Para validar Cloudflare usé el workflow manual de Analytics desde la rama autorizada `fix/navigation-community-1.1`. La lectura se realizó por Cloudflare Analytics GraphQL; no hubo SQL ni lectura de filas D1. El informe actual volvió a `safeToStart=false`: en la ventana diaria midió **8.520.065 filas leídas**, **78.204 escritas** y **54.493.184 bytes de almacenamiento D1**, pero el grupo más reciente de lecturas/escrituras tenía **17.961.077 ms** de antigüedad frente al máximo de 1.800.000 ms. Workers proyectó 37.285 solicitudes de 100.000 (62.715 de margen); storage estaba disponible. La evidencia está en [run 46881556101](https://github.com/possee41/docentetuc/actions/runs/46881556101).

La forma segura de combinar hoy ambos controles es ejecutar Turso en `feat/turso-secondary-db` y Cloudflare en una rama que ya está autorizada para `juntas-production`, exigir éxito/frescura en ambos y detenerse ante cualquier fallo. No existe una rama autorizada para ambos environments. Una acción única requeriría cambiar la allowlist o transportar credenciales, así que no la forcé. El gate central de Cloudflare permanece fail-closed; la primera migración productiva sigue bloqueada hasta que Analytics entregue datos frescos y `safeToStart=true`.

El canary combinado posterior a la rotación confirmó que el job Turso pasa con el secreto nuevo; el job Cloudflare fue rechazado por la misma política de rama antes de iniciar pasos y la validación sintética quedó omitida: [run 46882073295](https://github.com/possee41/docentetuc/actions/runs/46882073295). Esto mantiene ambas protecciones activas y deja visible la incompatibilidad de allowlists, sin habilitar la rama candidata para el environment productivo.

Evidencia completa del candidato, conteos, revocaciones y estado de Cloudflare: [`read-scope-combination`](./evidence/2026-12-02-turso-stage4-readcombo-validation.json).
