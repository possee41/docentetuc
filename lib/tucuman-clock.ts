export const TUCUMAN_CLOCK_TIME_ZONE = "America/Argentina/Tucuman";

const DATE_FORMATTER = new Intl.DateTimeFormat("es-AR", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: TUCUMAN_CLOCK_TIME_ZONE,
});

const TIME_FORMATTER = new Intl.DateTimeFormat("es-AR", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: TUCUMAN_CLOCK_TIME_ZONE,
});

/** Current Tucumán calendar date, e.g. "Mié, 16 dic". */
export function formatTucumanDate(now: Date | number = new Date()): string {
  const raw = DATE_FORMATTER.format(new Date(now));
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/** Current Tucumán wall-clock time (24 h, never "24:xx" at midnight). */
export function formatTucumanTime(now: Date | number = new Date()): string {
  return TIME_FORMATTER.format(new Date(now));
}

/**
 * Milliseconds until the next minute boundary in Tucumán (UTC-3 has fixed whole
 * hours, so UTC minute boundaries match local ones). The clock only uses local
 * wall time and never calls the backend.
 */
export function msUntilNextClockTick(nowMs: number = Date.now()): number {
  const currentMinute = Math.floor(nowMs / 60_000) * 60_000;
  return Math.max(50, currentMinute + 60_050 - nowMs);
}
