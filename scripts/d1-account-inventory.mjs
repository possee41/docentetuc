import { D1_TRANSITION_WORKERS } from "./d1-transition-manifest.mjs";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const API = "https://api.cloudflare.com/client/v4";
const uuid = value => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value || "");
const workerName = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const fail = code => { throw new Error(code); };

// Inventory is evidence for a later gate, not an authorization to use a smaller
// reserve. In particular, Workers without D1 bindings may call another Worker or
// D1's REST API, so the inventory never declares them harmless.
export async function inventoryD1Account({ account, token, fetcher = fetch } = {}) {
  if (!/^[a-f0-9]{32}$/i.test(account || "") || typeof token !== "string" || token.length < 20)
    fail("D1_ACCOUNT_INVENTORY_CONFIGURATION_INVALID");
  const get = async path => {
    let response, payload;
    try {
      response = await fetcher(`${API}${path}`, { method: "GET",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) fail(`D1_ACCOUNT_INVENTORY_HTTP_${response.status}`);
      payload = await response.json();
    } catch (error) {
      if (/^D1_ACCOUNT_INVENTORY_HTTP_\d{3}$/.test(error?.message || "")) throw error;
      fail("D1_ACCOUNT_INVENTORY_READ_FAILED");
    }
    if (payload?.success !== true) fail("D1_ACCOUNT_INVENTORY_RESPONSE_INVALID");
    return payload;
  };
  const databases = [];
  let expectedCount = null;
  for (let page = 1; page <= 100; page++) {
    const reply = await get(`/accounts/${account}/d1/database?per_page=100&page=${page}`);
    const items = reply.result, info = reply.result_info;
    if (!Array.isArray(items) || !info || info.page !== page || !Number.isSafeInteger(info.total_count) ||
        !Number.isSafeInteger(info.per_page) || info.per_page < 1 || info.total_count < 0 ||
        items.length > info.per_page) fail("D1_ACCOUNT_INVENTORY_DATABASES_INCOMPLETE");
    if (expectedCount !== null && expectedCount !== info.total_count) fail("D1_ACCOUNT_INVENTORY_DATABASES_INCOMPLETE");
    expectedCount = info.total_count;
    for (const db of items) {
      if (!uuid(db?.uuid) || typeof db.name !== "string" || !db.name || db.name.length > 255 ||
          databases.some(item => item.id === db.uuid)) fail("D1_ACCOUNT_INVENTORY_DATABASES_INVALID");
      databases.push({ id: db.uuid, name: db.name });
    }
    if (databases.length === info.total_count) break;
    if (databases.length > info.total_count || items.length === 0 || page === 100)
      fail("D1_ACCOUNT_INVENTORY_DATABASES_INCOMPLETE");
  }
  const reply = await get(`/accounts/${account}/workers/scripts`);
  if (!Array.isArray(reply.result) || reply.result.length > 1000 ||
      reply.result.some(item => !workerName(item?.id)) ||
      new Set(reply.result.map(item => item.id)).size !== reply.result.length ||
      reply.result_info && (reply.result_info.total_count !== reply.result.length ||
        reply.result_info.page !== undefined && reply.result_info.page !== 1))
    fail("D1_ACCOUNT_INVENTORY_WORKERS_INCOMPLETE");
  const workers = [];
  for (const { id: name } of reply.result) {
    const root = `/accounts/${account}/workers/scripts/${encodeURIComponent(name)}`;
    const [settings, deployments, subdomain, schedules] = await Promise.all([
      get(`${root}/settings`), get(`${root}/deployments`), get(`${root}/subdomain`), get(`${root}/schedules`),
    ]);
    const list = deployments.result?.deployments;
    if (!Array.isArray(list) || !list.length || list.some(item => !Number.isFinite(Date.parse(item?.created_on || ""))))
      fail("D1_ACCOUNT_INVENTORY_WORKER_AMBIGUOUS");
    const ordered = [...list].sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on));
    if (ordered.length > 1 && Date.parse(ordered[0].created_on) === Date.parse(ordered[1].created_on))
      fail("D1_ACCOUNT_INVENTORY_WORKER_AMBIGUOUS");
    const active = ordered[0]?.versions?.filter(item => Number(item.percentage) > 0);
    if (!Array.isArray(settings.result?.bindings) || !Array.isArray(active) || active.length !== 1 ||
        Number(active[0]?.percentage) !== 100 || !uuid(active[0]?.version_id) ||
        typeof subdomain.result?.enabled !== "boolean" || typeof subdomain.result?.previews_enabled !== "boolean" ||
        !Array.isArray(schedules.result?.schedules)) fail("D1_ACCOUNT_INVENTORY_WORKER_AMBIGUOUS");
    const activeVersion = active[0].version_id;
    const version = await get(`/accounts/${account}/workers/workers/${encodeURIComponent(name)}/versions/${activeVersion}`);
    if (version.result?.id !== activeVersion || !Array.isArray(version.result?.bindings))
      fail("D1_ACCOUNT_INVENTORY_VERSION_INVALID");
    const bindings = version.result.bindings.filter(binding => binding?.type === "d1").map(binding => binding.database_id || binding.id);
    if (bindings.some(id => !uuid(id) || !databases.some(db => db.id === id)))
      fail("D1_ACCOUNT_INVENTORY_BINDINGS_INVALID");
    workers.push({ name, activeVersion, databaseIds: [...new Set(bindings)].sort(),
      knownTransitionWorker: D1_TRANSITION_WORKERS.includes(name),
      workersDev: subdomain.result.enabled, previews: subdomain.result.previews_enabled,
      cronCount: schedules.result.schedules.length });
  }
  return { schemaVersion: 1, account, checkedAt: new Date().toISOString(), databases, workers,
    exclusive: false, reason: "ACCOUNT_INVENTORY_ALONE_CANNOT_PROVE_EXCLUSIVITY",
    d1Queries: 0, mutationAttempted: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.env.D1_TURSO_EXECUTE !== "false") fail("D1_ACCOUNT_INVENTORY_READ_ONLY_REQUIRED");
    const output = process.env.D1_ACCOUNT_INVENTORY_REPORT_FILE;
    if (!output) fail("D1_ACCOUNT_INVENTORY_OUTPUT_REQUIRED");
    const report = await inventoryD1Account({ account: process.env.D1_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN });
    await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    console.log(JSON.stringify({ databases: report.databases.length, workers: report.workers.length,
      exclusive: false, d1Queries: 0, mutationAttempted: false }));
  } catch (error) {
    console.error(/^D1_ACCOUNT_INVENTORY_[A-Z0-9_]+$/.test(error?.message || "") ? error.message : "D1_ACCOUNT_INVENTORY_FAILED");
    process.exitCode = 1;
  }
}
