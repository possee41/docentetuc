import type { PrivateAppData } from "./app-data.ts";

/** Preserve already-authorized private data during a temporary backend outage. */
export function privateLoadFailure(data: PrivateAppData | null) {
  return data
    ? { access: "ready" as const, data }
    : { access: "error" as const, data: null };
}
