import { isPublicPublication, PUBLICATION_VISIBILITY_SQL } from "./publication-visibility.ts";
import { isFdciUpcomingOpening } from "./training.ts";

// Criterios públicos vigentes para capacitaciones. Las filas históricas,
// retiradas o sintéticas permanecen en la base y en Administración; no se borran.
export const PUBLIC_TRAINING_SOURCES = ["Capacitación Docente", "INFoD / AulaS-TIC", "CeNET / INET"] as const;
export type PublicTrainingSource = typeof PUBLIC_TRAINING_SOURCES[number];

type TrainingLike = {
  id: string;
  kind?: string | null;
  source?: string | null;
  official_url?: string | null;
  metadata?: string | null;
  source_status?: string | null;
  normalized_status?: string | null;
  removed_at?: string | null;
};

export function isPublicTrainingSource(source: unknown): source is PublicTrainingSource {
  return typeof source === "string" && (PUBLIC_TRAINING_SOURCES as readonly string[]).includes(source);
}

export function isPublicTrainingRecord(item: TrainingLike | null | undefined, now = new Date()) {
  void now;
  if (!item || item.kind !== "capacitacion") return false;
  if (!isPublicTrainingSource(item.source)) return false;
  if (item.removed_at) return false;
  const sourceStatus = String(item.source_status || "").toLocaleLowerCase("es");
  const normalized = String(item.normalized_status || "").toUpperCase();
  if (normalized === "REMOVED_FROM_SOURCE" || /desaparecid/.test(sourceStatus)) return false;
  if (!isPublicPublication(item)) return false;
  try {
    const url = new URL(String(item.official_url || ""));
    if (url.protocol !== "https:" || url.username || url.password) return false;
  } catch { return false; }
  return true;
}

// Para el catálogo público de FDCI rige además la regla ya establecida: solo
// comisiones con apertura futura confirmada por la fuente. INFoD y CeNET
// conservan sus estados y ventanas publicadas, sin tombstones ni sintéticos.
export function isCurrentPublicTraining(item: TrainingLike | null | undefined, now = new Date()) {
  if (!isPublicTrainingRecord(item, now)) return false;
  if (item?.source === "Capacitación Docente") return isFdciUpcomingOpening({ ...item, kind: item.kind ?? undefined }, now);
  return true;
}

// Condición SQL equivalente para el catálogo público (SQLite/Turso). Se usa en
// consultas que ya disponen de las columnas públicas completas.
export const TRAINING_PUBLICATION_ELIGIBILITY_SQL = `(
  kind <> 'capacitacion' OR (
    removed_at IS NULL
    AND source IN ('Capacitación Docente','INFoD / AulaS-TIC','CeNET / INET')
    AND (source_status IS NULL OR lower(source_status) NOT LIKE '%desaparecid%')
    AND (normalized_status IS NULL OR normalized_status <> 'REMOVED_FROM_SOURCE')
    AND official_url LIKE 'https://%'
    AND ${PUBLICATION_VISIBILITY_SQL}
    AND (
      source <> 'Capacitación Docente' OR (
        CASE WHEN json_valid(metadata) THEN (
          json_extract(metadata,'$.entity')='commission'
          AND json_extract(metadata,'$.dateStatus')='confirmed'
          AND (json_extract(metadata,'$.preinscripcionFechaConfirmada')=1 OR json_extract(metadata,'$.preinscripcionFechaConfirmada')='true')
          AND json_extract(metadata,'$.registrationOpensAt') IS NOT NULL
          AND julianday(json_extract(metadata,'$.registrationOpensAt')) > julianday('now')
          AND (json_extract(metadata,'$.registrationClosesAt') IS NULL OR julianday(json_extract(metadata,'$.registrationClosesAt')) > julianday('now'))
          AND (
            json_extract(metadata,'$.courseEndsAt') IS NULL
            OR json_extract(metadata,'$.dateStatus') NOT IN ('confirmed','course_confirmed')
            OR julianday(json_extract(metadata,'$.courseEndsAt')) >= julianday('now')
          )
        ) ELSE 0 END
      )
    )
  )
)`;
