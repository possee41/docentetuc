import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const API = "https://api.cloudflare.com/client/v4";
const WORKERS = Object.freeze(["docentetuc-sources-1-2", "docentetuc-fdci-receiver-1-1"]);
const SAFE_FLAGS = Object.freeze(["DOCENTETUC_MAINTENANCE_MODE", "LEGACY_SYNC_PAUSED", "PUSH_DISPATCH_MODE", "TURSO_OUTBOX_SYNC_ENABLED"]);
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.D1_ACCOUNT_ID;
const timeout = 15_000;

function apiUrl(path) {
  return `${API}/accounts/${encodeURIComponent(account)}${path}`;
}

async function get(path) {
  try {
    const response = await fetch(apiUrl(path), {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(timeout),
    });
    let payload = null;
    if (response.ok) {
      try { payload = await response.json(); } catch {}
    }
    return { status: response.status, payload };
  } catch {
    return { status: null, payload: null };
  }
}

function safeSettings(settings) {
  const result = settings?.payload?.result;
  if (!result || settings.payload.success !== true) return null;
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

async function readScriptRoutes() {
  const reply = await get("/workers/scripts");
  if (reply.status !== 200 || reply.payload?.success !== true || !Array.isArray(reply.payload?.result)) {
    return { status: reply.status, scripts: null };
  }
  return { status: reply.status, scripts: reply.payload.result };
}

async function inventoryWorker(name, scripts, routeListStatus) {
  const root = `/workers/scripts/${encodeURIComponent(name)}`;
  const [settings, schedules, deployments, subdomain] = await Promise.all([
    get(`${root}/settings`),
    get(`${root}/schedules`),
    get(`${root}/deployments`),
    get(`${root}/subdomain`),
  ]);
  const script = scripts?.find(item => item.id === name || item.script_name === name || item.name === name);
  const routes = Array.isArray(script?.routes) ? script.routes.flatMap(route =>
    typeof route?.pattern === "string" ? [{ pattern: route.pattern }] : []) : null;
  const cron = schedules.status === 200 && schedules.payload?.success === true && Array.isArray(schedules.payload?.result?.schedules)
    ? schedules.payload.result.schedules.flatMap(schedule => typeof schedule?.cron === "string" ? [schedule.cron] : [])
    : null;
  return {
    name,
    apiStatus: { settings: settings.status, routes: routeListStatus, schedules: schedules.status, deployments: deployments.status, subdomain: subdomain.status },
    configuration: safeSettings(settings),
    routes,
    cron,
    workersDev: subdomain.status === 200 && subdomain.payload?.success === true
      ? { enabled: subdomain.payload.result?.enabled === true, previewsEnabled: subdomain.payload.result?.previews_enabled === true }
      : null,
    deployment: safeDeployment(deployments),
  };
}

async function main() {
  if (process.env.D1_TURSO_EXECUTE !== "false") throw new Error("READ_ONLY_MODE_REQUIRED");
  if (!token || !/^[a-f0-9]{32}$/i.test(account || "")) throw new Error("CLOUDFLARE_READ_CONFIGURATION_REQUIRED");
  const routeList = await readScriptRoutes();
  const workers = await Promise.all(WORKERS.map(name => inventoryWorker(name, routeList.scripts, routeList.status)));
  const report = {
    schemaVersion: 1,
    checkedAt: new Date().toISOString(),
    execution: { mode: "worker-inventory", execute: false, httpMethod: "GET", d1Queries: 0, tursoQueries: 0, mutationAttempted: false },
    routeListHttp: routeList.status,
    workers,
  };
  const outputPath = process.env.WORKER_INVENTORY_REPORT_FILE;
  if (outputPath) await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (routeList.scripts === null || workers.some(worker =>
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
