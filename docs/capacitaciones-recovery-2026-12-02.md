# Recuperación de Capacitaciones — 02/12/2026

**Candidato local, sin desplegar.** Rama `recovery/capacitaciones-20261202`,
base productiva `b433451bc1055d50bf747a53e3e6f5f2aa7546f6`.

## Causa raíz

`/api/public-app` devolvía 400 publicaciones para toda la app. La consulta
`APP_PUBLICATIONS_QUERY` mezcla `vacante`, `capacitacion` y `junta` en un corte
de 400 filas ordenado por fechas y `updated_at`. Tras la importación de Juntas,
los registros recientes de Comunicados ocuparon el corte:

| Tipo en el payload productivo | Filas |
|---|---:|
| Información | 19 |
| Vacantes SIME | 35 |
| Junta/Padrones/Comunicados | 346 |
| **Capacitaciones** | **0** |

La sección de Capacitaciones usa ese payload y filtra `kind=capacitacion`;
por eso mostraba «0 en esta selección», aunque D1 conservaba los registros.
La vista inicia en `Todas`, las funciones de plataforma y los filtros no eran
la causa.

## Evidencia D1

Consulta remota de solo lectura: **385 capacitaciones almacenadas**, todas con
`kind=capacitacion`:

| Fuente | Filas | Última actualización observada |
|---|---:|---|
| Capacitación Docente / FDCI | 270 | 01/11/2026 |
| CeNET / INET | 50 | 08/11/2026 |
| INFoD / AulaS-TIC | 65 | 09/11/2026 |

`sync_state` registra OK, pero está viejo:

- FDCI: último éxito 11/10/2026; último intento 30/11.
- CeNET: último éxito 09/11/2026.
- INFoD: último éxito 09/11/2026.

El workflow `Production daily sources` está habilitado para INFoD y CeNET, pero
sus últimas ejecuciones observadas (30/11, 23:17 y 23:37 UTC) fallaron antes de
la sincronización con `DAILY_HALTED_REVIEW_REQUIRED`. La última corrida
completada con éxito fue SIME (22:21 UTC). La automatización FDCI aparece
deshabilitada. No se modificaron workflows ni se ejecutaron importaciones.
Los registros almacenados siguen disponibles, pero su frescura es limitada y
la interfaz debe mostrar la advertencia de fuente correspondiente.

La consulta productiva de `/api/public-app` confirmó 200, 400 filas y 0
capacitaciones. La pantalla `/?section=capacitaciones` mostraba 0 resultados.

## Solución candidata

Commit de código: `81deb49517c2e857b13e3bec86603e24de9af850`.

Cambios:

- `lib/public-app.ts` conserva sin cambios `APP_PUBLICATIONS_QUERY` (incluida la
  query compartida con IA) y agrega una selección acotada, de hasta 1.000 filas,
  solo para `kind=capacitacion`.
- Une ese complemento con el payload general y deduplica por ID.
- Mantiene filtros y UI existentes; no cambia clasificación, enlaces ni datos
  de inscripción. Los campos se transportan desde las mismas columnas D1.
- Extiende las pruebas de API/caché y añade un test con la forma de producción:
  el corte general da 400 y 0 cursos; el payload complementario devuelve 385,
  270 FDCI + 50 CeNET + 65 INFoD, sin IDs duplicados y sin perder las otras
  filas del corte general.
- Actualiza el canary local de caché para medir también la tercera consulta.

Impacto estimado por miss de caché: una consulta D1 adicional, ~385 filas de
capacitaciones y **1.889.946 bytes** serializados, calculados sobre los campos
públicos actuales. El payload anterior medido fue ~2,68 MB; el combinado se
estima en ~4,6 MB. La caché actual dura 60 s; los hits siguen sin lecturas D1.
No se añaden índices, tablas, dependencias, importaciones ni cachés nuevas.

## Validación local

| Control | Resultado |
|---|---|
| `lib/*.test.ts` | **604/604** |
| Capacitaciones, API/cache y filtros existentes | **59/59** |
| TypeScript | **0 errores** |
| Build | **0** |
| `prepare-worker` | **0** |
| Guard de release | **OK**, 25 archivos / 34 migraciones |

El test del endpoint valida los 385 registros y las 3 plataformas. El test de
cache verifica MISS/HIT, privacidad, expiración y ausencia de escrituras D1.
Los filtros de plataforma, modalidad, fechas, cupos, orden y compatibilidad
continúan cubiertos por sus pruebas existentes, sin modificar esos módulos.

## Seguridad, límites y estado de publicación

- Worktree independiente: `C:\Users\joaquin\AppData\Local\Temp\opencode\docentetuc-capacitaciones-recovery-20261202`.
- Sin cambios fuera de los 6 archivos del endpoint y pruebas.
- Sin cambios D1, migraciones, workflows, variables, secretos, SIME, Comunicados,
  PublicSnapshot, Noticias, IA ni Durable Objects.
- Sin push ni despliegue. Producción sigue en web
  `310e3867-3eef-4ff3-80f9-6d26b843a581`.
- La actividad de sincronización de origen está separadamente bloqueada por
  `DAILY_HALTED_REVIEW_REQUIRED`; no se eludió esa protección.

Para activar la recuperación en producción se necesita autorización explícita
de despliegue. La verificación posterior deberá confirmar 200, más de 0 cursos
en `Todas`, filtros de FDCI/INFoD/CeNET, enlaces oficiales y el estado de
frescura. No activar ni cambiar automatizaciones como parte del despliegue.
