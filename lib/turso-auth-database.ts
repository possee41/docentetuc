import { createClient as createWebClient, type Client } from "@libsql/client/web";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/libsql/web";
import { authSchema } from "../db/auth-schema.ts";

export type PrivateAuthDatabaseBindings = {
  AUTH_DATABASE_BACKEND?: string;
  TURSO_PRIVATE_DATABASE_URL?: string;
  TURSO_PRIVATE_AUTH_TOKEN?: string;
};

export type PrivateAuthDatabaseSettings = {
  url: string;
  authToken: string;
};

export function readPrivateAuthDatabaseSettings(bindings: PrivateAuthDatabaseBindings): PrivateAuthDatabaseSettings | null {
  if (bindings.AUTH_DATABASE_BACKEND?.trim().toLowerCase() !== "turso") return null;
  const url = bindings.TURSO_PRIVATE_DATABASE_URL?.trim();
  const authToken = bindings.TURSO_PRIVATE_AUTH_TOKEN?.trim();
  if (!url || !authToken) return null;
  try {
    const parsed = new URL(url.replace(/^libsql:/, "https:"));
    if (!["https:", "wss:"].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  } catch {
    return null;
  }
  return { url, authToken };
}

export function createPrivateAuthDatabase(
  settings: PrivateAuthDatabaseSettings,
  createClient: (config: { url: string; authToken: string }) => Client = createWebClient,
) {
  const client = createClient(settings);
  const db = drizzle({ client, schema: authSchema });
  return {
    client,
    adapter: drizzleAdapter(db, { provider: "sqlite", schema: authSchema, camelCase: true }),
    async hasSchema() {
      try {
        const result = await client.execute({
          sql: "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN ('user','session','account','verification')",
          args: [],
        });
        return Number(result.rows[0]?.count ?? 0) === 4;
      } catch {
        return false;
      }
    },
  };
}
