import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { adminGrowthStats, parseMixedTimestamp, toIsoTimestamp } from "./admin-growth.ts";
import { adminUsersDirectory } from "./admin-console.ts";
import type { CommunityDatabase } from "./community.ts";

const REFERENCE = new Date("2026-12-19T19:30:00.000Z");

function adapter(db: DatabaseSync) {
  return {
    prepare(sql: string) {
      return { bind(...values: unknown[]) {
        const stmt = db.prepare(sql);
        return {
          first: async <T>() => stmt.get(...(values as never[])) as T | null,
          all: async <T>() => ({ results: stmt.all(...(values as never[])) as T[] }),
          run: async () => ({ meta: { changes: Number(stmt.run(...(values as never[])).changes) } }),
        };
      } };
    },
    async batch() { throw new Error("BATCH_NOT_USED"); },
  } as CommunityDatabase;
}

function auditedFixture() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`
    CREATE TABLE "user"(id TEXT PRIMARY KEY, name TEXT, email TEXT, emailVerified INTEGER, image TEXT, createdAt, updatedAt);
    CREATE TABLE "session"(id TEXT PRIMARY KEY, userId TEXT, token TEXT, expiresAt, createdAt, updatedAt);
    CREATE TABLE "account"(id TEXT PRIMARY KEY, userId TEXT, providerId TEXT);
    CREATE TABLE community_moderators(user_id TEXT PRIMARY KEY, role TEXT);
    CREATE TABLE profiles(
      user_id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT 'Docente', email TEXT, level TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '',
      subjects TEXT NOT NULL DEFAULT '', junta TEXT NOT NULL DEFAULT '', roles TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '',
      locality TEXT NOT NULL DEFAULT '', shifts TEXT NOT NULL DEFAULT '', wants_interim INTEGER NOT NULL DEFAULT 1,
      wants_substitute INTEGER NOT NULL DEFAULT 1, training_interests TEXT NOT NULL DEFAULT '', characters TEXT NOT NULL DEFAULT '',
      circuits TEXT NOT NULL DEFAULT '', personal_match_threshold INTEGER NOT NULL DEFAULT 85,
      notify_new_trainings INTEGER NOT NULL DEFAULT 0, training_notify_scope TEXT NOT NULL DEFAULT 'relevant',
      training_match_threshold INTEGER NOT NULL DEFAULT 80, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE public_profiles(user_id TEXT PRIMARY KEY, display_name TEXT, avatar_id TEXT, bio TEXT, updated_at TEXT);
    CREATE TABLE account_installations(device_id TEXT PRIMARY KEY, source_user_id TEXT UNIQUE, account_id TEXT, linked_at TEXT);
    CREATE TABLE installation_credentials(device_id TEXT PRIMARY KEY, secret_hash TEXT, created_at TEXT);
    CREATE TABLE push_subscriptions(endpoint TEXT PRIMARY KEY, user_id TEXT, device_id TEXT, user_agent TEXT, active INTEGER, created_at TEXT, last_seen_at TEXT);
  `);
  const addUser = raw.prepare('INSERT INTO "user" VALUES(?,?,?,?,?,?,?)');
  const addAccount = raw.prepare("INSERT INTO account VALUES(?,?,?)");
  const addSession = raw.prepare('INSERT INTO "session" VALUES(?,?,?,?,?,?)');
  const addProfile = raw.prepare(`INSERT INTO profiles (user_id, name, email, level, area, subjects, junta, roles, department, locality, shifts,
    wants_interim, wants_substitute, training_interests, characters, circuits, personal_match_threshold, notify_new_trainings,
    training_notify_scope, training_match_threshold, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const addPublic = raw.prepare("INSERT INTO public_profiles VALUES(?,?,?,?,?)");
  const addInstall = raw.prepare("INSERT INTO account_installations VALUES(?,?,?,?)");
  const addCredential = raw.prepare("INSERT INTO installation_credentials VALUES(?,?,?)");
  const addPush = raw.prepare("INSERT INTO push_subscriptions VALUES(?,?,?,?,?,?,?)");
  const oldDates = [
    "2026-10-08T22:18:56.376Z", "2026-10-14T20:27:40.505Z", "2026-10-15T22:14:56.384Z", "2026-10-16T05:42:28.743Z",
    "2026-10-31T12:00:00.000Z", "2026-11-11T10:00:00.000Z", "2026-11-12T10:00:00.000Z", "2026-11-17T02:43:28.447Z",
  ];
  const recent = [
    ["2026-12-15T10:00:00.000Z"], ["2026-12-16T03:00:00.000Z"], ["2026-12-17T04:00:00.000Z"],
    ["2026-12-17T12:00:00.000Z"], ["2026-12-17T18:00:00.000Z"], ["2026-12-18T02:00:00.000Z"],
    ["2026-12-18T14:00:00.000Z"], ["2026-12-19T03:05:30.143Z"],
  ];
  const allCreated = [...oldDates, ...recent.map(([value]) => Date.parse(value))];
  for (let i = 0; i < 16; i++) {
    const id = `u${i}`;
    addUser.run(id, `PRIVATE_NAME_${i}`, `private${i}@example.invalid`, 1, "image", allCreated[i], allCreated[i]);
    addAccount.run(`acc${i}`, id, "google");
  }
  raw.prepare("INSERT INTO community_moderators VALUES('u0','admin')").run();

  // 7 account profiles: u0/u1 pristine; u8/u9/u10/u11/u12 edited.
  addProfile.run("u0", "Docente", null, "", "", "", "", "", "", "", "", 1, 1, "", "", "", 85, 0, "relevant", 80, "2026-10-08");
  addProfile.run("u1", "Docente", null, "", "", "", "", "", "", "", "", 1, 1, "", "", "", 85, 0, "relevant", 80, "2026-10-14");
  for (const id of ["u8", "u9", "u10", "u11", "u12"]) {
    addProfile.run(id, `PRIVATE_TEACHER_${id}`, null, "Primaria", "", "", "", "", "", "", "", 1, 1, "", "", "", 85, 0, "relevant", 80, "2026-12-18");
  }

  // 6 linked source profiles (2 edited, 4 pristine) and 6 linked accounts (u10..u15).
  for (let i = 0; i < 6; i++) {
    const account = `u${10 + i}`;
    const deviceId = `d0000000-0000-4000-8000-00000000000${i + 1}`;
    const sourceId = `device:${deviceId}`;
    addInstall.run(deviceId, sourceId, account, "2026-12-18T10:00:00.000Z");
    addCredential.run(deviceId, `hash-${i}`, "2026-12-18T10:00:00.000Z");
    const edited = i < 2;
    addProfile.run(sourceId, edited ? `PRIVATE_SOURCE_${i}` : "Docente", null, edited ? "Inicial" : "", "", "", "", "", "", "", "", 1, 1, "", "", "", 85, 0, "relevant", 80, "2026-12-18");
  }

  // 778 unlinked device profiles with credential: 51 edited, 727 pristine.
  for (let i = 0; i < 778; i++) {
    const deviceId = `e0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    addCredential.run(deviceId, `hash-e-${i}`, "2026-12-15T00:00:00.000Z");
    const edited = i < 51;
    addProfile.run(`device:${deviceId}`, edited ? `PRIVATE_DEVICE_${i}` : "Docente", null, edited ? "Secundario" : "", "", "", "", "", "", "", "", 1, 1, "", "", "", 85, edited && i < 4 ? 1 : 0, "relevant", 80, "2026-12-15");
  }
  // 36 unlinked historical device profiles without credential: 3 edited, 33 pristine.
  for (let i = 0; i < 36; i++) {
    const deviceId = `f0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const edited = i < 3;
    addProfile.run(`device:${deviceId}`, edited ? `PRIVATE_HISTORICAL_${i}` : "Docente", null, edited ? "Primaria" : "", "", "", "", "", "", "", "", 1, 1, "", "", "", 85, 0, "relevant", 80, "2026-10-01");
  }
  // 38 extra installation credentials without a profile (822 total credentials, 784 with profile).
  for (let i = 0; i < 38; i++) addCredential.run(`c0000000-0000-4000-8000-${String(i).padStart(12, "0")}`, `hash-c-${i}`, "2026-12-10T00:00:00.000Z");

  const publicUsers = ["u0", "u9", "u10", "u11", "u13"];
  for (const id of publicUsers) addPublic.run(id, `Público ${id}`, "avatar_01", "", "2026-12-18");

  // Sessions: 31 rows across 15 users, mixed integer/ISO expiry, 12 non-expired rows across 10 users.
  let sessionSeq = 0;
  const addSessionRow = (userId: string, expires: string | number) => {
    sessionSeq++;
    addSession.run(`s${sessionSeq}`, userId, `token-${sessionSeq}`, expires, "2026-10-01", "2026-10-01");
  };
  for (let i = 0; i < 15; i++) addSessionRow("u0", i % 2 ? Date.parse("2026-11-01T00:00:00Z") : "2026-10-20T00:00:00.000Z");
  for (const userId of ["u1", "u2"]) {
    for (const date of ["2026-12-21T12:00:00Z", "2026-12-22T12:00:00Z"]) addSessionRow(userId, Date.parse(date));
  }
  for (const userId of ["u3", "u4", "u5", "u6"]) addSessionRow(userId, "2026-11-10T00:00:00.000Z");
  // u7 deliberately has no session; recent u8..u15 each have one active session (mixed formats).
  for (let i = 8; i < 16; i++) addSessionRow(`u${i}`, i % 2 ? Date.parse("2026-12-25T00:00:00Z") : "2026-12-25T00:00:00.000Z");

  // 3 active push subscriptions on device profiles, all Android UA; 2 with credential, 1 historical.
  const android = "Mozilla/5.0 (Linux; Android 14) DocenteTuc";
  addPush.run("https://push.invalid/1", "device:e0000000-0000-4000-8000-000000000000", "e0000000-0000-4000-8000-000000000000", android, 1, "2026-09-27 11:31:45", "2026-09-27 11:31:45");
  addPush.run("https://push.invalid/2", "device:e0000000-0000-4000-8000-000000000001", "e0000000-0000-4000-8000-000000000001", android, 1, "2026-10-10 10:00:00", "2026-10-10 10:00:00");
  addPush.run("https://push.invalid/3", "device:f0000000-0000-4000-8000-000000000000", "f0000000-0000-4000-8000-000000000000", android, 1, "2026-12-11 07:07:25", "2026-12-11 07:07:25");

  return { raw, database: adapter(raw) };
}

test("normaliza fechas mixtas ISO, epoch en milisegundos, segundos y cadenas numéricas", () => {
  assert.equal(toIsoTimestamp("2026-12-19T14:56:10.697Z"), "2026-12-19T14:56:10.697Z");
  assert.equal(toIsoTimestamp("2026-12-19 14:56:10"), "2026-12-19T14:56:10.000Z");
  assert.equal(toIsoTimestamp(Date.parse("2026-12-19T14:56:10.697Z")), "2026-12-19T14:56:10.697Z");
  assert.equal(toIsoTimestamp("1797692170"), "2026-12-19T14:56:10.000Z");
  assert.equal(toIsoTimestamp(String(Date.parse("2026-12-19T14:56:10.697Z"))), "2026-12-19T14:56:10.697Z");
  assert.equal(parseMixedTimestamp("no-es-fecha"), null);
  assert.equal(parseMixedTimestamp(null), null);
});

test("estadísticas reproducen los indicadores auditados sobre el respaldo de referencia", async () => {
  const { raw, database } = auditedFixture();
  try {
    const stats = await adminGrowthStats(database, { PUSH_DISPATCH_MODE: "disabled" }, REFERENCE);
    assert.equal(stats.generatedAt, REFERENCE.toISOString());
    assert.deepEqual(stats.accounts, {
      total: 16, admins: 1, nonAdminAccounts: 15, last7Days: 8, last30Days: 8,
      withGoogleAccount: 16, withPrivateProfile: 7, withPersonalizedProfile: 5, withAutomaticProfile: 2,
      withoutPrivateProfile: 9, withPublicProfile: 5, withLinkedInstallation: 6,
    });
    assert.deepEqual(stats.sessions, {
      totalRows: 31, usersWithAnySession: 15, nonExpiredRows: 12, accountsWithNonExpiredSession: 10,
      note: "Sesión no vencida (7 días) no equivale a usuario activo ni a actividad diaria.",
    });
    assert.equal(stats.profiles.total, 827);
    assert.equal(stats.profiles.personalized, 61);
    assert.equal(stats.profiles.automatic, 766);
    assert.equal(stats.profiles.withTrainingAlerts, 4);
    assert.deepEqual(stats.profiles.buckets, {
      account: { total: 7, automatic: 2, personalized: 5 },
      linkedSource: { total: 6, automatic: 4, personalized: 2 },
      deviceWithCredential: { total: 778, automatic: 727, personalized: 51 },
      deviceWithoutCredential: { total: 36, automatic: 33, personalized: 3 },
      other: { total: 0, automatic: 0, personalized: 0 },
    });
    assert.deepEqual(stats.installations, {
      linkedInstallations: 6, linkedAccounts: 6, linkedDevices: 6, accountsWithMultipleLinks: 0,
      installationCredentials: 822, credentialsWithProfile: 784, credentialsWithoutProfile: 38,
      deviceProfilesWithoutCredential: 36,
      note: "Las credenciales y perfiles de instalación son identificadores técnicos; no representan descargas, dispositivos únicos ni personas.",
    });
    assert.deepEqual(stats.push, {
      activeSubscriptions: 3, totalSubscriptions: 3, activeDevices: 3, activeAccounts: 0,
      activeDeviceProfiles: 3, activeWithoutCredential: 1,
      platform: { android: 3, ios: 0, desktop: 0, unknown: 0 }, dispatchMode: "disabled",
      note: "Las suscripciones se cuentan por dispositivo, no por persona; 'activa' solo indica active=1 en la base y no confirma entrega.",
    });
    assert.deepEqual(stats.unavailable.activity, {
      uniqueVisitors: null, anonymousVisitors: null, dailyActiveAccounts: null, weeklyActiveAccounts: null,
      monthlyActiveAccounts: null, androidUsers: null, webUsers: null, pwaInstalledUsers: null,
    });
    assert.deepEqual(stats.unavailable.reasons.map((item) => item.key),
      ["uniqueVisitors", "anonymousVisitors", "activeAccounts", "platform", "pushPeople"]);
    assert.ok(stats.unavailable.reasons.every((item) => item.reason.length > 20));
    const serialized = JSON.stringify(stats);
    for (const marker of ["PRIVATE_NAME_", "PRIVATE_TEACHER_", "private0@example.invalid", "d0000000-0000-4000-8000"]) {
      assert.equal(serialized.includes(marker), false, `No debe exponer ${marker}`);
    }
    assert.equal(serialized.includes("docentes"), true, "las notas deben aclarar que no se etiquetan cuentas como docentes");
  } finally { raw.close(); }
});

test("el directorio de usuarios ordena y cuenta fechas mixtas sin confundir sesiones con actividad", async () => {
  const { raw, database } = auditedFixture();
  try {
    const result = await adminUsersDirectory(database, "", REFERENCE);
    assert.equal(result.stats.total, 16);
    assert.equal(result.stats.activeSessions, 10);
    assert.equal(result.stats.activeSessionRows, 12);
    assert.equal(result.stats.last7, 8);
    assert.equal(result.stats.last30, 8);
    assert.equal(result.stats.admins, 1);
    assert.equal(result.stats.nonAdminAccounts, 15);
    assert.equal(result.stats.linkedInstallations, 6);
    assert.equal(result.stats.privateProfiles, 827);
    assert.equal(result.stats.personalizedProfiles, 61);
    assert.equal(result.stats.automaticProfiles, 766);
    assert.equal(result.items[0].createdAt, "2026-12-19T03:05:30.143Z");
    assert.equal(result.items.at(-1)?.createdAt, "2026-10-08T22:18:56.376Z");
    assert.ok(result.items.every((item) => item.lastAccess === null));
    const admin = result.items.find((item) => item.role === "admin");
    assert.equal(admin?.profileKind, "automatic");
    const withoutProfile = result.items.find((item) => item.profileKind === "none");
    assert.ok(withoutProfile);
    assert.equal(result.items.some((item) => item.profileKind === "automatic"), true);
    const serialized = JSON.stringify(result.stats);
    assert.equal(serialized.includes("PRIVATE_NAME_"), false);
  } finally { raw.close(); }
});
