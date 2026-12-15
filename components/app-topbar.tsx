"use client";

import { useState } from "react";
import Image from "next/image";
import { HorizontalBrandLogo } from "@/components/docentetuc-logo";
import { BookOpen, CalendarDays, CloudSun, Compass, Home, MessagesSquare, Newspaper, Search } from "lucide-react";
import { refreshHomeWeather, useHomeWeather, useWeatherClock } from "@/components/home-weather-store";
import { WeatherDetailContent, WeatherDetailsModal } from "@/components/weather-detail";
import { isDaylightTucuman, weatherIcon } from "@/lib/weather";
import type { AppView } from "@/lib/app-navigation";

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
  const nowMs = useWeatherClock();
  const now = nowMs ? new Date(nowMs) : null;
  const { weather, fetchedAt, loading, error } = useHomeWeather();
  const [open, setOpen] = useState(false);
  const isDay = nowMs ? isDaylightTucuman(nowMs) : Boolean(weather?.isDay);
  const model = weather?.source.kind === "model";

  const summary = weather
    ? `${weather.temperature} °C, ${weather.condition}, ${weather.location.name}, ${model ? "estimación del modelo" : "observación meteorológica"}`
    : "Clima no disponible";

  return <div className="topbar-context" role="group" aria-label="Contexto de Tucumán">
    <div className="topbar-weather-wrap">
      <button type="button" className="topbar-weather" onClick={() => setOpen(true)}
        aria-label={`Consultar clima: ${summary}`}>
        <span className="topbar-weather-icon" aria-hidden="true">{weather ? weatherIcon(weather, isDay) : <CloudSun className="size-5" />}</span>
        <span className="topbar-weather-copy">
          <strong>{weather ? `${weather.temperature} °C` : "-- °C"}</strong>
          <small>{weather ? `${weather.condition}${model ? " · estimado" : " · observado"}` : loading ? "Consultando clima…" : "Clima no disponible"}</small>
        </span>
        <span className="topbar-location">Tucumán</span>
      </button>
      <WeatherDetailsModal open={open} onClose={() => setOpen(false)}>
        <WeatherDetailContent weather={weather} fetchedAt={fetchedAt} now={nowMs}
          onRefresh={() => refreshHomeWeather(true)} refreshing={loading} />
        {error && !weather && <p className="weather-detail-note">Podés reintentar cuando recuperes conexión.</p>}
      </WeatherDetailsModal>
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
