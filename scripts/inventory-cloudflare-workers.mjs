import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const API = "https://api.cloudflare.com/client/v4";
const WORKERS = Object.freeze(["docentetuc-sources-1-2", "docentetuc-fdci-receiver-1-1"]);
const SAFE_FLAGS = Object.freeze(["DOCENTETUC_MAINTENANCE_MODE", "LEGACY_SYNC_PAUSED", "PUSH_DISPATCH_MODE", "TURSO_OUTBOX_SYNC_ENABLED"]);
const timeout = 15_000;

function safeSettings(reply) {
  const result = reply?.payload?.result;
  if (!result || reply.payload.success !== true) return null;
  const bindings = Array.isArray(result.bindings) ? result.bindings.flatMap(binding =>
    typeof binding?.name === "string" && typeof binding?.type === "string"
      ? [{ name: binding.name, type: binding.type }]
      : []) : [];
  const operationalFlags = Object.fromEntries(SAFE_FLAGS.map(name => {
    const binding = result.bindings?.find(item => item.name === name);
    return [name, { present: Boolean(binding), value: binding?.type === "plain_text" && typeof binding.text === "string" ? binding.text.slice(0, 100) : null }];
  }));
  const runtime = {};
  for (const key of ["compatibility_date", "compatibility_flags", "usage_model", "limits", "placement", "observability"]) {
    if (result[key] !== undefined) runtime[key] = result[key];
  }
  return { bindings, operationalFlags, runtime };
}

function safeDeployment(reply) {
  const deployments = reply?.payload?.result?.deployments;
  if (!reply || reply.status !== 200 || reply.payload?.success !== true || !Array.isArray(deployments)) return null;
  const latest = [...deployments].sort((a, b) => Date.parse(b.created_on || "") - Date.parse(a.created_on || ""))[0];
  if (!latest || !Array.isArray(latest.versions)) return { activeVersions: [] };
  return { activeVersions: latest.versions.flatMap(version => Number(version.percentage) > 0
    ? [{ versionNumber: Number.isSafeInteger(version.number) ? version.number : null, trafficPercent: Number(version.percentage) }]
    : []) };
}

export async function inventoryCloudflareWorkers({ account, token, zoneName = "docentetuc.com.ar", fetcher = fetch,
  workers = WORKERS, now = () => new Date().toISOString() }) {
  if (!/^[a-f0-9]{32}$/i.test(account || "") || typeof token !== "string" || token.length < 20 ||
      typeof zoneName !== "string" || !/^[a-z0-9.-]{3,253}$/i.test(zoneName) || !Array.isArray(workers) ||
      !workers.length || workers.some(name => typeof name !== "string" || !/^[a-z0-9-]{1,63}$/.test(name))) {
    throw new Error("CLOUDFLARE_READ_CONFIGURATION_INVALID");
  }
  const get = async path => {
    try {
      const response = await fetcher(`${API}${path}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(timeout),
      });
      let payload = null;
      if (response.ok) {
        try { payload = await response.json(); } catch {}
      }
      return { status: response.status, payload };
    } catch { return { status: null, payload: null }; }
  };

  const zoneReply = await get(`/zones?account.id=${encodeURIComponent(account)}&name=${encodeURIComponent(zoneName)}&per_page=50&page=1`);
  const zones = zoneReply.status === 200 && zoneReply.payload?.success === true && Array.isArray(zoneReply.payload?.result)
    ? zoneReply.payload.result.filter(zone => typeof zone?.id === "string" && typeof zone?.name === "string")
    : null;
  const zone = zones?.length === 1 ? zones[0] : null;
  const routesReply = zone ? await get(`/zones/${encodeURIComponent(zone.id)}/workers/routes`) : null;
  const routeRecords = routesReply?.status === 200 && routesReply.payload?.success === true && Array.isArray(routesReply.payload?.result)
    ? routesReply.payload.result : null;

  const inventory = await Promise.all(workers.map(async name => {
    const root = `/accounts/${encodeURIComponent(account)}/workers/scripts/${encodeURIComponent(name)}`;
    const [settings, schedules, deployments, subdomain] = await Promise.all([
      get(`${root}/settings`),
      get(`${root}/schedules`),
      get(`${root}/deployments`),
      get(`${root}/subdomain`),
    ]);
    const routes = routeRecords === null ? null : routeRecords.flatMap(route =>
      route?.script === name && typeof route?.pattern === "string"
        ? [{ zone: zone.name, pattern: route.pattern }]
        : []);
    const cron = schedules.status === 200 && schedules.payload?.success === true && Array.isArray(schedules.payload?.result?.schedules)
      ? schedules.payload.result.schedules.flatMap(schedule => typeof schedule?.cron === "string" ? [schedule.cron] : [])
      : null;
    return {
      name,
      apiStatus: {
        settings: settings.status,
        zoneLookup: zoneReply.status,
        routes: routesReply?.status ?? null,
        schedules: schedules.status,
        deployments: deployments.status,
        subdomain: subdomain.status,
      },
      configuration: safeSettings(settings),
      routes,
      cron,
      workersDev: subdomain.status === 200 && subdomain.payload?.success === true
        ? { enabled: subdomain.payload.result?.enabled === true, previewsEnabled: subdomain.payload.result?.previews_enabled === true }
        : null,
      deployment: safeDeployment(deployments),
    };
  }));

  return {
    schemaVersion: 1,
    checkedAt: now(),
    execution: { mode: "worker-inventory", execute: false, httpMethod: "GET", d1Queries: 0, tursoQueries: 0, mutationAttempted: false },
    zoneLookup: { status: zoneReply.status, matched: zones?.length ?? null },
    workers: inventory,
  };
}

async function main() {
  if (process.env.D1_TURSO_EXECUTE !== "false") throw new Error("READ_ONLY_MODE_REQUIRED");
  const report = await inventoryCloudflareWorkers({
    account: process.env.D1_ACCOUNT_ID,
    token: process.env.CLOUDFLARE_API_TOKEN,
    zoneName: process.env.CLOUDFLARE_ZONE_NAME || "docentetuc.com.ar",
  });
  const outputPath = process.env.WORKER_INVENTORY_REPORT_FILE;
  if (outputPath) await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (report.zoneLookup.status !== 200 || report.zoneLookup.matched !== 1 || report.workers.some(worker =>
    worker.configuration === null || worker.routes === null || worker.cron === null || worker.workersDev === null || worker.deployment === null ||
    Object.values(worker.apiStatus).some(status => status !== 200))) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${/^[A-Z0-9_:-]{1,100}$/.test(error?.message || "") ? error.message : "WORKER_INVENTORY_FAILED"}\n`);
    process.exitCode = 1;
  }
}
