import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { betterAuth } from "better-auth";
import { createPrivateAuthDatabase } from "../lib/turso-auth-database.ts";

const root = new URL("../", import.meta.url);
const privateFiles = ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql"];
const publicFiles = ["0001_public_catalog.sql", "0002_full_public_catalog.sql", "0002_public_news_sync_status.sql", "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"];
const publicTables = ["publications", "sync_state", "news_items", "news_sources", "news_sync_status", "juntas_document_revisions", "juntas_import_checkpoint", "fdci_import_checkpoint_public", "turso_catalog_transfer_state"];
const privateTables = ["user", "session", "account", "verification", "profiles", "public_profiles", "account_installations", "installation_credentials", "saved_publications", "notifications", "training_reminders", "designation_tracking", "manual_events", "manual_event_push_queue", "community_rules_acceptances", "community_moderators", "community_posts", "community_comments", "community_reports", "community_blocks", "community_moderation_events", "community_rate_limits", "community_saved_posts", "community_report_reviews", "community_pre_moderation", "community_pre_moderation_events", "community_user_restrictions", "community_user_restriction_events", "push_subscriptions", "push_preferences", "push_deliveries", "push_rate_limits", "ai_rate_limits", "admin_notices", "admin_notice_events", "news_items", "news_sources", "news_events", "news_sync_status"];

async function applyMigrations(client, files) {
  for (const file of files) await client.executeMultiple(await readFile(new URL(`turso/${files === privateFiles ? "private-migrations" : "migrations"}/${file}`, root), "utf8"));
}

async function tableNames(client) {
  const result = await client.execute("SELECT name FROM sqlite_master WHERE type='table'");
  return new Set(result.rows.map(row => String(row.name)));
}

async function copyTables(source, target, tables, { publicProjection = false } = {}) {
  const sourceTables = await tableNames(source), targetTables = await tableNames(target);
  for (const table of tables) {
    assert.ok(sourceTables.has(table) && targetTables.has(table), `schema missing for ${table}`);
    const sourceColumns = (await source.execute(`PRAGMA table_info("${table}")`)).rows.map(row => String(row.name));
    const targetColumns = new Set((await target.execute(`PRAGMA table_info("${table}")`)).rows.map(row => String(row.name)));
    const columns = sourceColumns.filter(column => targetColumns.has(column));
    let from = `"${table}"`, filter = "";
    let selectColumns = columns.map(name => `"${name}"`);
    if (publicProjection && table === "news_items") filter = " WHERE status='published' AND published_at IS NOT NULL";
    if (publicProjection && table === "news_sources") {
      from = `news_sources AS s JOIN news_items AS n ON n.id=s.news_item_id`;
      filter = " WHERE n.status='published' AND n.published_at IS NOT NULL";
      selectColumns = columns.map(name => `s."${name}"`);
    }
    const rows = (await source.execute(`SELECT ${selectColumns.join(",")} FROM ${from}${filter}`)).rows;
    const sql = `INSERT OR IGNORE INTO "${table}" (${columns.map(name => `"${name}"`).join(",")}) VALUES (${columns.map(() => "?").join(",")})`;
    for (let offset = 0; offset < rows.length; offset += 100) {
      await target.batch(rows.slice(offset, offset + 100).map(row => ({ sql, args: columns.map(name => row[name]) })), "write");
    }
  }
}

async function tableDigest(client, table, columns, filter = "") {
  const names = columns || (await client.execute(`PRAGMA table_info("${table}")`)).rows.map(row => String(row.name));
  const rows = (await client.execute(`SELECT ${names.map(name => `"${name}"`).join(",")} FROM "${table}"${filter} ORDER BY 1`)).rows.map(row =>
    Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))));
  return JSON.stringify(rows);
}

test("exportación sintética, transformación separada, sesión válida, conciliación y recuperación inversa", async () => {
  const source = createClient({ url: "file::memory:" });
  const targetPublic = createClient({ url: "file::memory:" });
  const targetPrivate = createClient({ url: "file::memory:" });
  const recovered = createClient({ url: "file::memory:" });
  const token = "synthetic-migration-only";
  try {
    await applyMigrations(source, privateFiles);
    await applyMigrations(source, publicFiles);
    await applyMigrations(targetPrivate, privateFiles);
    await applyMigrations(targetPublic, publicFiles);
    const sourceAuthStore = createPrivateAuthDatabase({ url: "file::memory:", authToken: token }, () => source);
    const auth = betterAuth({
      appName: "Synthetic migration source", database: sourceAuthStore.adapter,
      baseURL: "https://migration.invalid", secret: "synthetic-local-secret-long-enough-for-better-auth",
      emailAndPassword: { enabled: true }, rateLimit: { enabled: false }, session: { cookieCache: { enabled: false } },
      advanced: { database: { generateId: "uuid" }, useSecureCookies: true, cookiePrefix: "docentetuc-auth" },
    });
    const signup = await auth.handler(new Request("https://migration.invalid/api/auth/sign-up/email", {
      method: "POST", headers: { origin: "https://migration.invalid", "content-type": "application/json" },
      body: JSON.stringify({ email: "migration-synthetic@example.invalid", password: "synthetic-password-123", name: "Docente migrado" }),
    }));
    assert.equal(signup.status, 200, await signup.clone().text());
    const cookie = signup.headers.get("set-cookie")?.split(";")[0];
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    assert.ok(session);
    const userId = session.user.id, sessionToken = session.session.token;
    await source.batch([
      { sql: "INSERT INTO profiles(user_id,name,area,subjects) VALUES(?,?,?,?)", args: [userId, "Perfil sintético", "Primaria", "Matemática"] },
      { sql: "INSERT INTO public_profiles(user_id,display_name,avatar_id,bio) VALUES(?,?,?,?)", args: [userId, "Docente visible", "avatar_01", ""] },
      { sql: "INSERT INTO saved_publications(user_id,publication_id,in_agenda,followed) VALUES(?,?,1,1)", args: [userId, "pub-synthetic-1"] },
      { sql: "INSERT INTO manual_events(id,user_id,title,starts_at) VALUES(?,?,?,?)", args: ["event-synthetic-1", userId, "Agenda conservada", "2099-01-01T00:00:00.000Z"] },
      { sql: "INSERT INTO publications(id,source,external_id,kind,category,title,official_url,content_hash) VALUES(?,?,?,?,?,?,?,?)", args: ["pub-synthetic-1", "SIME", "1", "vacante", "Designaciones", "Vacante migrada", "https://example.invalid", "hash-pub-1"] },
      { sql: "INSERT INTO news_items(id,status,editorial_title,published_at,created_at,updated_at) VALUES(?,?,?,?,?,?)", args: ["news-synthetic-1", "published", "Noticia migrada", "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z"] },
      { sql: "INSERT INTO news_items(id,status,editorial_title,created_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?,?)", args: ["news-draft-private-1", "candidate", "Borrador que no se publica", userId, "2026-12-05T00:00:00.000Z", "2026-12-05T00:00:00.000Z"] },
      { sql: "INSERT INTO news_sources(id,news_item_id,source_name,source_title,url,normalized_url,source_type,created_at) VALUES(?,?,?,?,?,?,?,?)", args: ["source-synthetic-1", "news-synthetic-1", "Fuente", "Documento", "https://example.invalid/source", "https://example.invalid/source", "official", "2026-12-05T00:00:00.000Z"] },
    ], "write");

    // This is a local fixture export/import, not a Cloudflare export or real-data operation.
    await copyTables(source, targetPrivate, privateTables);
    await copyTables(source, targetPublic, publicTables, { publicProjection: true });
    assert.equal(Number((await source.execute("SELECT COUNT(*) AS n FROM news_items WHERE status='candidate'")).rows[0].n), 1);
    for (const table of privateTables) assert.equal(await tableDigest(source, table), await tableDigest(targetPrivate, table), `private reconciliation failed: ${table}`);
    for (const table of publicTables.filter(table => table !== "news_sync_status")) {
      const columns = (await targetPublic.execute(`PRAGMA table_info("${table}")`)).rows.map(row => String(row.name));
      const sourceColumns = new Set((await source.execute(`PRAGMA table_info("${table}")`)).rows.map(row => String(row.name)));
      const sharedColumns = columns.filter(name => sourceColumns.has(name));
      const filter = table === "news_items" ? " WHERE status='published' AND published_at IS NOT NULL" : table === "news_sources" ? " WHERE status='published' AND published_at IS NOT NULL" : "";
      let sourceDigest;
      if (table === "news_sources") {
        const rows = (await source.execute(`SELECT ${sharedColumns.map(name => `s."${name}"`).join(",")} FROM news_sources s JOIN news_items n ON n.id=s.news_item_id WHERE n.status='published' AND n.published_at IS NOT NULL ORDER BY 1`)).rows;
        sourceDigest = JSON.stringify(rows.map(row => Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)))));
      } else sourceDigest = await tableDigest(source, table, sharedColumns, filter);
      assert.equal(sourceDigest, await tableDigest(targetPublic, table, sharedColumns), `public reconciliation failed: ${table}`);
    }

    const privateAuthStore = createPrivateAuthDatabase({ url: "file::memory:", authToken: token }, () => targetPrivate);
    const targetAuth = betterAuth({
      appName: "Synthetic migration target", database: privateAuthStore.adapter,
      baseURL: "https://migration.invalid", secret: "synthetic-local-secret-long-enough-for-better-auth",
      emailAndPassword: { enabled: true }, rateLimit: { enabled: false }, session: { cookieCache: { enabled: false } },
      advanced: { database: { generateId: "uuid" }, useSecureCookies: true, cookiePrefix: "docentetuc-auth" },
    });
    const migratedSession = await targetAuth.api.getSession({ headers: new Headers({ cookie }) });
    assert.equal(migratedSession?.user.id, userId);
    assert.equal(migratedSession?.session.token, sessionToken);

    await applyMigrations(recovered, privateFiles);
    await applyMigrations(recovered, publicFiles);
    await copyTables(targetPrivate, recovered, privateTables);
    await copyTables(targetPublic, recovered, publicTables);
    for (const table of privateTables) assert.equal(await tableDigest(source, table), await tableDigest(recovered, table), `inverse recovery failed: ${table}`);
    for (const table of publicTables.filter(table => table !== "news_sync_status")) {
      if (["news_items", "news_sources", "juntas_import_checkpoint"].includes(table)) continue;
      assert.equal(await tableDigest(source, table), await tableDigest(recovered, table), `inverse recovery failed: ${table}`);
    }

    const privateNames = await tableNames(targetPrivate), publicNames = await tableNames(targetPublic);
    assert.equal(publicNames.has("user"), false);
    assert.equal(publicNames.has("session"), false);
    assert.equal(privateNames.has("publications"), false);
    assert.equal(publicNames.has("news_events"), false);
    assert.equal(Number((await targetPrivate.execute("SELECT COUNT(*) AS n FROM session")).rows[0].n), 1);
    assert.equal(Number((await targetPublic.execute("SELECT COUNT(*) AS n FROM publications")).rows[0].n), 1);
    assert.equal(Number((await targetPublic.execute("SELECT COUNT(*) AS n FROM news_items")).rows[0].n), 1);
    assert.equal(Number((await targetPrivate.execute("SELECT COUNT(*) AS n FROM news_items WHERE status='candidate'")).rows[0].n), 1, JSON.stringify({ source: (await source.execute("SELECT id,status,created_by_user_id FROM news_items WHERE status='candidate'")).rows, target: (await targetPrivate.execute("SELECT id,status,created_by_user_id FROM news_items")).rows }));
    assert.equal((await targetPublic.execute("PRAGMA table_info(news_items)")).rows.some(row => row.name === "created_by_user_id"), false);
    console.log(JSON.stringify({ ok: true, source: "synthetic local libSQL fixture", syntheticDomainRows: 8,
      importedTo: { publicTables: publicTables.length, privateTables: privateTables.length },
      reconciled: true, sessionStillValid: true, recoveryRoundTrip: true, privatePublicIsolation: true }));
  } finally {
    await Promise.all([source.close(), targetPublic.close(), targetPrivate.close(), recovered.close()]);
  }
});
