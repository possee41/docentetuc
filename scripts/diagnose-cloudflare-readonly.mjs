import { pathToFileURL } from "node:url";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkWorker, FREEZE_WORKERS } from "./diagnose-d1-turso-migration.mjs";
import { inventoryCloudflareWorkerDomains } from "./inventory-cloudflare-workers.mjs";

const API = "https://api.cloudflare.com/client/v4";
const isAccountId = value => /^[a-f0-9]{32}$/i.test(value || "");

async function get(fetcher, url, token) {
  try {
    const response = await fetcher(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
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

function safeWorkerResult(worker) {
  return {
    name: worker.name,
    settingsReadable: worker.settingsReadable,
    deploymentReadable: worker.deploymentReadable,
    contentReadable: worker.contentReadable,
    deploymentVersionVerified: worker.deploymentVersionVerified,
    maintenanceBinding: worker.maintenanceBinding,
    maintenanceGateImplemented: worker.maintenanceGate?.implemented === true,
    effectiveGateVerified: worker.effectiveGateVerified === true,
    failedChecks: worker.failedChecks || [],
    apiStatus: worker.apiStatus,
  };
}

export async function diagnoseCloudflareReadOnly({
  env = process.env,
  fetcher = fetch,
  now = () => new Date().toISOString(),
} = {}) {
  const token = env.CLOUDFLARE_API_TOKEN || "";
  const account = env.D1_ACCOUNT_ID || "";
  const databaseId = env.D1_DATABASE_ID || "";
  const databaseName = env.D1_DATABASE_NAME || "";
  const configured = Boolean(token) && isAccountId(account);

  let d1Metadata = { status: null, identityMatches: false, nameMatches: null, fileSizeBytes: null };
  if (configured && databaseId) {
    const reply = await get(fetcher,
      `${API}/accounts/${encodeURIComponent(account)}/d1/database/${encodeURIComponent(databaseId)}?fields=uuid,name,file_size`,
      token);
    const result = reply.payload?.result;
    d1Metadata = {
      status: reply.status,
      identityMatches: reply.payload?.success === true && result?.uuid === databaseId &&
        (!databaseName || result?.name === databaseName),
      nameMatches: databaseName ? result?.name === databaseName : null,
      fileSizeBytes: Number.isSafeInteger(result?.file_size) ? result.file_size : null,
    };
  }

  const workers = configured
    ? await Promise.all(FREEZE_WORKERS.map(async name => {
        try {
          return safeWorkerResult(await checkWorker({ name, account, token, fetcher }));
        } catch {
          return { name, settingsReadable: false, deploymentReadable: false, contentReadable: false,
            deploymentVersionVerified: false, maintenanceBinding: { enabled: false, activeVersionEnabled: false },
            maintenanceGateImplemented: false, effectiveGateVerified: false, failedChecks: ["WORKER_CHECK_FAILED"],
            apiStatus: { settings: null, deployments: null, activeVersionModules: null } };
        }
      }))
    : FREEZE_WORKERS.map(name => ({
        name, settingsReadable: false, deploymentReadable: false, contentReadable: false,
        deploymentVersionVerified: false, maintenanceBinding: { enabled: false, activeVersionEnabled: false },
        maintenanceGateImplemented: false, effectiveGateVerified: false,
        failedChecks: ["CLOUDFLARE_READ_CONFIGURATION_UNAVAILABLE"],
        apiStatus: { settings: null, deployments: null, activeVersionModules: null },
      }));

  let domains;
  if (configured) {
    try {
      const report = await inventoryCloudflareWorkerDomains({ account, token, fetcher, now });
      domains = {
        complete: report.complete,
        workers: report.workers.map(worker => ({
          name: worker.name,
          complete: worker.complete,
          status: worker.status,
          pagesRead: worker.pagesRead,
          failureCode: worker.failureCode,
          domains: worker.domains,
        })),
      };
    } catch {
      domains = { complete: false, workers: FREEZE_WORKERS.map(name => ({
        name, complete: false, status: null, pagesRead: 0, failureCode: "INVENTORY_UNAVAILABLE", domains: null,
      })) };
    }
  } else {
    domains = { complete: false, workers: FREEZE_WORKERS.map(name => ({
      name, complete: false, status: null, pagesRead: 0, failureCode: "READ_CONFIGURATION_UNAVAILABLE", domains: null,
    })) };
  }

  const workersPrepared = workers.length === FREEZE_WORKERS.length && workers.every(worker =>
    worker.settingsReadable && worker.deploymentVersionVerified && worker.maintenanceGateImplemented);
  const maintenanceEnabledEverywhere = workers.length === FREEZE_WORKERS.length && workers.every(worker =>
    worker.maintenanceBinding.enabled && worker.maintenanceBinding.activeVersionEnabled);
  const report = {
    schemaVersion: 1,
    checkedAt: now(),
    reference: {
      repository: env.GITHUB_REPOSITORY || null,
      ref: env.GITHUB_REF || null,
      sha: env.GITHUB_SHA || null,
      runId: env.GITHUB_RUN_ID || null,
    },
    execution: { mode: "cloudflare-readonly-diagnosis", execute: false, httpMethod: "GET", mutationAttempted: false },
    d1: {
      accountConfigured: isAccountId(account),
      databaseIdConfigured: Boolean(databaseId),
      databaseNameConfigured: Boolean(databaseName),
      metadata: d1Metadata,
    },
    workers: {
      expected: FREEZE_WORKERS.length,
      allReturned: workers.length === FREEZE_WORKERS.length,
      preparationGatesVerified: workersPrepared,
      maintenanceEnabledEverywhere,
      strictGlobalFreeze: {
        verified: false,
        effective: null,
        reason: "ACTIVE_WRITER_RUNS_AND_WORKFLOW_GATES_NOT_VERIFIED_HERE",
      },
      items: workers,
    },
    customDomains: domains,
  };
  return report;
}

async function main() {
  const report = await diagnoseCloudflareReadOnly();
  const output = process.env.CLOUDFLARE_DIAGNOSTIC_REPORT_FILE;
  if (output) await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${JSON.stringify({
    mode: report.execution.mode,
    execute: false,
    d1MetadataHttp: report.d1.metadata.status,
    workerCount: report.workers.items.length,
    preparationGatesVerified: report.workers.preparationGatesVerified,
    maintenanceEnabledEverywhere: report.workers.maintenanceEnabledEverywhere,
    customDomainsComplete: report.customDomains.complete,
    mutationAttempted: false,
  })}\n`);
  if (!report.d1.metadata.identityMatches || !report.workers.preparationGatesVerified || !report.customDomains.complete)
    process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${/^[A-Z0-9_:-]{1,100}$/.test(error?.message || "") ? error.message : "CLOUDFLARE_READONLY_DIAGNOSTIC_FAILED"}\n`);
    process.exitCode = 1;
  }
}
