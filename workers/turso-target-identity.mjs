// Provider metadata and authenticated SQL, never the migrated D1 identity row.
export const TURSO_PRODUCTION_TARGETS = Object.freeze({
  private: Object.freeze({ name: "docentetuc-private-prod", id: "01a2452c-0001-7f7d-b98b-1f14f978b606",
    host: "docentetuc-private-prod-possee41.aws-sa-east-1.turso.io" }),
  public: Object.freeze({ name: "docentetuc-public-prod", id: "01a23bc4-7801-7177-aa1e-74fdfec56cd1",
    host: "docentetuc-public-prod-possee41.aws-sa-east-1.turso.io" }),
});

function fail(code) { throw new Error(code); }
function databaseHost(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "libsql:" || url.username || url.password || url.port ||
        url.search || url.hash || (url.pathname && url.pathname !== "/")) return null;
    return url.hostname.toLowerCase();
  } catch { return null; }
}
function databaseClaim(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const body = parts[1].replaceAll("-", "+").replaceAll("_", "/");
    const payload = JSON.parse(atob(body + "=".repeat((4 - body.length % 4) % 4)));
    return typeof payload.id === "string" ? payload.id : null;
  } catch { return null; }
}

export async function verifyTursoProductionTargets(settings, { fetcher = fetch, createClient } = {}) {
  if (!settings?.platformToken || typeof createClient !== "function") fail("TURSO_IDENTITY_CONFIG_INVALID");
  const results = {};
  for (const owner of ["private", "public"]) {
    const expected = TURSO_PRODUCTION_TARGETS[owner], target = settings[owner];
    if (databaseHost(target?.url) !== expected.host || databaseClaim(target?.token) !== expected.id)
      fail(`TURSO_IDENTITY_${owner.toUpperCase()}_CONFIG_MISMATCH`);
    let response, payload;
    try {
      response = await fetcher(`https://api.turso.tech/v1/organizations/possee41/databases/${expected.name}`, {
        headers: { Authorization: `Bearer ${settings.platformToken}`, Accept: "application/json" },
        redirect: "manual", ...(typeof AbortSignal.timeout === "function" ? { signal: AbortSignal.timeout(10_000) } : {}),
      });
      if (response.status >= 300 && response.status < 400) fail("TURSO_IDENTITY_CONTROL_PLANE_REDIRECT");
      if (!response.ok) fail("TURSO_IDENTITY_CONTROL_PLANE_UNAVAILABLE");
      payload = await response.json();
    } catch { fail(`TURSO_IDENTITY_${owner.toUpperCase()}_CONTROL_PLANE_UNAVAILABLE`); }
    const db = payload?.database;
    if (db?.Name !== expected.name || db?.DbId !== expected.id || typeof db?.Hostname !== "string" ||
        db.Hostname.toLowerCase() !== expected.host || db?.archived !== false ||
        db?.block_reads !== false || db?.block_writes !== false)
      fail(`TURSO_IDENTITY_${owner.toUpperCase()}_METADATA_MISMATCH`);
    let client;
    try {
      client = createClient({ url: target.url, authToken: target.token });
      const result = await client.execute("SELECT 1 AS probe");
      if (result?.rows?.length !== 1 || Number(result.rows[0]?.probe) !== 1)
        fail("TURSO_IDENTITY_SQL_RESPONSE_INVALID");
    } catch { fail(`TURSO_IDENTITY_${owner.toUpperCase()}_SQL_UNAVAILABLE`); }
    finally { client?.close(); }
    results[owner] = { name: expected.name, id: expected.id };
  }
  return { verified: true, targets: results };
}
