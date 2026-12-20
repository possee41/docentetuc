export type ThemePreference = "auto" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "docentetuc-theme";
export const DAY_START_HOUR = 7;
export const NIGHT_START_HOUR = 19;

export function parseThemePreference(value: string | null | undefined): ThemePreference {
  return value === "light" || value === "dark" || value === "auto" ? value : "auto";
}

/** Automatic theme follows the user's local clock. */
export function resolveTheme(preference: ThemePreference, now = new Date()): ResolvedTheme {
  if (preference === "light" || preference === "dark") return preference;
  const hour = now.getHours();
  return hour >= DAY_START_HOUR && hour < NIGHT_START_HOUR ? "light" : "dark";
}

export function nextThemeChange(now = new Date()): Date {
  const next = new Date(now);
  const hour = now.getHours();
  if (hour < DAY_START_HOUR) next.setHours(DAY_START_HOUR, 0, 0, 0);
  else if (hour < NIGHT_START_HOUR) next.setHours(NIGHT_START_HOUR, 0, 0, 0);
  else { next.setDate(next.getDate() + 1); next.setHours(DAY_START_HOUR, 0, 0, 0); }
  return next;
}
