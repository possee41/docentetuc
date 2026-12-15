"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { HorizontalBrandLogo } from "@/components/docentetuc-logo";
import { refreshHomeWeather, useHomeWeather, useWeatherClock } from "@/components/home-weather-store";
import { WeatherDetailContent, WeatherDetailsModal } from "@/components/weather-detail";
import { ArrowRight, ChevronLeft, ChevronRight, CloudSun } from "lucide-react";
import { sectionUrl } from "@/lib/app-navigation";
import { formatWeatherTime, isDaylightTucuman, weatherIcon } from "@/lib/weather";
import type { PublicNewsItem } from "@/lib/public-news";

export function HomeBannerContext({ active = true }: { active?: boolean }) {
  const now = useWeatherClock();
  const { weather, fetchedAt, loading } = useHomeWeather();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const isDay = now ? isDaylightTucuman(now) : Boolean(weather?.isDay);
  const model = weather?.source.kind === "model";

  const weatherSummary = weather
    ? `${weather.temperature} °C, ${weather.condition}, ${weather.location.name}, ${model ? "estimación del modelo" : "observación meteorológica"}`
    : "Clima no disponible";

  return <div className="home-hero-context">
    <p className="home-hero-brandline"><HorizontalBrandLogo className="home-hero-brand-logo" alt="DocenteTuc" /></p>
    <h2 className="home-hero-greeting">Bienvenida a <em>DocenteTuc</em></h2>
    <p className="home-hero-sub">La plataforma integral de la docencia tucumana.</p>
    <p className="home-hero-lead">Información, herramientas y acompañamiento para tu desarrollo profesional docente en toda la provincia.</p>
    <div className="home-hero-weather-wrap">
      <button type="button" className="home-hero-weather-card" tabIndex={active ? undefined : -1}
        onClick={() => setDetailsOpen(true)} aria-label={`Consultar clima: ${weatherSummary}`}>
        <span className="home-hero-weather-icon" aria-hidden="true">{weather ? weatherIcon(weather, isDay) : <CloudSun className="size-5" />}</span>
        <span className="home-hero-weather-copy">
          <strong>{weather ? `${weather.temperature} °C · ${weather.condition}` : loading ? "-- °C · Consultando clima…" : "-- °C · Clima no disponible"}</strong>
          <small>{weather
            ? `${model ? "Estimación · no confirmada" : "Observación"} · ${weather.location.name} · ${formatWeatherTime(weather.observedAt)}`
            : "San Miguel de Tucumán · referencia fija"}</small>
        </span>
      </button>
      <WeatherDetailsModal open={detailsOpen} onClose={() => setDetailsOpen(false)}>
        <WeatherDetailContent weather={weather} fetchedAt={fetchedAt} now={now}
          onRefresh={() => refreshHomeWeather(true)} refreshing={loading} />
      </WeatherDetailsModal>
    </div>
    <div className="home-hero-actions">
      <a href="#home-accesos" className="home-hero-action" tabIndex={active ? undefined : -1}>Explorar la plataforma <ArrowRight className="size-4" /></a>
      <span className="home-hero-hint">Todo lo que necesitás, en un solo lugar.</span>
    </div>
  </div>;
}

export function HomeHeroBackdrop() {
  const now = useWeatherClock();
  const { weather } = useHomeWeather();
  const isDay = now ? isDaylightTucuman(now) : Boolean(weather?.isDay);
  const sceneWeather = weather?.scene ?? "clear";
  const sceneLabel = weather
    ? `${weather.source.kind === "model" ? "EST." : "OBS."} ${formatWeatherTime(weather.observedAt)}`
    : "CLIMA NO DISPONIBLE";

  return <div className="home-hero-scene" data-weather={sceneWeather} data-daylight={isDay ? "day" : "night"} aria-hidden="true">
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
      <g className="home-hero-jacaranda home-hero-jacaranda-left">
        <path d="M574 350 C574 330 570 316 566 302 M574 334 C560 320 552 314 542 308 M574 326 C588 314 596 308 606 302" className="home-hero-jacaranda-trunk" />
        <circle cx="566" cy="296" r="19" /><circle cx="545" cy="304" r="13" /><circle cx="587" cy="302" r="12" /><circle cx="558" cy="282" r="12" /><circle cx="580" cy="284" r="10" /><circle cx="600" cy="300" r="8" />
      </g>
      <g className="home-hero-jacaranda home-hero-jacaranda-right">
        <path d="M818 350 C818 330 822 316 826 302 M818 334 C832 320 840 314 850 308 M818 326 C804 314 796 308 786 302" className="home-hero-jacaranda-trunk" />
        <circle cx="826" cy="296" r="19" /><circle cx="847" cy="304" r="13" /><circle cx="805" cy="302" r="12" /><circle cx="834" cy="282" r="12" /><circle cx="812" cy="284" r="10" /><circle cx="792" cy="300" r="8" />
      </g>
      <path d="M602 344 H842 V356 H602 Z" className="home-hero-stone-wall" />
      <g className="home-hero-flag" transform="translate(0 -12)">
        <path d="M606 338 V244" className="home-hero-flagpole" />
        <path d="M608 248 H646 V258 H608 Z" className="home-hero-flag-blue" />
        <path d="M608 258 H646 V266 H608 Z" className="home-hero-flag-white" />
        <path d="M608 266 H646 V274 H608 Z" className="home-hero-flag-blue" />
      </g>
      <g className="home-hero-school" transform="translate(0 -12)">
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
        <rect x="676" y="280" width="64" height="14" rx="3" className="home-hero-school-sign" />
        <text x="708" y="290" textAnchor="middle" className="home-hero-school-sign-text">ESCUELA</text>
      </g>
      <path className="home-hero-field" d="M0 354 Q210 334 400 354 T800 348 L900 354 L900 380 L0 380 Z" />
    </svg>
    <span className="home-hero-scene-label">SAN MIGUEL DE TUCUMÁN · {sceneLabel}</span>
  </div>;
}

const newsDate = (value: string) => new Intl.DateTimeFormat("es-AR", {
  day: "numeric", month: "short", year: "numeric", timeZone: "America/Argentina/Tucuman",
}).format(new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00-03:00` : value));

export function HomeNewsCarousel({ excludedOriginIds }: { excludedOriginIds: string[] }) {
  const [items, setItems] = useState<PublicNewsItem[]>([]);
  const [index, setIndex] = useState(0);
  const lastInteraction = useRef(0), hovered = useRef(false), focused = useRef(false);
  const touchX = useRef<number | null>(null), lastSwipe = useRef(0);
  const excluded = excludedOriginIds.join(",");

  useEffect(() => { lastInteraction.current = Date.now(); }, []);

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
        && Date.now() - lastInteraction.current >= 20_000) setIndex((current) => (current + 1) % (items.length + 1));
    }, 8_000);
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
      <div className="home-hero-copy"><HomeBannerContext active={index === 0} /></div>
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
