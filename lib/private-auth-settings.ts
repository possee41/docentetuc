export type PrivateAuthDatabaseBindings = {
  AUTH_DATABASE_BACKEND?: string;
  TURSO_PRIVATE_DATABASE_URL?: string;
  TURSO_PRIVATE_AUTH_TOKEN?: string;
};

export type PrivateAuthDatabaseSettings = { url: string; authToken: string };
export type PrivateAuthDatabaseBackend = "d1" | "turso";

/** Unset keeps the pre-migration D1 default; an explicit unknown value must never select D1. */
export function configuredDatabaseBackend(bindings: PrivateAuthDatabaseBindings): PrivateAuthDatabaseBackend {
  const configured = bindings.AUTH_DATABASE_BACKEND;
  if (configured === undefined) return "d1";
  const backend = configured.trim().toLowerCase();
  if (backend === "d1" || backend === "turso") return backend;
  throw new Error("DATABASE_UNAVAILABLE");
}

export function readPrivateAuthDatabaseSettings(bindings: PrivateAuthDatabaseBindings): PrivateAuthDatabaseSettings | null {
  if (configuredDatabaseBackend(bindings) !== "turso") return null;
  const url = bindings.TURSO_PRIVATE_DATABASE_URL?.trim();
  const authToken = bindings.TURSO_PRIVATE_AUTH_TOKEN?.trim();
  if (!url || !authToken) return null;
  try {
    const parsed = new URL(url.replace(/^libsql:/, "https:"));
    const localHttp = parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
    if (!(parsed.protocol === "https:" || parsed.protocol === "wss:" || localHttp) || !parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  } catch { return null; }
  return { url, authToken };
}
