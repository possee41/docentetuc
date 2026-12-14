"use client";

import { ArrowRight, CalendarClock, GraduationCap } from "lucide-react";
import { isFdciUpcomingOpening, parseTrainingMetadata } from "@/lib/training";
import type { AppView } from "@/lib/app-navigation";
import type { Publication } from "@/lib/types";

const TZ = "America/Argentina/Tucuman";
const openingDate = (value?: string) => {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return {
    day: new Intl.DateTimeFormat("es-AR", { day: "2-digit", timeZone: TZ }).format(date),
    month: new Intl.DateTimeFormat("es-AR", { month: "short", timeZone: TZ }).format(date).replace(".", ""),
    dateOnly: new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "short", timeZone: TZ }).format(date),
    withTime: new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "short", timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(date),
  };
};

export function HomeFdciOpenings({ items, onOpen, onView, loading = false }: { items: Publication[]; onOpen: (item: Publication) => void; onView: (view: AppView) => void; loading?: boolean }) {
  const now = new Date();
  const upcoming = items
    .filter((item) => isFdciUpcomingOpening(item, now))
    .sort((a, b) => Date.parse(parseTrainingMetadata(a.metadata)?.registrationOpensAt || "") - Date.parse(parseTrainingMetadata(b.metadata)?.registrationOpensAt || ""))
    .slice(0, 3);

  return <section className="home-fdci" aria-labelledby="home-fdci-title">
    <div className="home-section-title"><div><p>FDCI · PRÓXIMAS APERTURAS</p><h2 id="home-fdci-title">Inscripciones por abrir</h2></div><button type="button" onClick={() => onView("capacitaciones")}>Ver todas <ArrowRight className="size-4" /></button></div>
    <p className="home-fdci-note"><CalendarClock className="size-3.5" />Sólo aperturas futuras confirmadas por la fuente. FDCI se actualiza manualmente.</p>
    {loading ? <div className="home-fdci-empty" role="status"><GraduationCap className="size-6" /><div><strong>Consultando próximas aperturas…</strong><p>Estamos revisando las fechas confirmadas de FDCI.</p></div></div> : upcoming.length ? <div className="home-fdci-list">{upcoming.map((item) => {
      const metadata = parseTrainingMetadata(item.metadata);
      const opening = openingDate(metadata?.registrationOpensAt);
      return <button key={item.id} type="button" className="home-fdci-item" onClick={() => onOpen(item)}>
        <span className="home-fdci-date"><strong>{opening?.day || "--"}</strong><small>{opening?.month || "s/f"}</small></span>
        <span className="home-fdci-copy"><strong>{item.title}</strong><small>{item.character || "Modalidad a confirmar"} · Abre {metadata?.registrationHasTime ? opening?.withTime : opening?.dateOnly || "fecha no informada"}{metadata?.registrationHasTime ? " h" : ""}</small></span>
        <ArrowRight className="size-4" />
      </button>;
    })}</div> : <div className="home-fdci-empty"><GraduationCap className="size-6" /><div><strong>No hay próximas aperturas FDCI verificadas</strong><p>Cuando la fuente confirme una nueva fecha de inscripción, aparecerá acá. Los cursos finalizados no se muestran.</p></div><button type="button" onClick={() => onView("capacitaciones")}>Ver capacitaciones</button></div>}
  </section>;
}
