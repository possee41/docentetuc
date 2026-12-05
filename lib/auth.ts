import { env } from "cloudflare:workers";
import { readAuthConfiguration } from "./auth-config.ts";
import { getConfiguredAuth, type AuthBindings } from "./auth-factory.ts";

export { getConfiguredAuth };
export type { AuthBindings };

export async function getDocenteTucAuth() {
  const bindings = env as unknown as AuthBindings;
  const config = readAuthConfiguration(bindings, import.meta.env?.PROD ? "production" : "development");
  if (!config.configured) return null;
  return getConfiguredAuth(bindings, config.value);
}
