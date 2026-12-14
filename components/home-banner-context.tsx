"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { ArrowRight, ChevronLeft, ChevronRight, CloudSun, MapPin } from "lucide-react";
import { sectionUrl } from "@/lib/app-navigation";
import { cachedWeather, greetingForHour, localTime, parseCurrentWeather, WEATHER_CACHE_MS, type HomeWeather } from "@/lib/home-context";
import type { PublicNewsItem } from "@/lib/public-news";

const WEATHER_CACHE_KEY = "docentetuc-weather-tucuman-v1";
// San Miguel de Tucumán is the fixed reference point; no device location is requested.
const WEATHER_URL = "https://api.open-meteo.com/v1/forecast?latitude=-26.8241&longitude=-65.2226&current=temperature_2m,weather_code,is_day&temperature_unit=celsius&timezone=America%2FArgentina%2FTucuman&forecast_days=1";

export function HomeBannerContext({ name }: { name?: string }) {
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
    const refresh = async () => {
      let cached: HomeWeather | null = null;
      try {
        const stored = localStorage.getItem(WEATHER_CACHE_KEY);
        cached = stored ? cachedWeather(JSON.parse(stored), Date.now()) : null;
      } catch { /* Storage may be unavailable; the time-only fallback still works. */ }
      if (active) setWeather(cached);
      if (cached || !navigator.onLine || inFlight) return;
      inFlight = true;
      try {
        const response = await fetch(WEATHER_URL, { signal: AbortSignal.timeout(7000) });
        if (!response.ok) return;
        const current = parseCurrentWeather(await response.json());
        if (!current || !active) return;
        setWeather(current);
        try { localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), weather: current })); } catch { /* Weather remains visible for this visit. */ }
      } catch { /* A failed request leaves the time-only fallback visible. */ }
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

  useEffect(() => {
    if (!weather) return;
    window.dispatchEvent(new CustomEvent("docentetuc:weather", { detail: { condition: weather.condition } }));
  }, [weather]);

  const firstName = name?.trim().split(/\s+/)[0];
  const rawDateLabel = now ? now.toLocaleDateString("es-AR", { weekday: "long", day: "numeric", month: "long", timeZone: "America/Argentina/Tucuman" }) : "";
  const dateLabel = rawDateLabel ? `${rawDateLabel.charAt(0).toUpperCase()}${rawDateLabel.slice(1)}` : "";
  return <div className="home-hero-context">
    <p className="home-hero-brandline"><span className="home-hero-brandmark">DT</span><span>DOCENTETUC · TUCUMÁN</span></p>
    <h2 className="home-hero-greeting">{now ? greetingForHour(now.getHours()) : "Hola"}{firstName ? `, ${firstName}` : ""}<span aria-hidden="true"> 👋</span></h2>
    <p className="home-hero-sub">Tu información educativa, en un solo lugar.</p>
    <div className="home-hero-metrics">
      <div className="home-hero-time">
        <time dateTime={now ? localTime(now) : undefined}>{now ? localTime(now) : "--:--"}</time>
        <span className="home-hero-date">{dateLabel || "Tucumán"}</span>
        <span className="home-hero-location"><MapPin className="size-3" />Tucumán</span>
      </div>
      <div className="home-hero-weather-card" aria-label="Clima actual en Tucumán">
        <span className="home-hero-weather-icon">{weather?.icon || <CloudSun className="size-5" />}</span>
        <span className="home-hero-weather-copy">
          <strong>{weather ? `${weather.temperature} °C` : "-- °C"}</strong>
          <small>{weather?.condition || "Clima no disponible"}</small>
        </span>
      </div>
    </div>
    <div className="home-hero-actions">
      <a href={sectionUrl("cargo")} className="home-hero-action">Conseguir cargo <ArrowRight className="size-4" /></a>
      <span className="home-hero-hint">Inscripciones, llamados y actos en un recorrido.</span>
    </div>
  </div>;
}

type SceneWeather = "clear" | "cloud" | "rain" | "snow" | "fog" | "storm";

function sceneWeatherFor(condition = ""): SceneWeather {
  if (/tormenta/i.test(condition)) return "storm";
  if (/nieve/i.test(condition)) return "snow";
  if (/lluvia|llovizna/i.test(condition)) return "rain";
  if (/niebla/i.test(condition)) return "fog";
  if (/nublado/i.test(condition)) return "cloud";
  return "clear";
}

export function HomeHeroBackdrop() {
  const [sceneWeather, setSceneWeather] = useState<SceneWeather>("clear");

  useEffect(() => {
    const readCache = () => {
      try {
        const stored = localStorage.getItem(WEATHER_CACHE_KEY);
        const cached = stored ? cachedWeather(JSON.parse(stored), Date.now()) : null;
        if (cached) setSceneWeather(sceneWeatherFor(cached.condition));
      } catch { /* The illustrated scene keeps its clear-sky default. */ }
    };
    const onWeather = (event: Event) => {
      const detail = (event as CustomEvent<{ condition?: string }>).detail;
      setSceneWeather(sceneWeatherFor(detail?.condition || ""));
    };
    readCache();
    window.addEventListener("docentetuc:weather", onWeather);
    return () => window.removeEventListener("docentetuc:weather", onWeather);
  }, []);

  return <div className="home-hero-scene" data-weather={sceneWeather} aria-hidden="true">
    <span className="home-hero-aurora home-hero-aurora-a" />
    <span className="home-hero-aurora home-hero-aurora-b" />
    <span className="home-hero-aurora home-hero-aurora-c" />
    <span className="home-hero-orb" />
    <span className="home-hero-haze" />
    <span className="home-hero-stars"><i /><i /><i /><i /><i /><i /></span>
    <span className="home-hero-cloud home-hero-cloud-a" />
    <span className="home-hero-cloud home-hero-cloud-b" />
    <span className="home-hero-birds"><i /><i /><i /></span>
    <span className="home-hero-rain" aria-hidden="true">{Array.from({ length: 10 }, (_, index) => <i key={index} />)}</span>
    <span className="home-hero-snow" aria-hidden="true">{Array.from({ length: 7 }, (_, index) => <i key={index} />)}</span>
    <svg className="home-hero-landscape" viewBox="0 0 900 380" preserveAspectRatio="none" focusable="false">
      <path className="home-hero-mountain home-hero-mountain-back" d="M0 286 L92 196 L148 224 L236 144 L318 222 L386 176 L470 250 L548 168 L626 226 L704 184 L800 258 L900 204 L900 380 L0 380 Z" />
      <path className="home-hero-hill-light" d="M0 300 Q180 246 360 296 T900 274 L900 380 L0 380 Z" />
      <path className="home-hero-mountain home-hero-mountain-mid" d="M0 318 L86 262 L160 286 L252 220 L336 280 L418 238 L510 296 L596 244 L682 286 L760 250 L840 290 L900 270 L900 380 L0 380 Z" />
      <path className="home-hero-mountain home-hero-mountain-front" d="M0 342 L120 308 L228 326 L338 294 L452 326 L566 300 L680 328 L800 306 L900 326 L900 380 L0 380 Z" />
      <path className="home-hero-road" d="M300 380 C380 352 470 350 566 358 C650 365 710 372 780 380 Z" />
      <g className="home-hero-trees">
        <rect x="584" y="318" width="4" height="24" rx="2" />
        <circle cx="586" cy="312" r="15" />
        <circle cx="572" cy="320" r="9" />
        <circle cx="600" cy="321" r="8" />
        <rect x="798" y="318" width="4" height="22" rx="2" />
        <circle cx="800" cy="311" r="13" />
        <circle cx="812" cy="319" r="8" />
      </g>
      <g className="home-hero-school">
        <rect x="636" y="272" width="146" height="66" rx="4" className="home-hero-school-wall" />
        <path d="M626 274 L709 230 L792 274 Z" className="home-hero-school-roof" />
        <rect x="704" y="292" width="18" height="46" rx="2" className="home-hero-school-door" />
        <g className="home-hero-school-window">
          <rect x="648" y="286" width="16" height="18" rx="2" />
          <rect x="672" y="286" width="16" height="18" rx="2" />
          <rect x="740" y="286" width="16" height="18" rx="2" />
          <rect x="764" y="286" width="16" height="18" rx="2" />
          <rect x="648" y="312" width="16" height="18" rx="2" />
          <rect x="672" y="312" width="16" height="18" rx="2" />
          <rect x="740" y="312" width="16" height="18" rx="2" />
          <rect x="764" y="312" width="16" height="18" rx="2" />
        </g>
        <path d="M776 230 L776 198" className="home-hero-school-pole" />
        <path d="M776 198 L800 205 L776 213 Z" className="home-hero-school-flag" />
      </g>
      <path className="home-hero-field" d="M0 354 Q210 334 400 354 T800 348 L900 354 L900 380 L0 380 Z" />
    </svg>
    <span className="home-hero-scene-label">TUCUMÁN · ARGENTINA</span>
  </div>;
}

const newsDate = (value: string) => new Intl.DateTimeFormat("es-AR", {
  day: "numeric", month: "short", year: "numeric", timeZone: "America/Argentina/Tucuman",
}).format(new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00-03:00` : value));

export function HomeNewsCarousel({ name, excludedOriginIds }: { name?: string; excludedOriginIds: string[] }) {
  const [items, setItems] = useState<PublicNewsItem[]>([]);
  const [index, setIndex] = useState(0);
  const lastInteraction = useRef(0), hovered = useRef(false), focused = useRef(false);
  const touchX = useRef<number | null>(null), lastSwipe = useRef(0);
  const excluded = excludedOriginIds.join(",");

  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/news?home=1&exclude=${encodeURIComponent(excluded)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => response.ok ? response.json() as Promise<{ items: PublicNewsItem[] }> : Promise.reject())
      .then((result) => { setItems(result.items); setIndex(0); })
      .catch(() => { if (!controller.signal.aborted) setItems([]); });
    return () => controller.abort();
  }, [excluded]);

  useEffect(() => {
    if (!items.length) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const timer = setInterval(() => {
      if (!motion.matches && document.visibilityState === "visible" && !hovered.current && !focused.current
        && Date.now() - lastInteraction.current >= 12_000) setIndex((current) => (current + 1) % (items.length + 1));
    }, 6_000);
    return () => clearInterval(timer);
  }, [items.length]);

  const move = (step: number) => {
    lastInteraction.current = Date.now();
    setIndex((current) => (current + step + items.length + 1) % (items.length + 1));
  };

  return <div className="home-carousel" role="region" aria-roledescription="carrusel" aria-label="Noticias destacadas de DocenteTuc"
    onPointerEnter={(event) => { if (event.pointerType === "mouse") hovered.current = true; }}
    onPointerLeave={() => { hovered.current = false; }}
    onFocusCapture={() => { focused.current = true; }}
    onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) focused.current = false; }}
    onTouchStart={(event) => { touchX.current = event.touches[0]?.clientX ?? null; }}
    onTouchEnd={(event) => {
      if (touchX.current === null) return;
      const distance = event.changedTouches[0].clientX - touchX.current;
      touchX.current = null;
      if (Math.abs(distance) >= 45) { lastSwipe.current = Date.now(); move(distance < 0 ? 1 : -1); }
    }}>
    <div className={`home-carousel-slide home-carousel-original ${index === 0 ? "is-active" : ""}`} aria-hidden={index !== 0}>
      <HomeHeroBackdrop />
      <div className="home-hero-copy"><HomeBannerContext name={name} /></div>
    </div>
    {items.map((item, position) => <div key={item.id} className={`home-carousel-slide home-carousel-news ${index === position + 1 ? "is-active" : ""}`} aria-hidden={index !== position + 1}>
      {item.image && <Image src={item.image.url} alt={item.image.alt} fill unoptimized sizes="(max-width: 768px) 100vw, 900px" decoding="async" className="home-carousel-image" />}
      <a href={`${sectionUrl("noticias")}&news=${encodeURIComponent(item.id)}`} tabIndex={index === position + 1 ? 0 : -1}
        onClick={(event) => { if (Date.now() - lastSwipe.current < 500) event.preventDefault(); }}
        className="home-carousel-news-link" aria-label={`Leer noticia: ${item.title}`}>
        <span className="home-carousel-news-content">
          <span className="home-carousel-kicker">{item.relevance === "urgente" ? "Urgente" : item.featured ? "Noticia destacada" : "Actualidad educativa"}{item.image.kind === "illustration" ? (item.image.label?.includes("IA") ? " · Imagen IA" : " · Ilustración") : ""}</span>
          <strong>{item.title}</strong>
          <span>Fuente {item.primarySource.type === "official" ? "oficial" : item.primarySource.type === "union" ? "gremial" : item.primarySource.type === "media" ? "periodística" : "pública"} · {item.primarySource.name} · {newsDate(item.primarySource.publishedAt || item.publishedAt)}</span>
        </span>
      </a>
    </div>)}
    {items.length > 0 && <>
      <div className="home-carousel-dots" aria-label="Elegir pantalla del carrusel">
        {Array.from({ length: items.length + 1 }, (_, position) => <button key={position} type="button"
          aria-label={position === 0 ? "Mostrar banner de DocenteTuc" : `Mostrar noticia ${position} de ${items.length}`}
          aria-current={index === position ? "true" : undefined} onClick={() => { lastInteraction.current = Date.now(); setIndex(position); }}>
          <span /></button>)}
      </div>
      <div className="home-carousel-arrows">
        <button type="button" aria-label="Pantalla anterior" onClick={() => move(-1)}><ChevronLeft className="size-5" /></button>
        <button type="button" aria-label="Pantalla siguiente" onClick={() => move(1)}><ChevronRight className="size-5" /></button>
      </div>
    </>}
  </div>;
}
