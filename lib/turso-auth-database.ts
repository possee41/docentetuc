import { createClient as createWebClient, type Client } from "@libsql/client/web";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/libsql/web";
import { authSchema } from "../db/auth-schema.ts";
import type { PrivateAuthDatabaseSettings } from "./private-auth-settings.ts";
export { readPrivateAuthDatabaseSettings } from "./private-auth-settings.ts";
export type { PrivateAuthDatabaseBindings, PrivateAuthDatabaseSettings } from "./private-auth-settings.ts";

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
