import type { CommunityDatabase } from "./community.ts";

type Row = Record<string, unknown>;
type Settings = Record<string, string | undefined>;

export const PROFILE_DEFAULT_SQL = `p.name='Docente' AND COALESCE(p.email,'')='' AND p.level='' AND p.area='' AND p.subjects=''
  AND p.junta='' AND p.roles='' AND p.department='' AND p.locality='' AND p.shifts=''
  AND p.wants_interim=1 AND p.wants_substitute=1 AND p.training_interests='' AND p.characters='' AND p.circuits=''
  AND p.personal_match_threshold=85 AND p.notify_new_trainings=0 AND p.training_notify_scope='relevant' AND p.training_match_threshold=80`;

export function parseMixedTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value > 100_000_000_000 ? value : value * 1000;
  if (typeof value === "bigint") {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? (numeric > 100_000_000_000 ? numeric : numeric * 1000) : null;
  }
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  const numeric = /^(\d{10,13})(?:\.0+)?$/.exec(raw);
  if (numeric) {
    const digits = numeric[1];
    return digits.length >= 12 ? Number(digits) : Number(digits) * 1000;
  }
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw.replace(" ", "T")}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export function toIsoTimestamp(value: unknown): string | null {
  const parsed = parseMixedTimestamp(value);
  return parsed === null ? null : new Date(parsed).toISOString();
}

async function safeAll<T extends Row>(database: CommunityDatabase, sql: string, ...args: unknown[]): Promise<T[]> {
  try {
    const result = await database.prepare(sql).bind(...args).all<T>();
    return result.results || [];
  } catch { return []; }
}

async function safeFirst<T extends Row>(database: CommunityDatabase, sql: string, ...args: unknown[]): Promise<T | null> {
  const rows = await safeAll<T>(database, sql, ...args);
  return rows[0] || null;
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function textValue(value: unknown, max = 500): string {
  return typeof value === "string" ? value.normalize("NFC").slice(0, max) : "";
}

type ProfileBucket = { total: number; automatic: number; personalized: number };
const emptyBucket = (): ProfileBucket => ({ total: 0, automatic: 0, personalized: 0 });

export const GROWTH_UNAVAILABLE_REASONS = [
  { key: "uniqueVisitors", label: "Visitantes únicos", reason: "No existe analítica de visitas ni identificador confiable de personas; el conteo de dispositivos no mide visitantes únicos." },
  { key: "anonymousVisitors", label: "Visitantes anónimos únicos", reason: "Los perfiles de dispositivo se crean una vez por instalación y no registran visitas repetidas; una persona puede tener varias instalaciones y una instalación puede incluir pruebas o datos históricos." },
  { key: "activeAccounts", label: "Cuentas activas diarias, semanales y mensuales", reason: "No se registra un último acceso confiable ni actividad diaria. Una sesión no vencida no demuestra actividad en el período." },
  { key: "platform", label: "Usuarios Android, PWA y web", reason: "La app Android no envía telemetría nativa y las instalaciones no guardan su plataforma; no se puede separar con fiabilidad." },
  { key: "pushPeople", label: "Personas alcanzadas por push", reason: "Las suscripciones son por dispositivo, no por persona, y el despacho de notificaciones puede estar deshabilitado." },
] as const;

export type AdminGrowthStats = {
  generatedAt: string;
  accounts: {
    total: number;
    admins: number;
    nonAdminAccounts: number;
    last7Days: number;
    last30Days: number;
    withGoogleAccount: number;
    withPrivateProfile: number;
    withPersonalizedProfile: number;
    withAutomaticProfile: number;
    withoutPrivateProfile: number;
    withPublicProfile: number;
    withLinkedInstallation: number;
  };
  sessions: {
    totalRows: number;
    usersWithAnySession: number;
    nonExpiredRows: number;
    accountsWithNonExpiredSession: number;
    note: string;
  };
  profiles: {
    total: number;
    personalized: number;
    automatic: number;
    withTrainingAlerts: number;
    buckets: {
      account: ProfileBucket;
      linkedSource: ProfileBucket;
      deviceWithCredential: ProfileBucket;
      deviceWithoutCredential: ProfileBucket;
      other: ProfileBucket;
    };
  };
  installations: {
    linkedInstallations: number;
    linkedAccounts: number;
    linkedDevices: number;
    accountsWithMultipleLinks: number;
    installationCredentials: number;
    credentialsWithProfile: number;
    credentialsWithoutProfile: number;
    deviceProfilesWithoutCredential: number;
    note: string;
  };
  push: {
    activeSubscriptions: number;
    totalSubscriptions: number;
    activeDevices: number;
    activeAccounts: number;
    activeDeviceProfiles: number;
    activeWithoutCredential: number;
    platform: { android: number; ios: number; desktop: number; unknown: number };
    dispatchMode: string;
    note: string;
  };
  unavailable: {
    activity: {
      uniqueVisitors: null;
      anonymousVisitors: null;
      dailyActiveAccounts: null;
      weeklyActiveAccounts: null;
      monthlyActiveAccounts: null;
      androidUsers: null;
      webUsers: null;
      pwaInstalledUsers: null;
    };
    reasons: readonly { key: string; label: string; reason: string }[];
  };
  notes: string[];
};

export async function adminGrowthStats(
  database: CommunityDatabase,
  settings: Settings = {},
  now = new Date(),
): Promise<AdminGrowthStats> {
  const nowMs = now.getTime();

  const userRows = await safeAll<Row>(database, `SELECT u.id, u.createdAt,
    CASE WHEN m.role='admin' THEN 1 ELSE 0 END AS isAdmin,
    CASE WHEN EXISTS (SELECT 1 FROM account a WHERE a.userId=u.id) THEN 1 ELSE 0 END AS hasGoogleAccount,
    CASE WHEN p.user_id IS NOT NULL THEN 1 ELSE 0 END AS hasPrivateProfile,
    CASE WHEN pp.user_id IS NOT NULL THEN 1 ELSE 0 END AS hasPublicProfile,
    (SELECT COUNT(*) FROM account_installations ai WHERE ai.account_id=u.id) AS linkedInstallations
    FROM "user" u
    LEFT JOIN community_moderators m ON m.user_id=u.id
    LEFT JOIN profiles p ON p.user_id=u.id
    LEFT JOIN public_profiles pp ON pp.user_id=u.id`);

  let admins = 0, last7Days = 0, last30Days = 0, withGoogleAccount = 0;
  let withPrivateProfile = 0, withPublicProfile = 0, withLinkedInstallation = 0;
  const userIds = new Set<string>();
  for (const row of userRows) {
    const id = textValue(row.id, 200);
    if (id) userIds.add(id);
    if (numberValue(row.isAdmin) === 1) admins++;
    if (numberValue(row.hasGoogleAccount) === 1) withGoogleAccount++;
    if (numberValue(row.hasPrivateProfile) === 1) withPrivateProfile++;
    if (numberValue(row.hasPublicProfile) === 1) withPublicProfile++;
    if (numberValue(row.linkedInstallations) > 0) withLinkedInstallation++;
    const created = parseMixedTimestamp(row.createdAt);
    if (created !== null) {
      if (created >= nowMs - 7 * 86_400_000) last7Days++;
      if (created >= nowMs - 30 * 86_400_000) last30Days++;
    }
  }
  const totalUsers = userRows.length;

  const sessionRows = await safeAll<Row>(database, 'SELECT userId, expiresAt FROM "session"');
  const anySessionUsers = new Set<string>();
  const nonExpiredUsers = new Set<string>();
  let nonExpiredRows = 0;
  for (const row of sessionRows) {
    const userId = textValue(row.userId, 200);
    if (userId) anySessionUsers.add(userId);
    const expires = parseMixedTimestamp(row.expiresAt);
    if (expires !== null && expires > nowMs) {
      nonExpiredRows++;
      if (userId) nonExpiredUsers.add(userId);
    }
  }

  const bucketRows = await safeAll<Row>(database, `SELECT
    CASE
      WHEN EXISTS (SELECT 1 FROM "user" u WHERE u.id=p.user_id) THEN 'account'
      WHEN EXISTS (SELECT 1 FROM account_installations ai WHERE ai.source_user_id=p.user_id) THEN 'linkedSource'
      WHEN p.user_id LIKE 'device:%' AND EXISTS (SELECT 1 FROM installation_credentials ic WHERE 'device:' || ic.device_id=p.user_id) THEN 'deviceWithCredential'
      WHEN p.user_id LIKE 'device:%' THEN 'deviceWithoutCredential'
      ELSE 'other'
    END AS bucket,
    COUNT(*) AS total,
    COALESCE(SUM(CASE WHEN ${PROFILE_DEFAULT_SQL} THEN 1 ELSE 0 END),0) AS automatic
    FROM profiles p GROUP BY 1`);
  const buckets = {
    account: emptyBucket(), linkedSource: emptyBucket(), deviceWithCredential: emptyBucket(),
    deviceWithoutCredential: emptyBucket(), other: emptyBucket(),
  };
  for (const row of bucketRows) {
    const key = textValue(row.bucket, 40) as keyof typeof buckets;
    if (!(key in buckets)) continue;
    const total = numberValue(row.total);
    const automatic = Math.min(total, numberValue(row.automatic));
    buckets[key] = { total, automatic, personalized: total - automatic };
  }
  let profileTotal = Object.values(buckets).reduce((sum, item) => sum + item.total, 0);
  let profileAutomatic = Object.values(buckets).reduce((sum, item) => sum + item.automatic, 0);
  if (profileTotal === 0) {
    // Compatibilidad con esquemas mínimos de pruebas antiguas: nunca inventa categorías.
    const fallback = await safeFirst<Row>(database, "SELECT COUNT(*) AS total FROM profiles");
    profileTotal = numberValue(fallback?.total);
    profileAutomatic = 0;
  }
  const trainingRow = await safeFirst<Row>(database, "SELECT COUNT(*) AS total FROM profiles WHERE notify_new_trainings=1");
  const withTrainingAlerts = numberValue(trainingRow?.total);

  const linked = await safeFirst<Row>(database, `SELECT COUNT(*) AS total, COUNT(DISTINCT account_id) AS accounts,
    COUNT(DISTINCT device_id) AS devices FROM account_installations`);
  const multiLinked = await safeFirst<Row>(database, `SELECT COUNT(*) AS total FROM
    (SELECT account_id FROM account_installations GROUP BY account_id HAVING COUNT(*) > 1)`);
  const credentials = await safeFirst<Row>(database, "SELECT COUNT(*) AS total FROM installation_credentials");
  const credentialsWithProfile = await safeFirst<Row>(database, `SELECT COUNT(*) AS total
    FROM installation_credentials ic JOIN profiles p ON p.user_id='device:' || ic.device_id`);
  const installationCredentials = numberValue(credentials?.total);
  const credentialsWith = Math.min(installationCredentials, numberValue(credentialsWithProfile?.total));

  const activePushRows = await safeAll<Row>(database, `SELECT user_id, device_id, user_agent
    FROM push_subscriptions WHERE active=1`);
  const totalPushRow = await safeFirst<Row>(database, "SELECT COUNT(*) AS total FROM push_subscriptions");
  const activeWithoutCredential = await safeFirst<Row>(database, `SELECT COUNT(*) AS total FROM push_subscriptions s
    WHERE s.active=1 AND NOT EXISTS (SELECT 1 FROM installation_credentials ic WHERE ic.device_id=s.device_id)`);
  const activeDevices = new Set<string>();
  let activeAccounts = 0, activeDeviceProfiles = 0;
  const platform = { android: 0, ios: 0, desktop: 0, unknown: 0 };
  for (const row of activePushRows) {
    const userId = textValue(row.user_id, 200), deviceId = textValue(row.device_id, 200);
    if (deviceId) activeDevices.add(deviceId);
    if (userId && userIds.has(userId)) activeAccounts++;
    if (userId.startsWith("device:")) activeDeviceProfiles++;
    const agent = textValue(row.user_agent, 500);
    if (/android/i.test(agent)) platform.android++;
    else if (/iphone|ipad|ipod/i.test(agent)) platform.ios++;
    else if (agent) platform.desktop++;
    else platform.unknown++;
  }
  const dispatchMode = settings.PUSH_DISPATCH_MODE === "disabled" ? "disabled"
    : settings.PUSH_DISPATCH_MODE === "external" ? "external"
    : settings.VAPID_PUBLIC_KEY && settings.VAPID_PRIVATE_KEY && settings.VAPID_SUBJECT ? "worker" : "disabled";

  const accountBucket = buckets.account;
  const unavailableActivity: AdminGrowthStats["unavailable"]["activity"] = {
    uniqueVisitors: null, anonymousVisitors: null, dailyActiveAccounts: null, weeklyActiveAccounts: null,
    monthlyActiveAccounts: null, androidUsers: null, webUsers: null, pwaInstalledUsers: null,
  };

  return {
    generatedAt: now.toISOString(),
    accounts: {
      total: totalUsers,
      admins,
      nonAdminAccounts: Math.max(0, totalUsers - admins),
      last7Days,
      last30Days,
      withGoogleAccount,
      withPrivateProfile,
      withPersonalizedProfile: accountBucket.personalized,
      withAutomaticProfile: accountBucket.automatic,
      withoutPrivateProfile: Math.max(0, totalUsers - withPrivateProfile),
      withPublicProfile,
      withLinkedInstallation,
    },
    sessions: {
      totalRows: sessionRows.length,
      usersWithAnySession: anySessionUsers.size,
      nonExpiredRows,
      accountsWithNonExpiredSession: nonExpiredUsers.size,
      note: "Sesión no vencida (7 días) no equivale a usuario activo ni a actividad diaria.",
    },
    profiles: {
      total: profileTotal,
      personalized: Math.max(0, profileTotal - profileAutomatic),
      automatic: profileAutomatic,
      withTrainingAlerts,
      buckets,
    },
    installations: {
      linkedInstallations: numberValue(linked?.total),
      linkedAccounts: numberValue(linked?.accounts),
      linkedDevices: numberValue(linked?.devices),
      accountsWithMultipleLinks: numberValue(multiLinked?.total),
      installationCredentials,
      credentialsWithProfile: credentialsWith,
      credentialsWithoutProfile: Math.max(0, installationCredentials - credentialsWith),
      deviceProfilesWithoutCredential: buckets.deviceWithoutCredential.total,
      note: "Las credenciales y perfiles de instalación son identificadores técnicos; no representan descargas, dispositivos únicos ni personas.",
    },
    push: {
      activeSubscriptions: activePushRows.length,
      totalSubscriptions: numberValue(totalPushRow?.total),
      activeDevices: activeDevices.size,
      activeAccounts,
      activeDeviceProfiles,
      activeWithoutCredential: numberValue(activeWithoutCredential?.total),
      platform,
      dispatchMode,
      note: "Las suscripciones se cuentan por dispositivo, no por persona; 'activa' solo indica active=1 en la base y no confirma entrega.",
    },
    unavailable: {
      activity: unavailableActivity,
      reasons: GROWTH_UNAVAILABLE_REASONS,
    },
    notes: [
      "Las cuentas registradas son cuentas de autenticación; las cuentas no administradoras no se clasifican automáticamente como docentes.",
      "Las altas de 7 y 30 días se calculan normalizando fechas mixtas (texto ISO y epoch) sin modificar los datos de autenticación.",
      "Los perfiles automáticos son filas creadas en el primer acceso con valores por defecto; no se eliminan automáticamente.",
      "Los perfiles vinculados conservan su fila fuente como registro técnico; no se borran duplicados históricos en esta etapa.",
      "No se implementó seguimiento de visitantes ni de actividad diaria: las métricas sin fuente fiable se muestran como No disponible.",
    ],
  };
}
