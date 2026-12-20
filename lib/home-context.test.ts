import test from "node:test";
import assert from "node:assert/strict";
import { greetingForHour, localTime } from "./home-context.ts";
import { cachedWeather, parseCurrentWeather, WEATHER_CACHE_MS, WEATHER_CACHE_VERSION, weatherCondition, type HomeWeather } from "./weather.ts";

test("saluda según las tres franjas de la hora local, incluidos los límites", () => {
  for (const hour of [0, 4, 23]) assert.equal(greetingForHour(hour), "Buenas noches");
  for (const hour of [5, 11]) assert.equal(greetingForHour(hour), "Buenos días");
  for (const hour of [12, 19]) assert.equal(greetingForHour(hour), "Buenas tardes");
  assert.equal(greetingForHour(20), "Buenas noches");
});

test("cambia de saludo al cruzar cada franja horaria local", () => {
  const date = new Date(2026, 8, 30, 4, 59);
  const sequence: Array<[number, number, string]> = [[5, 0, "Buenos días"], [12, 0, "Buenas tardes"], [20, 0, "Buenas noches"]];
  assert.equal(greetingForHour(date.getHours()), "Buenas noches");
  for (const [hour, minute, expected] of sequence) { date.setHours(hour, minute); assert.equal(greetingForHour(date.getHours()), expected); }
});

test("formatea la hora local del dispositivo con dos dígitos", () => {
  const date = new Date(2026, 8, 30, 1, 5);
  assert.equal(localTime(date), "01:05");
  date.setHours(20, 0);
  assert.equal(localTime(date), "20:00");
});

test("interpreta únicamente datos meteorológicos válidos de la API", () => {
  const now = Date.parse("2026-12-15T18:20:00Z");
  const parsed = parseCurrentWeather({ latitude: -26.819, longitude: -65.183, current: { time: "2026-12-15T15:15", temperature_2m: 18.4, weather_code: 0, is_day: 0 } }, now);
  assert.ok(parsed);
  assert.equal(parsed.temperature, 18);
  assert.equal(parsed.condition, "Despejado");
  assert.equal(parsed.icon, "🌙");
  assert.equal(parsed.scene, "clear");
  assert.equal(parsed.source.kind, "model");
  assert.equal(parsed.observedAt, "2026-12-15T18:15:00.000Z");
  assert.deepEqual(weatherCondition(2, true), { condition: "Parcialmente nublado", icon: "⛅" });
  assert.equal(parseCurrentWeather({ current: { time: "2026-12-15T15:15", temperature_2m: null, weather_code: 0, is_day: 1 } }, now), null);
  assert.equal(parseCurrentWeather({ current: { time: "2026-12-15T15:15", temperature_2m: 18, weather_code: 500, is_day: 1 } }, now), null);
  assert.equal(parseCurrentWeather({ current: { time: "2026-12-15T15:15", temperature_2m: 18, weather_code: 0 } }, now), null);
});

test("usa solo clima cacheado vigente y vuelve al fallback al vencer", () => {
  const weather: HomeWeather = {
    temperature: 24, condition: "Despejado", icon: "☀️", icons: { day: "☀️", night: "🌙" }, scene: "clear",
    observedAt: "2026-12-15T18:00:00.000Z", isDay: true,
    source: { id: "awc-metar", name: "METAR SANT · NOAA AWC", kind: "observation", station: "SANT" },
    location: { name: "San Miguel de Tucumán", province: "Tucumán", country: "Argentina", latitude: -26.8241, longitude: -65.2226 },
  };
  const entry = { version: WEATHER_CACHE_VERSION, fetchedAt: 1000, weather };
  assert.deepEqual(cachedWeather(entry, 1000 + WEATHER_CACHE_MS - 1), weather);
  assert.equal(cachedWeather(entry, 1000 + WEATHER_CACHE_MS), null);
  assert.equal(cachedWeather(entry, 999), null);
  assert.equal(cachedWeather({ fetchedAt: 1000, weather }, 1001), null);
  assert.equal(cachedWeather({ ...entry, weather: { ...weather, temperature: NaN } }, 1001), null);
});
