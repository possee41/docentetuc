import assert from "node:assert/strict";
import test from "node:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";

test("OAuth state cookie lives as long as the D1 verification window", async () => {
  const db = { user: [], session: [], account: [], verification: [] };
  const auth = betterAuth({
    database: memoryAdapter(db),
    baseURL: "http://localhost:5173",
    secret: "local-only-auth-test-secret-with-enough-length",
    socialProviders: { google: { clientId: "test-client", clientSecret: "test-secret" } },
    rateLimit: { enabled: false },
    advanced: {
      cookiePrefix: "docentetuc-auth-test",
      useSecureCookies: false,
      cookies: { state: { attributes: { maxAge: 600 } } },
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
    },
  });

  const response = await auth.handler(new Request("http://localhost:5173/api/auth/sign-in/social", {
    method: "POST",
    headers: { origin: "http://localhost:5173", "content-type": "application/json" },
    body: JSON.stringify({ provider: "google", callbackURL: "http://localhost:5173/" }),
  }));

  assert.equal(response.status, 200);
  const stateCookie = response.headers.get("set-cookie");
  assert.match(stateCookie ?? "", /^docentetuc-auth-test\.state=/);
  assert.match(stateCookie ?? "", /(?:^|;\s*)Max-Age=600(?:;|$)/i);
  assert.match(stateCookie ?? "", /(?:^|;\s*)HttpOnly(?:;|$)/i);
  assert.match(stateCookie ?? "", /(?:^|;\s*)SameSite=Lax(?:;|$)/i);
  assert.equal(db.verification.length, 1);
  const verification = db.verification[0] as { expiresAt: Date };
  assert.ok(verification.expiresAt.getTime() - Date.now() <= 600_000);
  assert.ok(verification.expiresAt.getTime() - Date.now() > 590_000);
});

test("Google OAuth roundtrip redirects, sets a session cookie and persists the session", async () => {
  const db = { user: [], session: [], account: [], verification: [] };
  const auth = betterAuth({
    database: memoryAdapter(db),
    baseURL: "http://localhost:5173",
    secret: "local-only-auth-test-secret-with-enough-length",
    rateLimit: { enabled: false },
    socialProviders: {
      google: {
        clientId: "local-test-client.apps.googleusercontent.com",
        clientSecret: "local-test-secret",
        getUserInfo: async () => ({
          user: {
            id: "google-subject-local",
            name: "Docente Test",
            email: "docente@example.test",
            emailVerified: true,
          },
          data: { sub: "google-subject-local" },
        }),
      },
    },
    advanced: {
      cookiePrefix: "docentetuc-auth-test",
      useSecureCookies: false,
      cookies: { state: { attributes: { maxAge: 600 } } },
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax" },
    },
  });

  const originalFetch = globalThis.fetch;
  let tokenRequests = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== "https://oauth2.googleapis.com" || url.pathname !== "/token") {
      throw new Error("UNEXPECTED_EXTERNAL_FETCH");
    }
    tokenRequests++;
    return Response.json({
      access_token: "local-test-access-token",
      token_type: "Bearer",
      expires_in: 3600,
      scope: "openid email profile",
      id_token: "local-test-id-token",
    });
  };

  try {
    const start = await auth.handler(new Request("http://localhost:5173/api/auth/sign-in/social", {
      method: "POST",
      headers: { origin: "http://localhost:5173", "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", callbackURL: "http://localhost:5173/" }),
    }));
    assert.equal(start.status, 200);
    const startResult = await start.json() as { url?: string };
    const authorization = new URL(startResult.url!);
    assert.equal(authorization.hostname, "accounts.google.com");
    assert.equal(authorization.searchParams.get("redirect_uri"), "http://localhost:5173/api/auth/callback/google");
    const state = authorization.searchParams.get("state");
    assert.ok(state);
    const stateCookies = start.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
    assert.match(stateCookies, /docentetuc-auth-test\.state=/);

    const callback = await auth.handler(new Request(
      `http://localhost:5173/api/auth/callback/google?code=local-test-code&state=${encodeURIComponent(state)}`,
      { headers: { cookie: stateCookies, accept: "text/html" } },
    ));
    assert.equal(callback.status, 302);
    const sessionCookie = callback.headers.getSetCookie()
      .map((cookie) => cookie.split(";")[0])
      .find((cookie) => cookie.startsWith("docentetuc-auth-test.session_token="));
    assert.ok(sessionCookie);

    const sessionResponse = await auth.handler(new Request("http://localhost:5173/api/auth/get-session", {
      headers: { cookie: sessionCookie },
    }));
    assert.equal(sessionResponse.status, 200);
    const session = await sessionResponse.json() as { user?: { email?: string } };
    assert.equal(session.user?.email, "docente@example.test");
    assert.equal(tokenRequests, 1);
    assert.equal(db.user.length, 1);
    assert.equal(db.session.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
