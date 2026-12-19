import { DAY_START_HOUR, NIGHT_START_HOUR } from "./theme.ts";

export const TUCUMAN_TIME_ZONE = "America/Argentina/Tucuman";

/** Fresh browser cache window; after this the app keeps showing the last datum with its age while refreshing. */
export const WEATHER_CACHE_MS = 10 * 60 * 1000;
/** Maximum time a cached snapshot can be displayed (clearly marked as stale if offline). */
export const WEATHER_STALE_MS = 12 * 60 * 60 * 1000;
/** Short server-side memo to avoid hammering public weather sources. */
export const WEATHER_SERVER_CACHE_MS = 5 * 60 * 1000;
export const WEATHER_MAX_OBSERVATION_AGE_MS = 2 * 60 * 60 * 1000;
export const WEATHER_MAX_MODEL_AGE_MS = 3 * 60 * 60 * 1000;
export const WEATHER_CACHE_VERSION = 2;
export const WEATHER_CACHE_KEY = "docentetuc-weather-tucuman-v1";

/**
 * Fixed reference point: San Miguel de Tucumán city centre (approx. -26.8241, -65.2226).
 * DocenteTuc never requests the device GPS location.
 */
export const WEATHER_REFERENCE = Object.freeze({
  name: "San Miguel de Tucumán",
  province: "Tucumán",
  country: "Argentina",
  latitude: -26.8241,
  longitude: -65.2226,
});

export type WeatherLocation = typeof WEATHER_REFERENCE;
export type WeatherScene = "clear" | "cloudy" | "drizzle" | "rain" | "storm" | "fog" | "snow";
export type WeatherKind = "observation" | "model";
export type WeatherIcons = { day: string; night: string };

export type WeatherSource = {
  id: "awc-metar" | "open-meteo";
  name: string;
  kind: WeatherKind;
  station?: string;
  stationName?: string;
  distanceKm?: number;
  url?: string;
  grid?: { latitude: number; longitude: number; elevation?: number };
  note?: string;
};

export type HomeWeather = {
  temperature: number;
  condition: string;
  icon: string;
  icons: WeatherIcons;
  scene: WeatherScene;
  observedAt: string;
  isDay: boolean;
  source: WeatherSource;
  location: WeatherLocation;
};

export type WeatherApiResponse = { weather: HomeWeather; fetchedAt: number };

type WeatherConditionKey =
  | "clear"
  | "mostly-clear"
  | "partly-cloudy"
  | "cloudy"
  | "fog"
  | "mist"
  | "drizzle"
  | "freezing-drizzle"
  | "rain"
  | "freezing-rain"
  | "showers"
  | "snow"
  | "snow-showers"
  | "hail"
  | "thunderstorm"
  | "thunderstorm-hail";

type ConditionDefinition = { condition: string; scene: WeatherScene; icons: WeatherIcons };

const CONDITION_DEFINITIONS: Record<WeatherConditionKey, ConditionDefinition> = {
  clear: { condition: "Despejado", scene: "clear", icons: { day: "☀️", night: "🌙" } },
  "mostly-clear": { condition: "Mayormente despejado", scene: "clear", icons: { day: "🌤️", night: "🌙" } },
  "partly-cloudy": { condition: "Parcialmente nublado", scene: "cloudy", icons: { day: "⛅", night: "☁️" } },
  cloudy: { condition: "Nublado", scene: "cloudy", icons: { day: "☁️", night: "☁️" } },
  fog: { condition: "Niebla", scene: "fog", icons: { day: "🌫️", night: "🌫️" } },
  mist: { condition: "Neblina", scene: "fog", icons: { day: "🌫️", night: "🌫️" } },
  drizzle: { condition: "Llovizna", scene: "drizzle", icons: { day: "🌦️", night: "🌧️" } },
  "freezing-drizzle": { condition: "Llovizna helada", scene: "drizzle", icons: { day: "🌦️", night: "🌧️" } },
  rain: { condition: "Lluvia", scene: "rain", icons: { day: "🌧️", night: "🌧️" } },
  "freezing-rain": { condition: "Lluvia helada", scene: "rain", icons: { day: "🌧️", night: "🌧️" } },
  showers: { condition: "Chaparrones", scene: "rain", icons: { day: "🌦️", night: "🌧️" } },
  snow: { condition: "Nieve", scene: "snow", icons: { day: "🌨️", night: "🌨️" } },
  "snow-showers": { condition: "Chubascos de nieve", scene: "snow", icons: { day: "🌨️", night: "🌨️" } },
  hail: { condition: "Granizo", scene: "storm", icons: { day: "⛈️", night: "⛈️" } },
  thunderstorm: { condition: "Tormenta", scene: "storm", icons: { day: "⛈️", night: "⛈️" } },
  "thunderstorm-hail": { condition: "Tormenta con granizo", scene: "storm", icons: { day: "⛈️", night: "⛈️" } },
};

/** Official WMO weather interpretation codes used by Open-Meteo. Unknown codes are rejected. */
const WMO_CODE_KEYS: Record<number, WeatherConditionKey> = {
  0: "clear",
  1: "mostly-clear",
  2: "partly-cloudy",
  3: "cloudy",
  45: "fog",
  48: "fog",
  51: "drizzle",
  53: "drizzle",
  55: "drizzle",
  56: "freezing-drizzle",
  57: "freezing-drizzle",
  61: "rain",
  63: "rain",
  65: "rain",
  66: "freezing-rain",
  67: "freezing-rain",
  71: "snow",
  73: "snow",
  75: "snow",
  77: "snow",
  80: "showers",
  81: "showers",
  82: "showers",
  85: "snow-showers",
  86: "snow-showers",
  95: "thunderstorm",
  96: "thunderstorm-hail",
  99: "thunderstorm-hail",
};

export const AWC_METAR_URL = "https://aviationweather.gov/api/data/metar?ids=SANT&format=json";
export const OPEN_METEO_URL = `https://api.open-meteo.com/v1/forecast?latitude=${WEATHER_REFERENCE.latitude}&longitude=${WEATHER_REFERENCE.longitude}&current=temperature_2m,weather_code,is_day,precipitation,rain,showers,cloud_cover&temperature_unit=celsius&timezone=America%2FArgentina%2FTucuman&forecast_days=1`;

export function weatherConditionDetails(code: number, isDay: boolean): {
  condition: string;
  icon: string;
  icons: WeatherIcons;
  scene: WeatherScene;
} | null {
  const key = WMO_CODE_KEYS[code];
  if (!key) return null;
  const definition = CONDITION_DEFINITIONS[key];
  return {
    condition: definition.condition,
    icon: definition.icons[isDay ? "day" : "night"],
    icons: { ...definition.icons },
    scene: definition.scene,
  };
}

export function weatherCondition(code: number, isDay: boolean): { condition: string; icon: string } | null {
  const details = weatherConditionDetails(code, isDay);
  return details ? { condition: details.condition, icon: details.icon } : null;
}

export function weatherIcon(weather: Pick<HomeWeather, "icons" | "icon">, isDay: boolean): string {
  return weather.icons ? weather.icons[isDay ? "day" : "night"] : weather.icon;
}

export function tucumanHour(date: Date | number = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TUCUMAN_TIME_ZONE,
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(date));
  const value = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  return Number.isFinite(value) ? value % 24 : 0;
}

/** Day/night follows the same automatic 7–19 local schedule used by the app theme. */
export function isDaylightTucuman(date: Date | number = new Date()): boolean {
  const hour = tucumanHour(date);
  return hour >= DAY_START_HOUR && hour < NIGHT_START_HOUR;
}

export function parseTucumanLocalIso(value: string): string | null {
  const trimmed = value.trim();
  const local = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (local) {
    const iso = `${local[1]}-${local[2]}-${local[3]}T${local[4]}:${local[5]}:${local[6] || "00"}-03:00`;
    const date = new Date(iso);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  const parsed = new Date(trimmed);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
}

function parseObservedTime(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value * 1000);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (typeof value === "string" && value.trim()) return parseTucumanLocalIso(value);
  return null;
}

function parseAwcObservationTime(raw: Record<string, unknown>): string | null {
  return parseObservedTime(raw.reportTime) || parseObservedTime(raw.obsTime);
}

function modelGrid(value: Record<string, unknown>): WeatherSource["grid"] | undefined {
  const latitude = value.latitude;
  const longitude = value.longitude;
  const elevation = value.elevation;
  if (typeof latitude !== "number" || !Number.isFinite(latitude) || typeof longitude !== "number" || !Number.isFinite(longitude)) return undefined;
  return {
    latitude,
    longitude,
    ...(typeof elevation === "number" && Number.isFinite(elevation) ? { elevation } : {}),
  };
}

/**
 * Parses only the `current` block from Open-Meteo as a model estimate.
 * It never uses hourly/daily forecast values as if they were current observations.
 */
export function parseCurrentWeather(value: unknown, now = Date.now()): HomeWeather | null {
  if (!value || typeof value !== "object" || !("current" in value)) return null;
  const current = (value as Record<string, unknown>).current;
  if (!current || typeof current !== "object") return null;
  const data = current as Record<string, unknown>;
  if (!("temperature_2m" in data) || !("weather_code" in data) || !("is_day" in data) || !("time" in data)) return null;
  const temperature = data.temperature_2m;
  const code = data.weather_code;
  const isDay = data.is_day;
  if (
    typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < -100 || temperature > 70
    || typeof code !== "number" || !Number.isInteger(code)
    || (isDay !== 0 && isDay !== 1)
    || typeof data.time !== "string"
  ) return null;
  const observedAt = parseTucumanLocalIso(data.time);
  if (!observedAt) return null;
  const observedMs = Date.parse(observedAt);
  if (!Number.isFinite(observedMs) || observedMs - now > 2 * 60 * 60 * 1000 || now - observedMs > WEATHER_MAX_MODEL_AGE_MS) return null;
  const details = weatherConditionDetails(code, isDay === 1);
  if (!details) return null;
  const root = value as Record<string, unknown>;
  return {
    temperature: Math.round(temperature),
    condition: details.condition,
    icon: details.icon,
    icons: details.icons,
    scene: details.scene,
    observedAt,
    isDay: isDay === 1,
    source: {
      id: "open-meteo",
      name: "Open-Meteo",
      kind: "model",
      url: "https://open-meteo.com/",
      ...(modelGrid(root) ? { grid: modelGrid(root) } : {}),
      note: "Estimación del modelo meteorológico; no es una observación de estación.",
    },
    location: WEATHER_REFERENCE,
  };
}

function isMetarWeatherToken(token: string): boolean {
  if (!token || /[0-9/]/.test(token)) return false;
  const upper = token.toUpperCase();
  if (upper === "NSW") return false;
  const body = upper.replace(/^(\+|-|VC)/, "");
  if (!body) return false;
  if (body === "TS") return true;
  const rest = body.replace(/^(MI|PR|BC|DR|BL|SH|TS|FZ)+/, "");
  if (!rest) return false;
  return /^(?:(?:DZ|RA|SN|SG|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS))+$/.test(rest);
}

function describeMetarPhenomena(tokens: string[]): WeatherConditionKey | null {
  if (!tokens.length) return null;
  const joined = tokens.join(" ");
  const has = (pattern: RegExp) => pattern.test(joined);
  if (has(/TS/u)) return has(/GR/u) ? "thunderstorm-hail" : "thunderstorm";
  if (has(/DZ/u)) return has(/FZ/u) ? "freezing-drizzle" : "drizzle";
  if (has(/RA/u)) return has(/SH/u) ? "showers" : has(/FZ/u) ? "freezing-rain" : "rain";
  if (has(/SN/u)) return has(/SH/u) ? "snow-showers" : "snow";
  if (has(/SG|PL/u)) return "snow";
  if (has(/GR|GS/u)) return "hail";
  if (has(/FG/u)) return "fog";
  if (has(/BR|HZ|FU|VA/u)) return "mist";
  return null;
}

function metarCloudKey(rawOb: string, clouds?: unknown, cover?: unknown): WeatherConditionKey | null {
  const covers = new Set<string>();
  const upperRaw = rawOb.toUpperCase();
  if (/\b(CAVOK|NSC|NCD|SKC|CLR)\b/.test(upperRaw)) covers.add("CLEAR");
  for (const match of upperRaw.matchAll(/\b(FEW|SCT|BKN|OVC|VV)\d{3}/g)) covers.add(match[1]);
  if (Array.isArray(clouds)) {
    for (const layer of clouds) {
      if (!layer || typeof layer !== "object") continue;
      const value = (layer as Record<string, unknown>).cover;
      if (typeof value === "string" && value.trim()) covers.add(value.trim().toUpperCase());
    }
  }
  if (typeof cover === "string" && cover.trim()) covers.add(cover.trim().toUpperCase());
  if (covers.has("OVC") || covers.has("BKN") || covers.has("VV")) return "cloudy";
  if (covers.has("SCT")) return "partly-cloudy";
  if (covers.has("FEW")) return "mostly-clear";
  if (covers.has("CLEAR") || covers.has("CLR") || covers.has("SKC") || covers.has("NSC") || covers.has("NCD") || covers.has("CAVOK")) return "clear";
  return null;
}

export function classifyMetar(rawOb: string, clouds?: unknown, cover?: unknown): WeatherConditionKey | null {
  const main = rawOb.toUpperCase().split(/\bRMK\b/)[0] || "";
  const tokens = main.split(/\s+/).filter(isMetarWeatherToken);
  const phenomena = describeMetarPhenomena(tokens);
  if (phenomena) return phenomena;
  return metarCloudKey(rawOb, clouds, cover);
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = (value: number) => value * Math.PI / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Parses the nearest official METAR observation (SANT, Tucumán/Matienzo Intl airport).
 * This is the primary source because it is an actual station observation, not a model forecast.
 */
export function parseAwcMetar(value: unknown, now = Date.now()): HomeWeather | null {
  const items = Array.isArray(value) ? value : value && typeof value === "object" ? [value] : [];
  const records = items.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"));
  const raw = records.find((item) => String(item.icaoId || "").toUpperCase() === "SANT") || records[0];
  if (!raw) return null;
  const temperature = raw.temp;
  if (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < -100 || temperature > 70) return null;
  const observedAt = parseAwcObservationTime(raw);
  if (!observedAt) return null;
  const observedMs = Date.parse(observedAt);
  if (!Number.isFinite(observedMs) || observedMs - now > 5 * 60 * 1000 || now - observedMs > WEATHER_MAX_OBSERVATION_AGE_MS) return null;
  const rawOb = typeof raw.rawOb === "string" ? raw.rawOb : "";
  const key = classifyMetar(rawOb, raw.clouds, raw.cover);
  if (!key) return null;
  const isDay = isDaylightTucuman(observedMs);
  const definition = CONDITION_DEFINITIONS[key];
  const details = {
    condition: definition.condition,
    icon: definition.icons[isDay ? "day" : "night"],
    icons: { ...definition.icons },
    scene: definition.scene,
  };
  const lat = typeof raw.lat === "number" && Number.isFinite(raw.lat) ? raw.lat : -26.841;
  const lon = typeof raw.lon === "number" && Number.isFinite(raw.lon) ? raw.lon : -65.105;
  const stationCode = typeof raw.icaoId === "string" && raw.icaoId.trim() ? raw.icaoId.trim().toUpperCase() : "SANT";
  const stationName = stationCode === "SANT"
    ? "Aeropuerto Internacional de Tucumán (Matienzo)"
    : typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "Estación SANT";
  return {
    temperature: Math.round(temperature),
    ...details,
    observedAt,
    isDay,
    source: {
      id: "awc-metar",
      name: "METAR SANT · NOAA AWC",
      kind: "observation",
      station: stationCode,
      stationName,
      distanceKm: Number(haversineKm(WEATHER_REFERENCE.latitude, WEATHER_REFERENCE.longitude, lat, lon).toFixed(1)),
      url: "https://aviationweather.gov/",
      note: "Observación meteorológica horaria de estación; puede diferir de otros puntos de la ciudad.",
    },
    location: WEATHER_REFERENCE,
  };
}

export function isValidWeatherSnapshot(value: unknown): value is HomeWeather {
  if (!value || typeof value !== "object") return false;
  const weather = value as Record<string, unknown>;
  if (typeof weather.temperature !== "number" || !Number.isFinite(weather.temperature) || weather.temperature < -100 || weather.temperature > 70) return false;
  if (typeof weather.condition !== "string" || !weather.condition.trim()) return false;
  if (typeof weather.icon !== "string" || !weather.icon) return false;
  if (!weather.icons || typeof weather.icons !== "object") return false;
  const icons = weather.icons as Record<string, unknown>;
  if (typeof icons.day !== "string" || !icons.day || typeof icons.night !== "string" || !icons.night) return false;
  if (!["clear", "cloudy", "drizzle", "rain", "storm", "fog", "snow"].includes(String(weather.scene))) return false;
  if (typeof weather.observedAt !== "string" || !Number.isFinite(Date.parse(weather.observedAt))) return false;
  if (typeof weather.isDay !== "boolean") return false;
  if (!weather.source || typeof weather.source !== "object") return false;
  const source = weather.source as Record<string, unknown>;
  if (source.id !== "awc-metar" && source.id !== "open-meteo") return false;
  if (typeof source.name !== "string" || !source.name) return false;
  if (source.kind !== "observation" && source.kind !== "model") return false;
  if (!weather.location || typeof weather.location !== "object") return false;
  const location = weather.location as Record<string, unknown>;
  if (typeof location.name !== "string" || typeof location.province !== "string" || typeof location.country !== "string") return false;
  if (typeof location.latitude !== "number" || !Number.isFinite(location.latitude) || typeof location.longitude !== "number" || !Number.isFinite(location.longitude)) return false;
  return true;
}

export function parseWeatherApiResponse(value: unknown): WeatherApiResponse | null {
  if (!value || typeof value !== "object" || !("weather" in value)) return null;
  const root = value as Record<string, unknown>;
  if (!isValidWeatherSnapshot(root.weather)) return null;
  if (typeof root.fetchedAt !== "number" || !Number.isFinite(root.fetchedAt)) return null;
  return { weather: root.weather, fetchedAt: root.fetchedAt };
}

export type CachedWeatherResult = { weather: HomeWeather; fetchedAt: number; fresh: boolean; stale: boolean };

export function cachedWeatherRecord(value: unknown, now: number): CachedWeatherResult | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  if (entry.version !== WEATHER_CACHE_VERSION) return null;
  if (typeof entry.fetchedAt !== "number" || !Number.isFinite(entry.fetchedAt) || now < entry.fetchedAt) return null;
  const age = now - entry.fetchedAt;
  if (age >= WEATHER_STALE_MS) return null;
  if (!isValidWeatherSnapshot(entry.weather)) return null;
  return { weather: entry.weather, fetchedAt: entry.fetchedAt, fresh: age < WEATHER_CACHE_MS, stale: age >= WEATHER_CACHE_MS };
}

export function cachedWeather(value: unknown, now: number): HomeWeather | null {
  const record = cachedWeatherRecord(value, now);
  return record?.fresh ? record.weather : null;
}

export function formatWeatherTime(value: string | number | Date, timeZone = TUCUMAN_TIME_ZONE): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "--:--";
  return new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(date);
}

export function formatWeatherDateTime(value: string | number | Date, timeZone = TUCUMAN_TIME_ZONE): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "sin fecha";
  return new Intl.DateTimeFormat("es-AR", {
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone,
  }).format(date);
}

export function weatherAgeLabel(observedAt: string, now = Date.now()): string {
  const observed = Date.parse(observedAt);
  if (!Number.isFinite(observed)) return "";
  const minutes = Math.max(0, Math.floor((now - observed) / 60_000));
  if (minutes < 1) return "recién";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return `hace ${Math.floor(hours / 24)} d`;
}

export const WEATHER_AWC_TIMEOUT_MS = 2500;
export const WEATHER_MODEL_TIMEOUT_MS = 4500;
export type WeatherFetchOptions = { fetchImpl?: typeof fetch; now?: number; bypassCache?: boolean;
  awcTimeoutMs?: number; modelTimeoutMs?: number };

let memoryCache: { payload: WeatherApiResponse; expiresAt: number } | null = null;

export function resetWeatherMemoryCache() {
  memoryCache = null;
}

const positiveTimeout = (value: number | undefined, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;

async function fetchJsonWithTimeout(fetchImpl: typeof fetch, url: string, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json", "User-Agent": "DocenteTuc/1.3 (+https://docentetuc.com.ar)" },
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Weather source ${url} returned ${response.status}`);
  return response.json();
}

/**
 * Server-side weather loader:
 * 1. Official SANT METAR observation (NOAA AWC), if recent and valid.
 * 2. Open-Meteo current model estimate, explicitly labelled as a model estimate.
 * 3. Short-lived stale memo only if both public sources fail after a previous success.
 * Both public sources are requested concurrently; a valid METAR still wins even
 * if the model estimate arrives first, while a stalled METAR no longer adds its
 * timeout before the fallback can be returned.
 */
export async function loadWeatherSnapshot(options: WeatherFetchOptions = {}): Promise<WeatherApiResponse> {
  const now = options.now ?? Date.now();
  if (!options.bypassCache && memoryCache && now < memoryCache.expiresAt) return memoryCache.payload;
  const fetchImpl = options.fetchImpl ?? fetch;
  const remember = (weather: HomeWeather): WeatherApiResponse => {
    const payload = { weather, fetchedAt: now };
    memoryCache = { payload, expiresAt: now + WEATHER_SERVER_CACHE_MS };
    return payload;
  };
  const awcController = new AbortController();
  const modelController = new AbortController();
  const observedPromise = fetchJsonWithTimeout(fetchImpl, AWC_METAR_URL,
    positiveTimeout(options.awcTimeoutMs, WEATHER_AWC_TIMEOUT_MS), awcController.signal)
    .then((raw) => parseAwcMetar(raw, now)).catch(() => null);
  const modelPromise = fetchJsonWithTimeout(fetchImpl, OPEN_METEO_URL,
    positiveTimeout(options.modelTimeoutMs, WEATHER_MODEL_TIMEOUT_MS), modelController.signal)
    .then((raw) => parseCurrentWeather(raw, now)).catch(() => null);
  const observed = await observedPromise;
  if (observed) {
    modelController.abort();
    return remember(observed);
  }
  const model = await modelPromise;
  if (model) {
    awcController.abort();
    return remember(model);
  }
  if (memoryCache) return memoryCache.payload;
  throw new Error("No weather source available");
}
