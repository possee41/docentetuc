import test from "node:test";
import assert from "node:assert/strict";
import {
  cachedWeatherRecord, classifyMetar, formatWeatherTime, isDaylightTucuman, loadWeatherSnapshot,
  parseAwcMetar, parseCurrentWeather, parseWeatherApiResponse, resetWeatherMemoryCache,
  WEATHER_CACHE_MS, WEATHER_CACHE_VERSION, WEATHER_REFERENCE, WEATHER_STALE_MS,
  weatherAgeLabel, weatherCondition, weatherConditionDetails, weatherIcon, type HomeWeather,
} from "./weather.ts";

const NOW = Date.parse("2026-12-15T18:20:00.000Z");
const sampleMetar = {
  icaoId: "SANT", reportTime: "2026-12-15T18:00:00.000Z", temp: 27,
  rawOb: "METAR SANT 151800Z 26004KT 190V280 9999 FEW030 BKN050 FEW060TCU 27/17 Q1014",
  lat: -26.841, lon: -65.105, name: "Tucuman/Matlenzo Intl, T, AR", cover: "FEW",
  clouds: [{ cover: "FEW", base: 3000 }, { cover: "BKN", base: 5000 }, { cover: "FEW", base: 6000 }],
};
const sampleOpenMeteo = {
  latitude: -26.818981, longitude: -65.18274, elevation: 448,
  current: { time: "2026-12-15T15:15", temperature_2m: 28.1, weather_code: 53, is_day: 1, precipitation: 0.18 },
};

test("mapea códigos WMO oficiales y rechaza códigos desconocidos", () => {
  assert.equal(weatherCondition(0, true)?.condition, "Despejado");
  assert.equal(weatherCondition(0, false)?.icon, "🌙");
  assert.equal(weatherCondition(2, true)?.icon, "⛅");
  assert.equal(weatherCondition(2, false)?.icon, "☁️");
  assert.equal(weatherCondition(3, true)?.condition, "Nublado");
  assert.equal(weatherCondition(45, true)?.condition, "Niebla");
  assert.equal(weatherCondition(51, true)?.condition, "Llovizna");
  assert.equal(weatherConditionDetails(53, true)?.scene, "drizzle");
  assert.equal(weatherCondition(57, true)?.condition, "Llovizna helada");
  assert.equal(weatherCondition(61, true)?.condition, "Lluvia");
  assert.equal(weatherConditionDetails(80, true)?.scene, "rain");
  assert.equal(weatherCondition(71, true)?.condition, "Nieve");
  assert.equal(weatherCondition(95, true)?.condition, "Tormenta");
  assert.equal(weatherCondition(99, true)?.condition, "Tormenta con granizo");
  assert.equal(weatherCondition(500, true), null);
  assert.equal(weatherConditionDetails(4, true), null);
});

test("interpreta la condición observada del METAR SANT sin confundir nubes con llovizna", () => {
  const weather = parseAwcMetar([sampleMetar], NOW);
  assert.ok(weather);
  assert.equal(weather.temperature, 27);
  assert.equal(weather.condition, "Nublado");
  assert.equal(weather.scene, "cloudy");
  assert.equal(weather.observedAt, "2026-12-15T18:00:00.000Z");
  assert.equal(weather.source.id, "awc-metar");
  assert.equal(weather.source.kind, "observation");
  assert.equal(weather.source.station, "SANT");
  assert.match(String(weather.source.distanceKm), /^1[0-9](\.\d)?$/u);
  assert.equal(weather.location.latitude, WEATHER_REFERENCE.latitude);
  assert.equal(weather.location.longitude, WEATHER_REFERENCE.longitude);
});

test("clasifica fenómenos METAR actuales por token de tiempo", () => {
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT 9999 -DZ OVC020 20/18 Q1010"), "drizzle");
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT 9999 -RA BKN020 20/18 Q1010"), "rain");
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT 9999 SHRA SCT025 20/18 Q1010"), "showers");
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT 9999 TSRA BKN020CB 20/18 Q1010"), "thunderstorm");
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT 9999 +TSRAGR BKN020CB 20/18 Q1010"), "thunderstorm-hail");
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT 9999 FG OVC005 12/12 Q1010"), "fog");
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT 9999 BR SCT020 12/12 Q1010"), "mist");
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT CAVOK 25/12 Q1010"), "clear");
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT 9999 SCT025 25/12 Q1010"), "partly-cloudy");
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT 9999 OVC020 25/12 Q1010"), "cloudy");
  assert.equal(classifyMetar("METAR SANT 151800Z 26004KT 9999 FEW025 25/12 Q1010"), "mostly-clear");
});

test("rechaza observaciones viejas, temperaturas inválidas o datos sin tiempo", () => {
  assert.equal(parseAwcMetar([sampleMetar], NOW + 3 * 60 * 60 * 1000), null);
  assert.equal(parseAwcMetar([{ ...sampleMetar, temp: null }], NOW), null);
  assert.equal(parseAwcMetar([{ ...sampleMetar, reportTime: undefined, obsTime: undefined }], NOW), null);
  assert.equal(parseAwcMetar([], NOW), null);
});

test("Open-Meteo queda marcado como estimación del modelo y usa la grilla real", () => {
  const model = parseCurrentWeather(sampleOpenMeteo, NOW);
  assert.ok(model);
  assert.equal(model.temperature, 28);
  assert.equal(model.condition, "Llovizna");
  assert.equal(model.scene, "drizzle");
  assert.equal(model.source.kind, "model");
  assert.equal(model.source.id, "open-meteo");
  assert.equal(model.source.grid?.latitude, -26.818981);
  assert.equal(model.source.grid?.longitude, -65.18274);
  assert.match(model.source.note || "", /no es una observación/u);
  assert.equal(parseCurrentWeather({ ...sampleOpenMeteo, current: { ...sampleOpenMeteo.current, time: "2026-12-15T10:00" } }, NOW), null);
  assert.equal(parseCurrentWeather({ ...sampleOpenMeteo, current: { ...sampleOpenMeteo.current, is_day: 2 } }, NOW), null);
});

test("la caché v1 vieja se invalida y la v2 vencida se conserva desactualizada", () => {
  const weather = parseAwcMetar([sampleMetar], NOW) as HomeWeather;
  assert.equal(cachedWeatherRecord({ fetchedAt: NOW, weather }, NOW), null);
  const entry = { version: WEATHER_CACHE_VERSION, fetchedAt: NOW, weather };
  const fresh = cachedWeatherRecord(entry, NOW + WEATHER_CACHE_MS - 1);
  assert.ok(fresh); assert.equal(fresh.fresh, true); assert.equal(fresh.stale, false);
  const stale = cachedWeatherRecord(entry, NOW + WEATHER_CACHE_MS + 1);
  assert.ok(stale); assert.equal(stale.fresh, false); assert.equal(stale.stale, true);
  assert.equal(cachedWeatherRecord(entry, NOW + WEATHER_STALE_MS + 1), null);
  assert.equal(cachedWeatherRecord({ ...entry, weather: { ...weather, scene: "unknown" } }, NOW + 1), null);
});

test("día/noche y formato de hora usan la zona horaria de Tucumán", () => {
  assert.equal(isDaylightTucuman(Date.parse("2026-12-15T12:00:00Z")), true);
  assert.equal(isDaylightTucuman(Date.parse("2026-12-15T22:30:00Z")), false);
  assert.equal(formatWeatherTime("2026-12-15T18:00:00.000Z"), "15:00");
  assert.equal(weatherAgeLabel("2026-12-15T18:00:00.000Z", NOW), "hace 20 min");
});

test("carga primero la observación METAR y usa Open-Meteo solo como respaldo etiquetado", async () => {
  resetWeatherMemoryCache();
  const awcFetch = async (input: RequestInfo | URL) => String(input).includes("aviationweather.gov") ? Response.json([sampleMetar]) : Response.json(sampleOpenMeteo);
  const observed = await loadWeatherSnapshot({ fetchImpl: awcFetch as typeof fetch, now: NOW, bypassCache: true });
  assert.equal(observed.weather.source.kind, "observation");
  assert.equal(observed.weather.condition, "Nublado");
  resetWeatherMemoryCache();
  const fallbackFetch = async (input: RequestInfo | URL) => String(input).includes("aviationweather.gov") ? new Response("unavailable", { status: 503 }) : Response.json(sampleOpenMeteo);
  const fallback = await loadWeatherSnapshot({ fetchImpl: fallbackFetch as typeof fetch, now: NOW, bypassCache: true });
  assert.equal(fallback.weather.source.kind, "model");
  assert.equal(fallback.weather.condition, "Llovizna");
  assert.equal(parseWeatherApiResponse(fallback)?.weather.source.kind, "model");
  assert.equal(parseWeatherApiResponse({ ...fallback, fetchedAt: "x" }), null);
  assert.equal(weatherIcon(fallback.weather, false), fallback.weather.icons.night);
});

test("si ambas fuentes fallan devuelve error honesto salvo memo válido previo", async () => {
  resetWeatherMemoryCache();
  const failFetch = async () => new Response("unavailable", { status: 503 });
  await assert.rejects(() => loadWeatherSnapshot({ fetchImpl: failFetch as typeof fetch, now: NOW, bypassCache: true }), /No weather source available/u);
  const okFetch = async (input: RequestInfo | URL) => String(input).includes("aviationweather.gov") ? Response.json([sampleMetar]) : Response.json(sampleOpenMeteo);
  const first = await loadWeatherSnapshot({ fetchImpl: okFetch as typeof fetch, now: NOW, bypassCache: true });
  const memo = await loadWeatherSnapshot({ fetchImpl: failFetch as typeof fetch, now: NOW + 60_000 });
  assert.equal(memo, first);
});

test("consulta ambas fuentes en paralelo y no espera el timeout METAR si el modelo responde antes", async () => {
  resetWeatherMemoryCache();
  const slowAwc = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("aviationweather.gov")) return Promise.resolve(Response.json(sampleOpenMeteo));
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const abort = () => reject(new DOMException("Aborted", "AbortError"));
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
    });
  }) as typeof fetch;
  const started = Date.now();
  const fallback = await loadWeatherSnapshot({ fetchImpl: slowAwc, now: NOW, bypassCache: true, awcTimeoutMs: 40, modelTimeoutMs: 200 });
  assert.equal(fallback.weather.source.kind, "model");
  assert.ok(Date.now() - started < 150, "el respaldo no debe agotar los 6 s del METAR");
});

test("una observación METAR válida cancela el modelo y conserva la prioridad oficial", async () => {
  resetWeatherMemoryCache();
  let modelAborted = false;
  const fastAwc = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("aviationweather.gov")) return Promise.resolve(Response.json([sampleMetar]));
    return new Promise<Response>((_resolve, reject) => {
      const abort = () => { modelAborted = true; reject(new DOMException("Aborted", "AbortError")); };
      if (init?.signal?.aborted) abort();
      else init?.signal?.addEventListener("abort", abort, { once: true });
    });
  }) as typeof fetch;
  const result = await loadWeatherSnapshot({ fetchImpl: fastAwc, now: NOW, bypassCache: true, awcTimeoutMs: 500, modelTimeoutMs: 500 });
  assert.equal(result.weather.source.kind, "observation");
  assert.equal(result.weather.source.id, "awc-metar");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(modelAborted, true);
});
