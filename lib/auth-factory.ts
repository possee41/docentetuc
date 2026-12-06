import { betterAuth } from "better-auth";
import { hasAuthSchemaStrict } from "./auth-schema.ts";
import { createPrivateAuthDatabase, readPrivateAuthDatabaseSettings, type PrivateAuthDatabaseBindings } from "./turso-auth-database.ts";
import { configuredDatabaseBackend } from "./private-auth-settings.ts";
import type { AuthConfiguration, AuthEnvironment } from "./auth-config.ts";

export type AuthBindings = AuthEnvironment & PrivateAuthDatabaseBindings & { DB?: D1Database };
type AuthAdapter = ReturnType<typeof createPrivateAuthDatabase>["adapter"];
type AuthInstance = ReturnType<typeof createAuth>;
type PrivateDatabaseFactory = typeof createPrivateAuthDatabase;

function createAuth(bindings: AuthBindings, config: AuthConfiguration, database: D1Database | AuthAdapter) {
  return betterAuth({
    appName: "DocenteTuc",
    database,
    baseURL: config.baseURL,
    secret: config.secret,
    trustedOrigins: [config.origin],
    socialProviders: {
      google: {
        clientId: config.googleClientId,
        clientSecret: config.googleClientSecret,
        scope: ["openid", "email", "profile"],
        overrideUserInfoOnSignIn: true,
        mapProfileToUser: (profile) => ({ name: profile.name || "Cuenta DocenteTuc", image: profile.picture }),
      },
    },
    account: {
      accountLinking: { disableImplicitLinking: true },
      storeAccountCookie: false,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: false },
    },
    advanced: {
      database: { generateId: "uuid" },
      useSecureCookies: config.secureCookies,
      cookiePrefix: "docentetuc-auth",
      crossSubDomainCookies: { enabled: false },
      cookies: { state: { attributes: { maxAge: 600 } } },
      defaultCookieAttributes: {
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: "lax",
        path: "/",
      },
    },
    databaseHooks: {
      account: {
        create: {
          before: async (account) => ({
            data: {
              ...account,
              accessToken: null,
              refreshToken: null,
              idToken: null,
              accessTokenExpiresAt: null,
              refreshTokenExpiresAt: null,
              scope: null,
            },
          }),
        },
        update: {
          before: async (account) => ({
            data: {
              ...account,
              accessToken: null,
              refreshToken: null,
              idToken: null,
              accessTokenExpiresAt: null,
              refreshTokenExpiresAt: null,
              scope: null,
            },
          }),
        },
      },
    },
  });
}

const authByDatabase = new WeakMap<object, Promise<AuthInstance | null>>();

export async function getConfiguredAuth(
  bindings: AuthBindings,
  config: AuthConfiguration,
  createPrivateDatabase: PrivateDatabaseFactory = createPrivateAuthDatabase,
) {
  let backend: "d1" | "turso";
  try { backend = configuredDatabaseBackend(bindings); }
  catch { throw new Error("AUTH_BACKEND_UNAVAILABLE"); }
  if (backend === "turso") {
    const settings = readPrivateAuthDatabaseSettings(bindings);
    if (!settings) throw new Error("AUTH_BACKEND_UNAVAILABLE");
    const cacheKey = bindings as object;
    const cached = authByDatabase.get(cacheKey);
    if (cached) return await cached;
    const authPromise = Promise.resolve().then(async () => {
      const database = createPrivateDatabase(settings);
      if (!await database.hasSchema()) throw new Error("AUTH_BACKEND_UNAVAILABLE");
      return createAuth(bindings, config, database.adapter);
    });
    authByDatabase.set(cacheKey, authPromise);
    try {
      return await authPromise;
    } catch {
      authByDatabase.delete(cacheKey);
      throw new Error("AUTH_BACKEND_UNAVAILABLE");
    }
  }

  if (!bindings.DB) throw new Error("AUTH_BACKEND_UNAVAILABLE");
  const database = bindings.DB as object;
  const cached = authByDatabase.get(database);
  if (cached) return await cached;
  const authPromise = hasAuthSchemaStrict(bindings.DB).then((ready) => ready ? createAuth(bindings, config, bindings.DB!) : null);
  authByDatabase.set(database, authPromise);
  try {
    const auth = await authPromise;
    if (!auth) authByDatabase.delete(database);
    return auth;
  } catch {
    authByDatabase.delete(database);
    throw new Error("AUTH_BACKEND_UNAVAILABLE");
  }
}
