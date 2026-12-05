import { createClient as createWebClient, type Client } from "@libsql/client/web";
import { env } from "cloudflare:workers";
import { privateDatabaseFor, type PrivateDatabaseBindings } from "./private-database-factory.ts";

export function getPrivateDatabase(
  bindings = env as unknown as PrivateDatabaseBindings,
  createClient: (config: { url: string; authToken: string }) => Client = createWebClient,
): D1Database {
  return privateDatabaseFor(bindings, createClient);
}
