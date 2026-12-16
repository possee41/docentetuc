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
  for (const text of ["Ubicación de referencia", "Coordenadas fijas", "Fuente", "Estado del dato", "no es una observación confirmada", "no solicita ni transmite la ubicación GPS"]) assert.ok(detail.includes(text), text);
  assert.ok(home.includes("data-weather={sceneWeather}"));
  assert.ok(home.includes('data-daylight={isDay ? "day" : "night"}'));
  assert.ok(home.includes("weather.location.name"));
  assert.ok(home.includes("weather.condition"));
});

test("la hora de observación meteorológica no se muestra en encabezado, Inicio ni detalle", () => {
  const topbar = read("../components/app-topbar.tsx");
  const home = read("../components/home-banner-context.tsx");
  const detail = read("../components/weather-detail.tsx");
  for (const source of [topbar, home, detail]) {
    assert.doesNotMatch(source, /formatWeatherTime|weatherAgeLabel/u);
    assert.doesNotMatch(source, /weather\.observedAt/u);
  }
  assert.doesNotMatch(detail, /Hora de la observación|Hora de la estimación|Última consulta/u);
  assert.ok(home.includes("Observación"));
  assert.ok(home.includes("Estimación · no confirmada"));
  assert.ok(home.includes("weather.location.name"));
  assert.ok(home.includes("weather.temperature"));
});

test("el reloj actual de Tucumán permanece visible en móvil y PWA", () => {
  const css = read("../app/docentetuc.css");
  const topbar = read("../components/app-topbar.tsx");
  const store = read("../components/home-weather-store.ts");
  const responsive = /@media \(max-width: 1180px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.ok(responsive.includes(".topbar-context { display: flex; }"));
  assert.ok(responsive.includes(".topbar-weather-wrap { display: none; }"));
  assert.match(css, /\.topbar-clock-date\s*\{[^}]*white-space:\s*nowrap;/);
  assert.match(css, /\.topbar-clock strong\s*\{[^}]*white-space:\s*nowrap;/);
  assert.ok(topbar.includes("formatTucumanTime"));
  assert.ok(topbar.includes("formatTucumanDate"));
  assert.ok(topbar.includes('role="timer"'));
  assert.ok(store.includes("visibilitychange"));
  assert.ok(store.includes("pageshow"));
  assert.ok(store.includes("focus"));
  assert.ok(store.includes("msUntilNextClockTick"));
  assert.doesNotMatch(store, /\/api\/weather.*clock|clock.*\/api\/weather/u);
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
