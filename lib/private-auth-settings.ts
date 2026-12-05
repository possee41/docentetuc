export type PrivateAuthDatabaseBindings = {
  AUTH_DATABASE_BACKEND?: string;
  TURSO_PRIVATE_DATABASE_URL?: string;
  TURSO_PRIVATE_AUTH_TOKEN?: string;
};

export type PrivateAuthDatabaseSettings = { url: string; authToken: string };

export function readPrivateAuthDatabaseSettings(bindings: PrivateAuthDatabaseBindings): PrivateAuthDatabaseSettings | null {
  if (bindings.AUTH_DATABASE_BACKEND?.trim().toLowerCase() !== "turso") return null;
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
