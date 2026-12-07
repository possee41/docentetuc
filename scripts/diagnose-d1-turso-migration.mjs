import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import ts from "typescript";
import { listD1ActiveWorkflowRuns, verifyD1WriterWorkflowGates } from "./d1-writer-workflow-gates.mjs";
import { D1_TRANSITION_WORKERS } from "./d1-transition-manifest.mjs";

export const EXPECTED_MIGRATION_CAPS = Object.freeze({ rows: 750_000, bytes: 200_000_000 });
export const FREEZE_WORKERS = D1_TRANSITION_WORKERS;
const API = "https://api.cloudflare.com/client/v4";
const fail = (code) => { throw new Error(code); };
const statusOf = (response) => Number.isInteger(response?.status) ? response.status : null;
const validCount = (value) => /^\d+$/.test(String(value ?? "")) && Number.isSafeInteger(Number(value)) ? Number(value) : null;

async function get(fetcher, url, token) {
  try {
    const response = await fetcher(url, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    let payload = null;
    if (response.ok) { try { const body = await readLimitedText(response); payload = body === null ? null : JSON.parse(body); } catch {} }
    return { response, status: statusOf(response), payload };
  } catch {
    return { response: null, status: null, payload: null };
  }
}

async function readLimitedText(response, limit = 25 * 1024 * 1024) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!response.body?.getReader) {
    const text = await response.text();
    return Buffer.byteLength(text) <= limit ? text : null;
  }
  const reader = response.body.getReader(), chunks = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > limit) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(body);
}

export function detectMaintenanceGate(source, workerName) {
  const code = String(source || ""), syntax = ts.createSourceFile("worker.js", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let maintenanceRead = false, enabledCheck = false, maintenanceResponse = false, requestScope = workerName !== "docentetuc";
  const visit = node => {
    if (ts.isIfStatement(node)) {
      const condition = node.expression.getText(syntax);
      const checksFlag = /\.DOCENTETUC_MAINTENANCE_MODE\s*===?\s*["']true["']/.test(condition);
      if (checksFlag) {
        maintenanceRead = true;
        enabledCheck = true;
        if (workerName !== "docentetuc" || /pathname\.startsWith\s*\(["']\/api\/["']\)/.test(condition)) requestScope = true;
        const statements = ts.isBlock(node.thenStatement) ? node.thenStatement.statements : [node.thenStatement];
        for (const statement of statements) {
          if (!ts.isReturnStatement(statement) || !statement.expression) continue;
          const response = statement.expression.getText(syntax);
          if (/MAINTENANCE_MODE|Mantenimiento\./.test(response) && (/\b503\b/.test(response) || /status\s*:\s*503/.test(response))) maintenanceResponse = true;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(syntax);
  const syntaxDiagnostics = syntax.parseDiagnostics.map(diagnostic => {
    const position = diagnostic.start === undefined ? null : syntax.getLineAndCharacterOfPosition(diagnostic.start);
    return { code: diagnostic.code, line: position === null ? null : position.line + 1,
      column: position === null ? null : position.character + 1 };
  });
  const failedChecks = [];
  if (!maintenanceRead) failedChecks.push("MAINTENANCE_FLAG_CHECK_MISSING");
  if (!maintenanceResponse) failedChecks.push("MAINTENANCE_503_RESPONSE_MISSING");
  if (!requestScope) failedChecks.push("MAIN_API_SCOPE_MISSING");
  if (syntaxDiagnostics.length) failedChecks.push("SOURCE_SYNTAX_INVALID");
  return { implemented: failedChecks.length === 0, maintenanceRead, enabledCheck, maintenanceResponse, requestScope,
    syntaxValid: syntaxDiagnostics.length === 0, syntaxDiagnostics, failedChecks };
}

function extractVersionMainModule(version) {
  const mainModule = version?.main_module;
  if (typeof mainModule !== "string" || !mainModule) return { source: null, mainModule: null, reason: "ACTIVE_VERSION_MAIN_MODULE_MISSING" };
  const matches = Array.isArray(version?.modules) ? version.modules.filter(module => module?.name === mainModule) : [];
  if (matches.length !== 1) return { source: null, mainModule, reason: "ACTIVE_VERSION_MAIN_MODULE_CONTENT_MISSING" };
  const mainPart = matches[0], contentType = String(mainPart.content_type || "").split(";")[0].trim().toLowerCase();
  if (!/^(application|text)\/(javascript|ecmascript)(\+module)?$/.test(contentType))
    return { source: null, mainModule, reason: "ACTIVE_VERSION_MAIN_MODULE_NOT_JAVASCRIPT" };
  const encoded = mainPart.content_base64;
  if (typeof encoded !== "string" || !encoded || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
    return { source: null, mainModule, reason: "ACTIVE_VERSION_MAIN_MODULE_ENCODING_INVALID" };
  try { return { source: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(encoded, "base64")), mainModule, reason: null }; }
  catch { return { source: null, mainModule, reason: "ACTIVE_VERSION_MAIN_MODULE_ENCODING_INVALID" }; }
}

function normalizeTarget(value) {
  try {
    const url = new URL(value);
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
  } catch { return null; }
}

async function probeTurso({ url, token, clientFactory, now }) {
  if (!url || !token) return { connected: false, reason: "CREDENTIALS_UNAVAILABLE", latencyMs: null };
  let client;
  const started = now();
  try {
    client = clientFactory({ url, authToken: token });
    const result = await client.execute("SELECT 1 AS probe");
    if (result.rows?.length !== 1 || Number(result.rows[0]?.probe) !== 1)
      return { connected: false, reason: "INVALID_PROBE_RESPONSE", latencyMs: null };
    return { connected: true, query: "SELECT 1", rowsReturned: 1, latencyMs: Number((now() - started).toFixed(1)) };
  } catch {
    return { connected: false, reason: "AUTH_OR_CONNECTIVITY_FAILED", latencyMs: null };
  } finally {
    try { await client?.close(); } catch {}
  }
}

function summarizeCloudflareBudget(report, expectedRows) {
  if (!report || typeof report !== "object") return { available: false, allowed: false, reason: "REPORT_UNAVAILABLE" };
  const d1 = report.d1 || {}, workers = report.workers || {};
  const runRowsRead = Number(d1.policy?.runRowsRead ?? report.limits?.policy?.d1?.runRowsRead);
  const readHeadroom = Number(d1.readHeadroom);
  const storageBytes = d1.storage?.totalBytes;
  return { available: true, allowed: report.safeToStart === true,
    reason: report.safeToStart === true ? null : d1.reason || workers.budget?.reason || "PROVIDER_PREFLIGHT_DENIED",
    safeToStart: report.safeToStart === true,
    d1RowsRead: Number.isSafeInteger(d1.rowsRead) ? d1.rowsRead : null,
    d1RowsWritten: Number.isSafeInteger(d1.rowsWritten) ? d1.rowsWritten : null,
    d1MetricAgeMs: Number.isFinite(d1.activityAgeMs) ? d1.activityAgeMs : null,
    d1QueryCompletedAt: d1.queryCompletedAt || null,
    d1IngestionFreshness: d1.ingestionFreshness || null,
    d1RunRowsRead: Number.isSafeInteger(runRowsRead) ? runRowsRead : null,
    d1ProjectedRowsRead: Number.isSafeInteger(d1.projectedRead) ? d1.projectedRead : null,
    d1ReadHeadroom: Number.isSafeInteger(readHeadroom) ? readHeadroom : null,
    d1WriteHeadroom: Number.isSafeInteger(d1.writeHeadroom) ? d1.writeHeadroom : null,
    d1UnobservedIntervals: Number.isSafeInteger(d1.unobservedIntervals) ? d1.unobservedIntervals : null,
    d1GapReserveRowsRead: Number.isSafeInteger(d1.gapReserveRowsRead) ? d1.gapReserveRowsRead : null,
    d1ReadLimit: Number.isSafeInteger(d1.limits?.rowsRead) ? d1.limits.rowsRead : null,
    d1WriteLimit: Number.isSafeInteger(d1.limits?.rowsWritten) ? d1.limits.rowsWritten : null,
    capCovered: Number.isSafeInteger(runRowsRead) && runRowsRead >= expectedRows &&
      Number.isSafeInteger(readHeadroom) && readHeadroom >= expectedRows,
    workersBudgetOk: workers.status === "OK" && workers.budget?.ok === true,
    workersRequests: Number.isSafeInteger(workers.usage?.requests) ? workers.usage.requests : null,
    workersErrors: Number.isSafeInteger(workers.usage?.errors) ? workers.usage.errors : null,
    workersSubrequests: Number.isSafeInteger(workers.usage?.subrequests) ? workers.usage.subrequests : null,
    workersMetricAgeMs: Number.isFinite(workers.metricAgeMs) ? workers.metricAgeMs : null,
    workersProjectedRequests: Number.isSafeInteger(workers.budget?.projectedRequests) ? workers.budget.projectedRequests : null,
    workersRequestHeadroom: Number.isSafeInteger(workers.budget?.requestHeadroom) ? workers.budget.requestHeadroom : null,
    workersRequestLimit: Number.isSafeInteger(workers.budget?.limit) ? workers.budget.limit : null,
    storageStatus: d1.storage?.status || "UNKNOWN",
    analyticsStorageBytes: Number.isSafeInteger(storageBytes) ? storageBytes : null,
    analyticsStorageObservedDate: d1.storage?.observedDate || null,
    accountFreeStorageLimitBytes: Number.isSafeInteger(d1.accountFreeStorageLimitBytes) ? d1.accountFreeStorageLimitBytes : null };
}

function summarizeTursoBudget(report, reservationSetup) {
  if (!report || typeof report !== "object") return { available: false, allowed: false, reason: "REPORT_UNAVAILABLE" };
  const metrics = Array.isArray(report.metrics) ? report.metrics.map(({ name, used, reserved, projectedUsed, limit, projectedPercent }) => ({
    name, used: Number.isSafeInteger(used) ? used : null, reserved: Number.isSafeInteger(reserved) ? reserved : null,
    projectedUsed: Number.isSafeInteger(projectedUsed) ? projectedUsed : null, limit: Number.isSafeInteger(limit) ? limit : null,
    remaining: Number.isSafeInteger(limit) && Number.isSafeInteger(projectedUsed) ? Math.max(0, limit - projectedUsed) : null,
    projectedPercent: Number.isFinite(projectedPercent) ? projectedPercent : null,
  })) : [];
  const metricsComplete = ["rows_read", "rows_written", "storage_bytes", "bytes_synced"].every(name => metrics.some(metric => metric.name === name));
  const underThreshold = metricsComplete && metrics.every(metric => metric.projectedPercent !== null && metric.projectedPercent < Number(report.maxPercent));
  const allowed = report.scope === "organization" && report.organizationBudgetEnforced === true &&
    report.subscription?.freePlanConfirmed === true && report.subscription?.overages === false &&
    underThreshold && reservationSetup === "success";
  return { available: true, allowed, reason: allowed ? null : reservationSetup !== "success" ? "RESERVATION_SETUP_FAILED" :
      !metricsComplete ? "USAGE_METRICS_INCOMPLETE" : report.scope !== "organization" ? "ORGANIZATION_SCOPE_UNAVAILABLE" :
      report.subscription?.freePlanConfirmed !== true ? "FREE_PLAN_UNCONFIRMED" : report.subscription?.overages !== false ? "OVERAGES_NOT_DISABLED" :
      !underThreshold ? "USAGE_LIMIT_REACHED_OR_UNAVAILABLE" : "PROVIDER_PREFLIGHT_DENIED",
    scope: report.scope || "unknown", organizationBudgetEnforced: report.organizationBudgetEnforced === true,
    plan: report.subscription?.plan || "unknown", freePlanConfirmed: report.subscription?.freePlanConfirmed === true,
    overages: typeof report.subscription?.overages === "boolean" ? report.subscription.overages : null,
    billingPeriod: report.billingPeriod || null,
    maxPercent: Number.isFinite(Number(report.maxPercent)) ? Number(report.maxPercent) : null,
    reservationSetup: reservationSetup || "unknown", metrics };
}

export async function checkWorker({ name, account, token, fetcher }) {
  const root = `${API}/accounts/${encodeURIComponent(account)}/workers/scripts/${encodeURIComponent(name)}`;
  const settings = await get(fetcher, `${root}/settings`, token);
  const bindings = settings.payload?.result?.bindings;
  const maintenance = Array.isArray(bindings) ? bindings.find(binding => binding.name === "DOCENTETUC_MAINTENANCE_MODE") : null;
  const deploymentReply = await get(fetcher, `${root}/deployments`, token);
  const deployments = deploymentReply.payload?.result?.deployments;
  const latest = Array.isArray(deployments) ? [...deployments].sort((a, b) => Date.parse(b.created_on || "") - Date.parse(a.created_on || ""))[0] : null;
  const activeVersions = Array.isArray(latest?.versions) ? latest.versions.filter(item => Number(item.percentage) > 0) : [];
  const singleActiveVersion = activeVersions.length === 1 && Number(activeVersions[0]?.percentage) === 100 && Boolean(activeVersions[0]?.version_id);
  let deployedVersion = null, deployedVersionReply = null, source = null;
  let versionMainModule = null, versionContentReason = "ACTIVE_VERSION_CONTENT_UNAVAILABLE";
  if (singleActiveVersion) {
    const versionId = encodeURIComponent(activeVersions[0].version_id);
    deployedVersionReply = await get(fetcher,
      `${API}/accounts/${encodeURIComponent(account)}/workers/workers/${encodeURIComponent(name)}/versions/${versionId}?include=modules`, token);
    deployedVersion = deployedVersionReply.payload?.result;
    if (deployedVersionReply.payload?.success === true && deployedVersion?.id === activeVersions[0].version_id) {
      const main = extractVersionMainModule(deployedVersion);
      source = main.source;
      versionMainModule = main.mainModule;
      versionContentReason = main.reason;
    } else versionContentReason = deployedVersion ? "ACTIVE_VERSION_ID_MISMATCH" : "ACTIVE_VERSION_MODULES_UNAVAILABLE";
  }
  const versionBindings = Array.isArray(deployedVersion?.bindings) ? deployedVersion.bindings : [];
  const deployedMaintenance = versionBindings.find(binding => binding.name === "DOCENTETUC_MAINTENANCE_MODE");
  const deployedMaintenanceEnabled = deployedMaintenance?.type === "plain_text" && deployedMaintenance.text === "true";
  const versionIdMatches = Boolean(singleActiveVersion && deployedVersionReply?.payload?.success === true &&
    deployedVersion?.id === activeVersions[0].version_id);
  const gate = source === null ? { implemented: false, reason: versionContentReason, failedChecks: [versionContentReason],
    syntaxValid: false, syntaxDiagnostics: [] } : detectMaintenanceGate(source, name);
  const failedChecks = [];
  if (!settings.payload?.success || settings.status !== 200) failedChecks.push("SETTINGS_READ_FAILED");
  if (!deploymentReply.payload?.success || deploymentReply.status !== 200) failedChecks.push("DEPLOYMENT_READ_FAILED");
  if (!singleActiveVersion) failedChecks.push("ACTIVE_DEPLOYMENT_NOT_SINGLE_100_PERCENT");
  if (singleActiveVersion && (!deployedVersionReply?.payload?.success || !deployedVersion)) failedChecks.push("ACTIVE_VERSION_MODULES_UNAVAILABLE");
  if (singleActiveVersion && deployedVersion && !versionIdMatches) failedChecks.push("ACTIVE_VERSION_ID_MISMATCH");
  if (singleActiveVersion && deployedVersion && !Array.isArray(deployedVersion.bindings)) failedChecks.push("ACTIVE_VERSION_BINDINGS_UNAVAILABLE");
  if (singleActiveVersion && deployedVersion && source === null) failedChecks.push(versionContentReason);
  if (!maintenance || maintenance.type !== "plain_text" || maintenance.text !== "true") failedChecks.push("SETTINGS_MAINTENANCE_BINDING_NOT_ENABLED");
  if (!deployedMaintenanceEnabled) failedChecks.push("ACTIVE_VERSION_MAINTENANCE_BINDING_NOT_ENABLED");
  failedChecks.push(...gate.failedChecks);
  const uniqueFailedChecks = [...new Set(failedChecks)];
  return { name, settingsReadable: settings.status === 200 && settings.payload?.success === true,
    maintenanceBinding: { present: Boolean(maintenance), enabled: maintenance?.type === "plain_text" && maintenance.text === "true",
      activeVersionPresent: Boolean(deployedMaintenance), activeVersionEnabled: deployedMaintenanceEnabled },
    deploymentReadable: deploymentReply.status === 200 && deploymentReply.payload?.success === true,
    activeVersion: singleActiveVersion ? { id: activeVersions[0].version_id, trafficPercent: Number(activeVersions[0].percentage),
      versionNumber: Number.isSafeInteger(deployedVersion?.number) ? deployedVersion.number : null, mainModule: versionMainModule } : null,
    deploymentVersionVerified: versionIdMatches && source !== null,
    contentReadable: source !== null,
    maintenanceGate: { ...gate, failedChecks: gate.failedChecks || [] },
    failedChecks: uniqueFailedChecks,
    effectiveGateVerified: versionIdMatches && deployedMaintenanceEnabled && gate.implemented === true,
    apiStatus: { settings: settings.status, deployments: deploymentReply.status,
      activeVersionModules: deployedVersionReply?.status ?? null } };
}

async function readReport(path) {
  if (!path) return null;
  try { return JSON.parse(await (await import("node:fs/promises")).readFile(path, "utf8")); } catch { return null; }
}

export async function diagnoseD1Turso({ env = process.env, fetcher = fetch, clientFactory = createClient, now = () => performance.now(), wallClock = Date.now, reportReader = readReport } = {}) {
  if (env.D1_TURSO_DIAGNOSE_MODE !== "true" || env.D1_TURSO_EXECUTE !== "false") fail("DIAGNOSE_READ_ONLY_GUARD_REQUIRED");
  const rowsCap = validCount(env.D1_TURSO_MAX_ROWS), bytesCap = validCount(env.D1_TURSO_MAX_BYTES);
  const limits = { rows: { configured: rowsCap, expected: EXPECTED_MIGRATION_CAPS.rows, matches: rowsCap === EXPECTED_MIGRATION_CAPS.rows },
    bytes: { configured: bytesCap, expected: EXPECTED_MIGRATION_CAPS.bytes, matches: bytesCap === EXPECTED_MIGRATION_CAPS.bytes } };
  const account = env.D1_ACCOUNT_ID, databaseId = env.D1_DATABASE_ID, databaseName = env.D1_DATABASE_NAME;
  const d1Token = env.D1_EXPORT_TOKEN;
  const tokenValidation = d1Token ? await get(fetcher, `${API}/user/tokens/verify`, d1Token) : { status: null, payload: null };
  const tokenActive = tokenValidation.payload?.success === true && tokenValidation.payload?.result?.status === "active";
  const metadataUrl = account && databaseId ? `${API}/accounts/${encodeURIComponent(account)}/d1/database/${encodeURIComponent(databaseId)}?fields=uuid,name,file_size` : null;
  const metadataReply = metadataUrl && d1Token ? await get(fetcher, metadataUrl, d1Token) : { status: null, payload: null };
  const metadata = metadataReply.payload?.result;
  // UUID is the immutable database identity. A configured name is an optional
  // secondary assertion; an unset display-name variable does not negate a
  // successful UUID match, while a configured mismatch still blocks.
  const metadataUuidMatches = metadataReply.payload?.success === true && Boolean(databaseId) && metadata?.uuid === databaseId;
  const metadataNameMatches = databaseName ? metadata?.name === databaseName : null;
  const metadataIdentityMatches = metadataUuidMatches && metadataNameMatches !== false;
  const metadataSize = Number.isSafeInteger(metadata?.file_size) && metadata.file_size >= 0 ? metadata.file_size : null;
  const metadataWithinByteCap = metadataSize !== null && bytesCap !== null ? metadataSize <= bytesCap : null;
  const targetsSeparated = normalizeTarget(env.TURSO_PUBLIC_DATABASE_URL) !== null && normalizeTarget(env.TURSO_PRIVATE_DATABASE_URL) !== null &&
    normalizeTarget(env.TURSO_PUBLIC_DATABASE_URL) !== normalizeTarget(env.TURSO_PRIVATE_DATABASE_URL);
  const [publicTurso, privateTurso] = await Promise.all([
    probeTurso({ url: env.TURSO_PUBLIC_DATABASE_URL, token: env.TURSO_PUBLIC_AUTH_TOKEN, clientFactory, now }),
    probeTurso({ url: env.TURSO_PRIVATE_DATABASE_URL, token: env.TURSO_PRIVATE_AUTH_TOKEN, clientFactory, now }),
  ]);
  const cloudflareBudgetReport = await reportReader(env.CLOUDFLARE_USAGE_REPORT_FILE);
  const tursoBudgetReport = await reportReader(env.TURSO_USAGE_REPORT_FILE);
  const cloudflareBudget = summarizeCloudflareBudget(cloudflareBudgetReport, EXPECTED_MIGRATION_CAPS.rows);
  const tursoBudget = summarizeTursoBudget(tursoBudgetReport, env.TURSO_RESERVATION_SETUP);

  const cfToken = env.CLOUDFLARE_API_TOKEN || d1Token;
  const ghToken = env.GH_TOKEN || env.GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY || "";
  const activeRuns = ghToken && repo === "possee41/docentetuc"
    ? await listD1ActiveWorkflowRuns({ repo, token: ghToken, currentRunId: env.GITHUB_RUN_ID, fetcher })
    : { available: false, reason: "CONFIGURATION_UNAVAILABLE", checkedStatuses: [], activeCount: null, httpStatus: null };
  const writerWorkflowGates = ghToken && repo === "possee41/docentetuc"
    ? await verifyD1WriterWorkflowGates({ repo, defaultBranch: env.GITHUB_DEFAULT_BRANCH, token: ghToken, fetcher })
    : { verified: false, reason: "CONFIGURATION_UNAVAILABLE", checked: 0, missing: [] };
  const otherRuns = activeRuns.available ? activeRuns.activeCount : null;
  const freezeContextValue = env.D1_TURSO_MIGRATION_FREEZE;
  const freezeContextAvailable = freezeContextValue === "true" || freezeContextValue === "false";
  const enabledFlags = null; // The runtime diagnostic no longer reads repository variables via REST.
  const workers = [];
  if (cfToken && account) for (const name of FREEZE_WORKERS) workers.push(await checkWorker({ name, account, token: cfToken, fetcher }));
  const workersSettingsReadable = workers.length === FREEZE_WORKERS.length && workers.every(worker => worker.settingsReadable);
  const workersCodeReadable = workers.length === FREEZE_WORKERS.length && workers.every(worker => worker.contentReadable && worker.deploymentVersionVerified);
  const freezeVerifierPermissions = { githubTokenAvailable: Boolean(ghToken), githubVariablesRead: null,
    githubVariableRestReadRequired: false,
    githubWorkflowRunsRead: activeRuns.available && otherRuns !== null,
    githubWorkflowRunsReason: activeRuns.reason,
    githubWorkflowRunStatusesChecked: activeRuns.checkedStatuses,
    writerWorkflowFreezeGatesVerified: writerWorkflowGates.verified,
    writerWorkflowFreezeGateFilesChecked: writerWorkflowGates.checked,
    writerWorkflowFreezeGateReason: writerWorkflowGates.reason,
    githubWorkflowRunsHttp: activeRuns.httpStatus ?? (activeRuns.available ? 200 : null),
    cloudflareSettingsReadEffective: workersSettingsReadable,
    cloudflareCodeReadEffective: workersCodeReadable,
    cloudflareSettingsAndCodeRead: workersSettingsReadable && workersCodeReadable,
    freezeFlagContextAvailable: freezeContextAvailable,
    freezeFlagContextStatus: freezeContextAvailable ? "available" : "unavailable_or_invalid",
    freezeFlagConfigured: freezeContextAvailable,
    freezeFlagEnabled: freezeContextValue === "true",
    enabledAutomationFlags: enabledFlags, otherActiveRuns: otherRuns };
  const d1ChecksOk = tokenActive && metadataIdentityMatches && metadataSize !== null && metadataWithinByteCap === true;
  const readBudgetOk = cloudflareBudget.available && cloudflareBudget.allowed && cloudflareBudget.capCovered;
  const workersCodeOk = workers.length === FREEZE_WORKERS.length && workers.every(worker => worker.effectiveGateVerified);
  const githubPermissionOk = freezeVerifierPermissions.githubTokenAvailable && freezeVerifierPermissions.githubWorkflowRunsRead;
  const cloudflarePermissionOk = workersSettingsReadable;
  const ready = limits.rows.matches && limits.bytes.matches && d1ChecksOk && targetsSeparated && publicTurso.connected && privateTurso.connected &&
    readBudgetOk && tursoBudget.allowed && githubPermissionOk && cloudflarePermissionOk && workersCodeOk;
  const report = { schemaVersion: 1, checkedAt: new Date(wallClock()).toISOString(),
    reference: { repository: repo || null, ref: env.GITHUB_REF || null, sha: env.GITHUB_SHA || null, runId: env.GITHUB_RUN_ID || null },
    execution: { mode: "diagnose", execute: false, databaseMutationAttempted: false, sqlIssuedToD1: false, d1ExportStarted: false },
    limits: { ...limits, d1MetadataFileSizeBytes: metadataSize, d1MetadataWithinByteCap: metadataWithinByteCap,
      currentD1RowCountMeasured: false, exportByteCountMeasured: false, enforcedByMigrationExecutor: true },
    d1: { accountConfigured: Boolean(account), databaseIdConfigured: Boolean(databaseId), databaseNameConfigured: Boolean(databaseName),
      exportTokenConfigured: Boolean(d1Token), exportTokenActive: tokenActive, exportTokenVerifyHttp: tokenValidation.status,
      metadataHttp: metadataReply.status, metadataUuidMatches, metadataNameMatches, metadataIdentityMatches, fileSizeBytes: metadataSize },
    destinations: { separated: targetsSeparated,
      public: { endpointConfigured: Boolean(env.TURSO_PUBLIC_DATABASE_URL), tokenConfigured: Boolean(env.TURSO_PUBLIC_AUTH_TOKEN),
        connected: publicTurso.connected, query: publicTurso.query || null, rowsReturned: publicTurso.rowsReturned || null,
        latencyMs: publicTurso.latencyMs, reason: publicTurso.reason || null },
      private: { endpointConfigured: Boolean(env.TURSO_PRIVATE_DATABASE_URL), tokenConfigured: Boolean(env.TURSO_PRIVATE_AUTH_TOKEN),
        connected: privateTurso.connected, query: privateTurso.query || null, rowsReturned: privateTurso.rowsReturned || null,
        latencyMs: privateTurso.latencyMs, reason: privateTurso.reason || null } },
    budgets: { cloudflare: cloudflareBudget, turso: tursoBudget,
      cloudflareWorkflowResult: env.CLOUDFLARE_PREFLIGHT_RESULT || "unknown", tursoWorkflowResult: env.TURSO_PREFLIGHT_RESULT || "unknown" },
    freezeVerifierPermissions: { ...freezeVerifierPermissions, githubReadEffective: githubPermissionOk,
      cloudflareReadEffective: cloudflarePermissionOk, readyToFreeze: githubPermissionOk && cloudflarePermissionOk &&
        freezeVerifierPermissions.freezeFlagEnabled && writerWorkflowGates.verified && activeRuns.available && otherRuns === 0 &&
        workers.every(worker => worker.maintenanceBinding.enabled && worker.maintenanceBinding.activeVersionEnabled && worker.effectiveGateVerified) },
    workers, decision: ready ? "READY_FOR_REVIEW" : "BLOCKED" };
  return report;
}

async function main() {
  const report = await diagnoseD1Turso();
  const outputPath = process.env.D1_TURSO_DIAGNOSTIC_REPORT_FILE;
  if (outputPath) await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (report.decision !== "READY_FOR_REVIEW") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${/^[A-Z0-9_:-]{1,100}$/.test(error?.message || "") ? error.message : "D1_TURSO_DIAGNOSTIC_FAILED"}\n`);
    process.exitCode = 1;
  }
}
