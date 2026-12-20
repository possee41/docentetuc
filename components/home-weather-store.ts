"use client";

import { useSyncExternalStore } from "react";
import {
  cachedWeatherRecord,
  parseWeatherApiResponse,
  WEATHER_CACHE_KEY,
  WEATHER_CACHE_VERSION,
  type HomeWeather,
} from "@/lib/weather";
import { msUntilNextClockTick } from "@/lib/tucuman-clock";

export type HomeWeatherState = {
  weather: HomeWeather | null;
  fetchedAt: number | null;
  loading: boolean;
  error: boolean;
};

const INITIAL_STATE: HomeWeatherState = { weather: null, fetchedAt: null, loading: true, error: false };
const SERVER_STATE: HomeWeatherState = { weather: null, fetchedAt: null, loading: true, error: false };

let state: HomeWeatherState = INITIAL_STATE;
let initialized = false;
let inFlight: Promise<void> | null = null;
let refreshTimer: number | null = null;
const listeners = new Set<() => void>();

function publish(next: Partial<HomeWeatherState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function readCache() {
  try {
    const stored = localStorage.getItem(WEATHER_CACHE_KEY);
    if (!stored) return null;
    const record = cachedWeatherRecord(JSON.parse(stored), Date.now());
    if (!record) {
      localStorage.removeItem(WEATHER_CACHE_KEY);
      return null;
    }
    return record;
  } catch {
    return null;
  }
}

function hydrateFromCache() {
  const cached = readCache();
  if (cached && (state.weather === null || cached.fetchedAt >= (state.fetchedAt ?? 0))) {
    publish({ weather: cached.weather, fetchedAt: cached.fetchedAt });
  }
  return cached;
}

export function refreshHomeWeather(force = true): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  const cached = hydrateFromCache();
  if (!force && cached?.fresh) {
    if (state.loading) publish({ loading: false });
    return Promise.resolve();
  }
  if (inFlight) return inFlight;
  if (navigator.onLine === false) {
    if (state.loading) publish({ loading: false });
    return Promise.resolve();
  }
  inFlight = (async () => {
    publish({ loading: true, error: false });
    try {
      const response = await fetch("/api/weather", { cache: "no-store", signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error(`Weather API returned ${response.status}`);
      const payload = parseWeatherApiResponse(await response.json());
      if (!payload) throw new Error("Invalid weather response");
      const fetchedAt = Date.now();
      publish({ weather: payload.weather, fetchedAt, loading: false, error: false });
      try {
        localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify({
          version: WEATHER_CACHE_VERSION,
          fetchedAt,
          weather: payload.weather,
        }));
      } catch { /* The current visit still shows the fresh snapshot. */ }
    } catch {
      publish({ loading: false, error: true });
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

function start() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  hydrateFromCache();
  void refreshHomeWeather(false);
  refreshTimer = window.setInterval(() => { void refreshHomeWeather(false); }, 60_000);
  window.addEventListener("online", () => { void refreshHomeWeather(true); });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshHomeWeather(false);
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
    if (!listeners.size && refreshTimer) {
      window.clearInterval(refreshTimer);
      refreshTimer = null;
      initialized = false;
    }
  };
}

function getSnapshot() {
  return state;
}

export function useHomeWeather(): HomeWeatherState {
  return useSyncExternalStore(subscribe, getSnapshot, () => SERVER_STATE);
}

let clockNow = 0;
let clockTimer: number | null = null;
let clockEventsBound = false;
const clockListeners = new Set<() => void>();

function notifyClock() {
  for (const current of clockListeners) current();
}

function refreshClock() {
  const next = Date.now();
  if (next !== clockNow) {
    clockNow = next;
    notifyClock();
  }
}

function scheduleClock() {
  if (typeof window === "undefined" || !clockListeners.size) return;
  if (clockTimer !== null) window.clearTimeout(clockTimer);
  clockTimer = window.setTimeout(() => {
    clockTimer = null;
    refreshClock();
    scheduleClock();
  }, msUntilNextClockTick(Date.now()));
}

function resyncClock() {
  refreshClock();
  scheduleClock();
}

function onClockVisibilityChange() {
  if (document.visibilityState === "visible") resyncClock();
}
function onClockPageShow() { resyncClock(); }
function onClockFocus() { resyncClock(); }

function bindClockEvents() {
  if (clockEventsBound || typeof window === "undefined") return;
  clockEventsBound = true;
  document.addEventListener("visibilitychange", onClockVisibilityChange);
  window.addEventListener("pageshow", onClockPageShow);
  window.addEventListener("focus", onClockFocus);
}

function unbindClockEvents() {
  if (!clockEventsBound || typeof window === "undefined") return;
  clockEventsBound = false;
  document.removeEventListener("visibilitychange", onClockVisibilityChange);
  window.removeEventListener("pageshow", onClockPageShow);
  window.removeEventListener("focus", onClockFocus);
}

function subscribeClock(listener: () => void) {
  clockListeners.add(listener);
  if (clockListeners.size === 1) {
    clockNow = Date.now();
    bindClockEvents();
    queueMicrotask(() => { for (const current of clockListeners) current(); });
    scheduleClock();
  } else {
    refreshClock();
  }
  return () => {
    clockListeners.delete(listener);
    if (!clockListeners.size) {
      if (clockTimer !== null) {
        window.clearTimeout(clockTimer);
        clockTimer = null;
      }
      unbindClockEvents();
      clockNow = 0;
    }
  };
}

function clockSnapshot() {
  return clockNow;
}

/** Shared clock for weather age/day-night labels without re-rendering every second. */
export function useWeatherClock(): number {
  return useSyncExternalStore(subscribeClock, clockSnapshot, () => 0);
}
