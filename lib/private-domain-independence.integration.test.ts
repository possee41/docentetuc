import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { betterAuth } from "better-auth";
import { createPrivateAuthDatabase } from "./turso-auth-database.ts";
import { privateDatabaseFor } from "./private-database-factory.ts";
import { getConfiguredAuth, type AuthBindings } from "./auth-factory.ts";
import { readAuthConfiguration } from "./auth-config.ts";
import { handleBrowserAuthRequest } from "./auth-browser-boundary.ts";
import { acceptCommunityRules, createCommunityComment, createCommunityPost, listCommunityPosts } from "./community.ts";
import { isCommunityAdmin } from "./community-admin.ts";
import { createPrivateD1Adapter } from "./private-d1-adapter.ts";
import { privateNotifications } from "./private-notifications.ts";

test("identidad, preferencias, guardados, comunidad, avisos y roles operan con D1 inaccesible", async () => {
  const url = "file::memory:", authToken = "synthetic-only";
  const client = createClient({ url, authToken });
  const publicClient = createClient({ url: "file::memory:" });
  let d1Touched = false;
  const d1 = { prepare() { d1Touched = true; throw new Error("D1_MUST_NOT_BE_TOUCHED"); } } as unknown as D1Database;
  try {
    for (const migration of ["0001_auth_identity.sql", "0002_private_account_data.sql"]) {
      await client.executeMultiple(await readFile(new URL(`../turso/private-migrations/${migration}`, import.meta.url), "utf8"));
    }
    const bindings: AuthBindings = {
      AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid", TURSO_PRIVATE_AUTH_TOKEN: authToken,
      BETTER_AUTH_URL: "http://localhost:5173", BETTER_AUTH_SECRET: "local-only-auth-test-secret-with-enough-length",
      GOOGLE_CLIENT_ID: "synthetic.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "synthetic-only", DB: d1,
    };
    const settings = { url, authToken };
    const privateDb = privateDatabaseFor(bindings, () => client);
    const authStore = createPrivateAuthDatabase(settings, () => client);
    const config = readAuthConfiguration(bindings, "development");
    assert.equal(config.configured, true);
    if (!config.configured) return;
    const auth = await getConfiguredAuth(bindings, config.value, () => authStore);
    assert.ok(auth);
    const oauth = await auth.handler(new Request("http://localhost:5173/api/auth/sign-in/social", {
      method: "POST", headers: { origin: "http://localhost:5173", "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", callbackURL: "http://localhost:5173/" }),
    }));
    assert.equal(oauth.status, 200);
    const sessionAuth = betterAuth({
      appName: "DocenteTuc test", database: authStore.adapter, baseURL: config.value.baseURL,
      secret: config.value.secret, emailAndPassword: { enabled: true }, rateLimit: { enabled: false },
      session: { cookieCache: { enabled: false } },
      advanced: { database: { generateId: "uuid" }, useSecureCookies: false, cookiePrefix: "docentetuc-auth" },
    });
    const createAccount = async (email: string, name: string) => {
      const response = await sessionAuth.handler(new Request("http://localhost:5173/api/auth/sign-up/email", {
        method: "POST", headers: { origin: "http://localhost:5173", "content-type": "application/json" },
        body: JSON.stringify({ email, password: "synthetic-password-123", name }),
      }));
      assert.equal(response.status, 200, await response.clone().text());
      const cookie = response.headers.get("set-cookie")?.split(";")[0];
      assert.ok(cookie);
      const session = await sessionAuth.api.getSession({ headers: new Headers({ cookie }) });
      assert.ok(session);
      return { cookie, session, userId: session.user.id };
    };
    const accountA = await createAccount("private-a@example.invalid", "Docente A");
    const accountB = await createAccount("private-b@example.invalid", "Docente B");

    const db = privateDb as unknown as Parameters<typeof acceptCommunityRules>[0];
    await privateDb.batch([
      privateDb.prepare("INSERT INTO profiles(user_id,name,area,subjects,notify_new_trainings) VALUES (?,?,?,?,1)")
        .bind(accountA.userId, "Perfil privado A", "Inicial", "Matemática"),
      privateDb.prepare("INSERT INTO profiles(user_id,name,area) VALUES (?,?,?)")
        .bind(accountB.userId, "Perfil privado B", "Primaria"),
      privateDb.prepare("INSERT INTO public_profiles(user_id,display_name,avatar_id) VALUES (?,?,?)")
        .bind(accountA.userId, "Docente visible A", "avatar_01"),
      privateDb.prepare("INSERT INTO public_profiles(user_id,display_name,avatar_id) VALUES (?,?,?)")
        .bind(accountB.userId, "Docente visible B", "avatar_02"),
      privateDb.prepare("INSERT INTO saved_publications(user_id,publication_id,in_agenda,followed) VALUES (?,?,1,1)")
        .bind(accountA.userId, "publication:public-1"),
      privateDb.prepare("INSERT INTO saved_publications(user_id,publication_id,followed) VALUES (?,?,1)")
        .bind(accountB.userId, "publication:public-2"),
      privateDb.prepare("INSERT INTO notifications(user_id,publication_id,type) VALUES (?,?,?)")
        .bind(accountA.userId, "publication:public-1", "NUEVA_PUBLICACION"),
      privateDb.prepare("INSERT INTO notifications(user_id,publication_id,type) VALUES (?,?,?)")
        .bind(accountB.userId, "publication:public-2", "NUEVA_PUBLICACION"),
      privateDb.prepare("INSERT INTO community_moderators(user_id,role) VALUES (?, 'admin')").bind(accountA.userId),
    ]);

    const profileA = await privateDb.prepare("SELECT name,area,notify_new_trainings FROM profiles WHERE user_id=?")
      .bind(accountA.userId).first<{ name: string; area: string; notify_new_trainings: number }>();
    assert.deepEqual(profileA, { name: "Perfil privado A", area: "Inicial", notify_new_trainings: 1 });
    assert.deepEqual((await privateDb.prepare("SELECT publication_id FROM saved_publications WHERE user_id=?")
      .bind(accountA.userId).all<{ publication_id: string }>()).results, [{ publication_id: "publication:public-1" }]);
    assert.equal((await privateDb.prepare("SELECT publication_id FROM saved_publications WHERE user_id=?")
      .bind(accountB.userId).first<{ publication_id: string }>())?.publication_id, "publication:public-2");

    await publicClient.execute("CREATE TABLE publications(id TEXT PRIMARY KEY,title TEXT,kind TEXT)");
    await publicClient.execute({ sql: "INSERT INTO publications VALUES(?,?,?)", args: ["publication:public-1", "Aviso sintético", "vacante"] });
    await publicClient.execute({ sql: "INSERT INTO publications VALUES(?,?,?)", args: ["publication:public-2", "Otro aviso", "junta"] });
    const publicDb = createPrivateD1Adapter(publicClient);
    const notifications = await privateNotifications(privateDb as never, accountA.userId, publicDb as never);
    assert.equal(notifications.results.length, 1);
    assert.equal((notifications.results[0] as { title: string }).title, "Aviso sintético");

    await acceptCommunityRules(db, accountA.userId, true, Date.parse("2026-12-04T12:00:00Z"));
    await acceptCommunityRules(db, accountB.userId, true, Date.parse("2026-12-04T12:00:00Z"));
    const post = await createCommunityPost(db, accountA.userId, "Post sintético", Date.parse("2026-12-04T12:01:00Z"));
    await createCommunityComment(db, accountB.userId, post.id, "Comentario sintético", Date.parse("2026-12-04T12:02:00Z"));
    const feedB = await listCommunityPosts(db, accountB.userId);
    assert.equal(feedB.length, 1);
    assert.equal(feedB[0].commentCount, 1);
    assert.equal(feedB[0].isMine, false);
    assert.equal(await isCommunityAdmin(db, accountA.userId), true);
    assert.equal(await isCommunityAdmin(db, accountB.userId), false);

    const logout = await handleBrowserAuthRequest(new Request("http://localhost:5173/api/auth/sign-out", {
      method: "POST", headers: { origin: "http://localhost:5173", cookie: accountA.cookie, "content-type": "application/json" }, body: "{}",
    }), request => sessionAuth.handler(request));
    assert.equal(logout.status, 200);
    assert.equal(await sessionAuth.api.getSession({ headers: new Headers({ cookie: accountA.cookie }) }), null);
    assert.equal((await sessionAuth.api.getSession({ headers: new Headers({ cookie: accountB.cookie }) }))?.user.id, accountB.userId);
    assert.equal(await privateDb.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='publications'")
      .first<{ n: number }>().then(result => result?.n), 0);
    assert.equal(d1Touched, false);
  } finally {
    await client.close();
    await publicClient.close();
  }
});
