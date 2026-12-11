import type { Client } from "@libsql/client/web";
import { createPrivateD1Adapter } from "./private-d1-adapter.ts";
import { configuredDatabaseBackend, readPrivateAuthDatabaseSettings } from "./private-auth-settings.ts";

export type PrivateDatabaseBindings = {
  AUTH_DATABASE_BACKEND?: string;
  TURSO_PRIVATE_DATABASE_URL?: string;
  TURSO_PRIVATE_AUTH_TOKEN?: string;
  DB?: D1Database;
};

const byBindings = new WeakMap<object, D1Database>();

export function privateDatabaseFor(
  bindings: PrivateDatabaseBindings,
  createClient: (config: { url: string; authToken: string }) => Client,
): D1Database {
  const backend = configuredDatabaseBackend(bindings);
  if (backend === "d1") {
    if (!bindings.DB) throw new Error("DATABASE_UNAVAILABLE");
    return bindings.DB;
  }
  const cached = byBindings.get(bindings as object);
  if (cached) return cached;
  const settings = readPrivateAuthDatabaseSettings(bindings);
  if (!settings) throw new Error("DATABASE_UNAVAILABLE");
  const database = createPrivateD1Adapter(createClient(settings));
  byBindings.set(bindings as object, database);
  return database;
}
