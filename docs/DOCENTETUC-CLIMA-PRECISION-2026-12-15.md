# DocenteTuc — Precisión y representación del clima (candidata 2026-12-15)

**Rama candidata:** `feat/clima-precision-20261215`  
**Base:** `4d77c07` (producción web del 2026-12-15, sin los commits de DocenteTuc Admin)  
**Estado:** candidata local para revisión. **No desplegada.**  
**Costo:** USD 0. Sin claves ni cuentas nuevas.

## 1. Diagnóstico

- **Coordenadas:** la app usaba una referencia fija de San Miguel de Tucumán, sin GPS, pero con dos longitudes distintas (`-65.2226` en Inicio y `-65.2225` en la barra). Open-Meteo ajustaba la consulta a su celda de modelo `-26.818981, -65.18274` (~4 km al este).
- **Falso «28 °C y llovizna»:** el 2026-12-15 a las 15:15, Open-Meteo devolvía 28,1 °C, código 53 (llovizna) y 0,18 mm de precipitación del modelo. En el mismo momento el METAR oficial de SANT (Aeropuerto Internacional de Tucumán, Matienzo) vía NOAA AWC informaba `METAR SANT 151800Z 26004KT 190V280 9999 FEW030 BKN050 FEW060TCU 27/17 Q1014`: **27 °C, nublado, sin llovizna ni lluvia**. Se mostraba una estimación del modelo como observación confirmada.
- **Caché:** `localStorage` v1 guardaba `{ fetchedAt, weather }` 30 minutos sin fuente, tipo de dato, hora del dato ni coordenadas; una entrada vieja podía persistir y no se mostraba antigüedad. Tampoco se forzaba `cache: "no-store"`.
- **Códigos y pronóstico:** la tabla WMO era razonable pero no distinguía escena visual, ícono nocturno de parcialmente nublado ni si el dato era observación o estimación. No se validaba la hora del dato.
- **Inicio / indicador superior:** estados separados mediante evento; el paisaje mezclaba llovizna con lluvia y no tenía variantes explícitas día/noche ligadas a la hora local.

## 2. Correcciones

- **Endpoint propio `GET /api/weather`** (`Cache-Control: no-store`). El navegador ya no llama a fuentes externas ni envía ubicación; el servidor consulta con coordenadas fijas.
- **Primario:** METAR SANT (NOAA Aviation Weather Center), observación horaria real, gratuita y sin clave. Se valida estación, temperatura, hora (máx. 2 h) y fenómenos (`TS`, `DZ`, `RA`, `SH`, `FZ`, `SN`, `GR`, `FG`, `BR`, etc.) y capas de nubes (`FEW/SCT/BKN/OVC`). Distancia a la referencia: ~11,8 km; se informa la estación.
- **Respaldo:** Open-Meteo `current` solo si SANT falla o está vencido, siempre rotulado **«Estimación del modelo · no confirmada»**, con grilla y sin usar pronóstico horario/diario como condición actual. Memoria del servidor: 5 minutos.
- **Ubicación y hora visibles:** referencia única **San Miguel de Tucumán, Tucumán** (`-26.8241, -65.2226`). El indicador superior y el chip de Inicio abren un detalle con condición, temperatura, tipo de dato, ubicación, coordenadas, hora del dato en zona horaria de Tucumán, antigüedad («hace X min»), fuente/estación, última consulta, botón «Actualizar clima» y aviso de que no se usa GPS. El paisaje muestra referencia y hora (`OBS.`/`EST.`).
- **Caché:** clave local v1 con **esquema versión 2**; las entradas viejas se descartan. Ventana fresca 10 min, actualización al recuperar conexión/volver a la pestaña/cada minuto si venció; hasta 12 h se conserva la copia marcada como desactualizada. Respuesta sin caché HTTP; Service Worker ya excluye `/api/`. Estado compartido `useHomeWeather()` con `useSyncExternalStore` para barra, chip, detalle y paisaje.
- **WMO y escenas:** tabla completa (códigos 0–99 relevantes, helados y chubascos), códigos desconocidos rechazados, etiqueta + escena + íconos día/noche. Toda estimación se rotula «estimado»/«no confirmada»; la observación indica estación y hora.
- **Paisaje:** `data-weather` (`clear`, `cloudy`, `drizzle`, `rain`, `storm`; se conservan `fog` y `snow`) y `data-daylight` (`day`/`night`) con el horario automático 7–19 de Tucumán. Variantes visuales para las 5 condiciones × día/noche: sol/luna/estrellas, nubes, llovizna fina y lenta, lluvia más intensa, tormenta con rayo; se mantiene el tema automático, el diseño lavanda, carrusel y `prefers-reduced-motion`.
- **Privacidad:** `app/privacidad/page.tsx` y `docs/google-play-data-safety.md` actualizados (servidor consulta AWC/NOAA y Open-Meteo; navegador solo `/api/weather`; créditos).

## 3. Evaluación de fuentes alternativas (USD 0)

| Fuente | Tipo | Prueba 2026-12-15 | Evaluación |
|---|---|---|---|
| **NOAA AWC — METAR SANT** | Observación horaria oficial, sin clave | 200; 27 °C, `FEW030 BKN050`, sin fenómenos, VFR | **Elegida primaria.** Corrige la llovizna falsa. Requiere proxy server-side (sin CORS). A ~11,8 km del centro; se informa la estación. |
| **Open-Meteo** | Modelo `current`, sin clave | 200; 28,1 °C, código 53, 0,18 mm, grilla ~4 km | **Respaldo etiquetado como estimación.** Licencia CC BY 4.0. |
| **SMN** (`ws.smn.gob.ar/map_items/weather`) | Observación oficial argentina, sin clave | `503 Service Unavailable`; `ws1.smn.gob.ar/v1/*` `401 Unauthorized`; `www.smn.gob.ar` desafío Cloudflare `403` | **No apta como dependencia automática hoy.** Reevaluar si publica un endpoint estable. |
| **Met.no** | Modelo, sin clave | 200; 27,8 °C, chubascos | Otro modelo, no observación; no mejora el caso. Descartada. |
| APIs comerciales | Modelo/estación con clave | No evaluadas a fondo | Requieren cuenta/clave/planes; no superan a METAR SANT a costo cero. Descartadas. |

## 4. Verificación de la candidata

- Pruebas focalizadas: **21/21 OK** (`home-context`, `weather`, `weather-ui`, `privacy-copy`; más `theme`): WMO, METAR SANT, fenómenos, vencimiento, caché v1→v2, respaldo etiquetado, fallo de fuentes, privacidad y coherencia visual.
- TypeScript y ESLint: sin errores en la corrida de cierre (los cambios se validaron con `tsc --noEmit --incremental` y ESLint focalizado; el build de producción también finalizó OK).
- Build local: `node scripts/run-framework.mjs build && node scripts/prepare-worker.mjs` OK; `/api/weather` presente en el manifiesto.
- Endpoint real en vista previa local: `200` con observación `awc-metar` de SANT: **27 °C, Nublado**, `observedAt 2026-12-15T19:00:00.000Z`, estación a 11,8 km. La consulta anterior de Open-Meteo devolvía 28,1 °C y código 53 (Llovizna).
- Vista previa Firefox headless con Wrangler: escritorio y móvil muestran `27 °C · Nublado`, `Observación · San Miguel de Tucumán · 16:00`, sin desborde horizontal; el detalle muestra observación, referencia, coordenadas, hora/antigüedad, fuente/estación, última consulta y aviso de GPS; el modal cierra con botón/Escape. Se revisaron las 10 variantes de paisaje (5 condiciones × día/noche). axe-core WCAG 2.1 AA: **0 violaciones** en escritorio claro, móvil claro, escritorio oscuro y detalle.
- Evidencia local: capturas de escritorio/móvil, claro/oscuro, detalle y las 10 variantes de paisaje revisadas en la vista previa local (el directorio temporal de capturas se limpió al reiniciarse el entorno de trabajo).
- Alcance: rama independiente desde `4d77c07`; sin archivos de DocenteTuc Admin, sin despliegue, sin cambios de datos/bindings/Service Worker.
