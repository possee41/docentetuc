"use client";

import { useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { Clock3, MapPin, RefreshCw, X } from "lucide-react";
import {
  formatWeatherTime,
  isDaylightTucuman,
  WEATHER_CACHE_MS,
  weatherAgeLabel,
  weatherIcon,
  type HomeWeather,
} from "@/lib/weather";

type WeatherDetailContentProps = {
  weather: HomeWeather | null;
  fetchedAt: number | null;
  now: number;
  onRefresh?: () => void | Promise<void>;
  refreshing?: boolean;
};

export function WeatherDetailContent({ weather, fetchedAt, now, onRefresh, refreshing = false }: WeatherDetailContentProps) {
  const referenceName = weather?.location.name || "San Miguel de Tucumán";
  const referenceProvince = weather?.location.province || "Tucumán";
  const referenceLat = weather?.location.latitude ?? -26.8241;
  const referenceLon = weather?.location.longitude ?? -65.2226;
  const refreshButton = onRefresh
    ? <button type="button" className="weather-detail-refresh" onClick={() => void onRefresh()} disabled={refreshing}>
        <RefreshCw className={refreshing ? "size-3.5 animate-spin motion-reduce:animate-none" : "size-3.5"} aria-hidden="true" />
        {refreshing ? "Actualizando…" : "Actualizar clima"}
      </button>
    : null;

  if (!weather) {
    return <div className="weather-detail-body">
      <p className="weather-detail-kicker">Clima no disponible</p>
      <p className="weather-detail-empty">No pudimos obtener datos meteorológicos en este momento.</p>
      <dl className="weather-detail-facts">
        <div>
          <dt>Ubicación de referencia</dt>
          <dd><MapPin className="size-3" aria-hidden="true" /> {referenceName}, {referenceProvince}</dd>
        </div>
        <div>
          <dt>Coordenadas fijas</dt>
          <dd>{referenceLat.toFixed(4)}, {referenceLon.toFixed(4)}</dd>
        </div>
      </dl>
      <p className="weather-detail-note">DocenteTuc no solicita ni usa la ubicación GPS de tu dispositivo.</p>
      {refreshButton}
    </div>;
  }

  const effectiveNow = now || Date.parse(weather.observedAt);
  const isDay = now ? isDaylightTucuman(now) : weather.isDay;
  const observation = weather.source.kind === "observation";
  const cacheStale = fetchedAt !== null && now > 0 && now - fetchedAt >= WEATHER_CACHE_MS;
  return <div className="weather-detail-body">
    <p className={`weather-detail-kicker ${observation ? "is-observation" : "is-model"}`}>
      {observation ? "Observación meteorológica" : "Estimación del modelo · no confirmada"}
    </p>
    <div className="weather-detail-main">
      <span className="weather-detail-icon" aria-hidden="true">{weatherIcon(weather, isDay)}</span>
      <div>
        <strong>{weather.temperature} °C</strong>
        <span>{weather.condition}</span>
      </div>
    </div>
    <dl className="weather-detail-facts">
      <div>
        <dt>Ubicación de referencia</dt>
        <dd><MapPin className="size-3" aria-hidden="true" /> {weather.location.name}, {weather.location.province}</dd>
      </div>
      <div>
        <dt>Coordenadas fijas</dt>
        <dd>{weather.location.latitude.toFixed(4)}, {weather.location.longitude.toFixed(4)}</dd>
      </div>
      <div>
        <dt>{observation ? "Hora de la observación" : "Hora de la estimación"}</dt>
        <dd><Clock3 className="size-3" aria-hidden="true" /> <time dateTime={weather.observedAt}>{formatWeatherTime(weather.observedAt)}</time> · {weatherAgeLabel(weather.observedAt, effectiveNow)}</dd>
      </div>
      <div>
        <dt>Fuente</dt>
        <dd>{weather.source.name}{weather.source.station ? ` · ${weather.source.station}` : ""}</dd>
      </div>
      {observation && weather.source.stationName && <div>
        <dt>Estación</dt>
        <dd>
          {weather.source.stationName}
          {typeof weather.source.distanceKm === "number" ? ` · a ~${Math.round(weather.source.distanceKm)} km de la referencia` : ""}
        </dd>
      </div>}
      {!observation && weather.source.grid && <div>
        <dt>Grilla del modelo</dt>
        <dd>{weather.source.grid.latitude.toFixed(3)}, {weather.source.grid.longitude.toFixed(3)}</dd>
      </div>}
      {fetchedAt !== null && <div>
        <dt>Última consulta</dt>
        <dd>
          <time dateTime={new Date(fetchedAt).toISOString()}>{formatWeatherTime(fetchedAt)}</time>
          {cacheStale ? " · copia local desactualizada" : " · dato vigente en este dispositivo"}
        </dd>
      </div>}
    </dl>
    {!observation && <p className="weather-detail-warning">Es una estimación del modelo meteorológico; no es una observación confirmada.</p>}
    {observation && <p className="weather-detail-note">Dato observado en el aeropuerto de Tucumán; puede diferir de tu barrio.</p>}
    <p className="weather-detail-note">Ubicación fija de referencia: DocenteTuc no solicita ni transmite la ubicación GPS de tu dispositivo.</p>
    {refreshButton}
  </div>;
}

type WeatherDetailsModalProps = {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
};

/** Lightweight accessible modal for weather details; stays independent from the app's form dialogs. */
export function WeatherDetailsModal({ open, onClose, children }: WeatherDetailsModalProps) {
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className="weather-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="weather-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId}>
        <button type="button" className="weather-dialog-close" onClick={onClose} aria-label="Cerrar detalle del clima">
          <X className="size-4" aria-hidden="true" />
        </button>
        <header className="weather-dialog-head">
          <h2 id={titleId}>Clima de referencia</h2>
          <p id={descriptionId}>San Miguel de Tucumán, Tucumán · fuente, hora y antigüedad del dato</p>
        </header>
        {children}
      </section>
    </div>,
    document.body,
  );
}
