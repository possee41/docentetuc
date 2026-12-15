import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("el navegador consulta el clima propio y no llamadas directas a fuentes externas", () => {
  const topbar = read("../components/app-topbar.tsx");
  const home = read("../components/home-banner-context.tsx");
  const store = read("../components/home-weather-store.ts");
  const route = read("../app/api/weather/route.ts");
  assert.ok(route.includes("loadWeatherSnapshot"));
  assert.ok(route.includes('"Cache-Control": "no-store"'));
  assert.ok(store.includes('fetch("/api/weather"'));
  assert.ok(store.includes('cache: "no-store"'));
  for (const source of [topbar, home, store]) assert.doesNotMatch(source, /api\.open-meteo\.com|aviationweather\.gov/u);
});

test("indicador superior, chip de Inicio y paisaje comparten el mismo estado meteorológico", () => {
  const topbar = read("../components/app-topbar.tsx");
  const home = read("../components/home-banner-context.tsx");
  const detail = read("../components/weather-detail.tsx");
  assert.ok(topbar.includes("useHomeWeather"));
  assert.ok(home.includes("useHomeWeather"));
  assert.ok(topbar.includes("Consultar clima"));
  assert.ok(home.includes("Consultar clima"));
  for (const text of ["Ubicación de referencia", "Coordenadas fijas", "Hora de la observación", "Hora de la estimación", "Última consulta", "no es una observación confirmada", "no solicita ni transmite la ubicación GPS"]) assert.ok(detail.includes(text), text);
  assert.ok(home.includes("data-weather={sceneWeather}"));
  assert.ok(home.includes('data-daylight={isDay ? "day" : "night"}'));
  assert.ok(home.includes("weather.location.name"));
  assert.ok(home.includes("formatWeatherTime(weather.observedAt)"));
});

test("los paisajes cubren las cinco condiciones requeridas en día y noche", () => {
  const css = read("../app/docentetuc.css");
  for (const scene of ["clear", "cloudy", "drizzle", "rain", "storm"]) {
    assert.match(css, new RegExp(`data-weather="${scene}"`, "u"), scene);
    assert.match(css, new RegExp(`data-daylight="night"\\]\\[data-weather="${scene}"`, "u"), `night ${scene}`);
  }
  assert.match(css, /data-daylight="day"/u);
  assert.match(css, /home-hero:has\(\.home-hero-scene\[data-daylight="night"\]\)/u);
});
