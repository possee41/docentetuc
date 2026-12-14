"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { HorizontalBrandLogo } from "@/components/docentetuc-logo";
import { BookOpen, CalendarDays, CloudSun, Compass, Home, MessagesSquare, Newspaper, Search } from "lucide-react";
import { cachedWeather, parseCurrentWeather, WEATHER_CACHE_MS, type HomeWeather } from "@/lib/home-context";
import type { AppView } from "@/lib/app-navigation";

const WEATHER_CACHE_KEY = "docentetuc-weather-tucuman-v1";
const WEATHER_URL = "https://api.open-meteo.com/v1/forecast?latitude=-26.8241&longitude=-65.2225&current=temperature_2m,weather_code,is_day&temperature_unit=celsius&timezone=America%2FArgentina%2FTucuman&forecast_days=1";
const TZ = "America/Argentina/Tucuman";

const topNavigation: [AppView, string, typeof Home][] = [
  ["inicio", "Inicio", Home],
  ["cargo", "Conseguir cargo", Compass],
  ["noticias", "Noticias", Newspaper],
  ["agenda", "Agenda", CalendarDays],
  ["padrones", "Padrones", BookOpen],
  ["comunidad", "Comunidad", MessagesSquare],
];

function tucumanDate(now: Date) {
  const raw = new Intl.DateTimeFormat("es-AR", { weekday: "short", day: "numeric", month: "short", timeZone: TZ }).format(now);
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}
function tucumanTime(now: Date) {
  return new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ }).format(now);
}

export function TopbarBrand({ onHome }: { onHome: () => void }) {
  return <button type="button" className="topbar-brand" onClick={onHome} aria-label="Ir a Inicio">
    <HorizontalBrandLogo className="topbar-brand-logo" alt="" />
    <Image src="/brand/docentetuc-icono.webp" alt="" width={512} height={512} unoptimized className="topbar-brand-icon" />
  </button>;
}

export function TopbarContext() {
  const [now, setNow] = useState<Date | null>(null);
  const [weather, setWeather] = useState<HomeWeather | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(new Date());
      timer = setTimeout(tick, 60_000 - Date.now() % 60_000 + 50);
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    const publish = (value: HomeWeather) => {
      if (!active) return;
      setWeather(value);
      window.dispatchEvent(new CustomEvent("docentetuc:weather", { detail: { condition: value.condition } }));
    };
    const refresh = async () => {
      let cached: HomeWeather | null = null;
      try {
        const stored = localStorage.getItem(WEATHER_CACHE_KEY);
        cached = stored ? cachedWeather(JSON.parse(stored), Date.now()) : null;
      } catch { /* Storage may be unavailable; the fallback is honest. */ }
      if (cached) publish(cached);
      if (cached || !navigator.onLine || inFlight) return;
      inFlight = true;
      try {
        const response = await fetch(WEATHER_URL, { signal: AbortSignal.timeout(7000) });
        if (!response.ok) return;
        const current = parseCurrentWeather(await response.json());
        if (!current || !active) return;
        publish(current);
        try { localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), weather: current })); } catch { /* Weather remains visible for this visit. */ }
      } catch { /* A failed request leaves the fallback visible. */ }
      finally { inFlight = false; }
    };
    const onVisibility = () => { if (document.visibilityState === "visible") void refresh(); };
    void refresh();
    const interval = setInterval(() => void refresh(), WEATHER_CACHE_MS);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      clearInterval(interval);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return <div className="topbar-context" role="group" aria-label="Contexto de Tucumán">
    <div className="topbar-weather">
      <span className="topbar-weather-icon" aria-hidden="true">{weather?.icon || <CloudSun className="size-5" />}</span>
      <span className="topbar-weather-copy"><strong>{weather ? `${weather.temperature} °C` : "-- °C"}</strong><small>{weather?.condition || "Clima no disponible"}</small></span>
      <span className="topbar-location">Tucumán</span>
    </div>
    <div className="topbar-clock">
      <span className="topbar-clock-date">{now ? tucumanDate(now) : "Tucumán"}</span>
      <strong>{now ? `${tucumanTime(now)} h` : "--:-- h"}</strong>
    </div>
  </div>;
}

export function PrimaryNavigation({ active, onNavigate }: { active: AppView; onNavigate: (view: AppView) => void }) {
  return <nav className="topbar-nav" aria-label="Navegación principal">
    {topNavigation.map(([id, label, Icon]) => <button key={id} type="button" onClick={() => onNavigate(id)} aria-current={active === id ? "page" : undefined} className={`topbar-nav-item ${active === id ? "is-active" : ""}`}>
      <Icon className="size-4" aria-hidden="true" /><span>{label}</span>
    </button>)}
  </nav>;
}

export function TopbarSearch({ onOpen }: { onOpen: () => void }) {
  return <button type="button" className="topbar-search" onClick={onOpen} aria-label="Buscar en DocenteTuc">
    <Search className="size-4" aria-hidden="true" /><span>Buscar en DocenteTuc…</span>
  </button>;
}
