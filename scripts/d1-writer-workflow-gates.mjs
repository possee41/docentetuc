const WORKFLOW_JOBS = Object.freeze({
  "cenet-import.yml": ["import"], "comunicados-daily-production.yml": ["preflight"],
  "daily-production-sources.yml": ["sync"], "fdci-gateway-import.yml": ["import"],
  "fdci-import.yml": ["import"], "fdci-static-catalog-pilot.yml": ["synthetic"],
  "infd-import.yml": ["import"], "juntas-import.yml": ["import"],
  "juntas-maintenance-production.yml": ["preflight"], "materialize-notifications.yml": ["materialize"],
  "news-discovery.yml": ["canary", "production"], "notices-reminders.yml": ["reminders"],
  "push-dispatch-external.yml": ["dispatch"], "sime-import.yml": ["import"],
  "turso-news-canary.yml": ["transfer-page"],
});
export const D1_WRITER_WORKFLOW_JOBS = WORKFLOW_JOBS;
export const D1_WRITER_WORKFLOWS = Object.freeze(Object.keys(WORKFLOW_JOBS));
export const ACTIVE_RUN_STATUSES = Object.freeze(["queued", "in_progress", "waiting", "requested", "pending"]);
export const REQUIRED_D1_WRITER_BRANCH_RULES = Object.freeze(["deletion", "non_fast_forward", "pull_request"]);

function jobBlock(source, job) {
  const start = source.search(new RegExp(`^  ${job}:\\s*$`, "m"));
  if (start < 0) return null;
  const rest = source.slice(start);
  const nextJob = rest.slice(1).search(/^  [A-Za-z0-9_-]+:\s*$/m);
  return nextJob < 0 ? rest : rest.slice(0, nextJob + 1);
}

function yamlCommentless(value) {
  let quote = "";
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (quote) {
      if (char === quote && value[index - 1] !== "\\") quote = "";
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "#" && (index === 0 || /\s/.test(value[index - 1]))) return value.slice(0, index);
  }
  return value;
}

function jobCondition(block) {
  const lines = block.split(/\r?\n/);
  const line = lines.findIndex(item => /^    if:\s*/.test(item));
  if (line < 0) return "";
  const first = yamlCommentless(lines[line].replace(/^    if:\s*/, "")).trim();
  if (first && !/^[>|][+-]?$/.test(first)) return first;
  const content = [];
  for (let index = line + 1; index < lines.length; index++) {
    if (/^    [A-Za-z_-][A-Za-z0-9_-]*:/.test(lines[index])) break;
    if (/^      /.test(lines[index])) content.push(yamlCommentless(lines[index].slice(6)).trim());
  }
  return content.join(" ");
}

export function hasD1WriterWorkflowFreezeGate(source, file) {
  const jobs = WORKFLOW_JOBS[file];
  const includesFreezeConjunct = condition => {
    const expression = condition.replace(/\$\{\{|\}\}/g, "").trim();
    return /(?:^|&&|\()\s*vars\.D1_TURSO_MIGRATION_FREEZE\s*!=\s*'true'\s*(?=&&|\)|$)/.test(expression);
  };
  return Boolean(jobs?.length && jobs.every(job =>
    includesFreezeConjunct(jobCondition(jobBlock(String(source || ""), job) || ""))));
}

export async function listD1ActiveWorkflowRuns({ repo, token, currentRunId, fetcher = fetch } = {}) {
  if (repo !== "possee41/docentetuc" || !token) return { available: false, reason: "CONFIGURATION_UNAVAILABLE", checkedStatuses: [], activeCount: null };
  const headers = { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" };
  const checkedStatuses = [], active = new Map();
  for (const status of ACTIVE_RUN_STATUSES) {
    let response, payload;
    try {
      response = await fetcher(`https://api.github.com/repos/${repo}/actions/runs?status=${status}&per_page=100`,
        { method: "GET", headers, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) return { available: false, reason: "WORKFLOW_RUNS_READ_FAILED", checkedStatuses,
        activeCount: null, httpStatus: response.status };
      payload = await response.json();
    } catch {
      return { available: false, reason: "WORKFLOW_RUNS_READ_FAILED", checkedStatuses, activeCount: null, httpStatus: response?.status ?? null };
    }
    const runs = payload?.workflow_runs, total = payload?.total_count;
    if (!Array.isArray(runs) || !Number.isSafeInteger(total) || total < runs.length || total > 100)
      return { available: false, reason: "WORKFLOW_RUNS_INCOMPLETE", checkedStatuses, activeCount: null, httpStatus: response.status };
    checkedStatuses.push(status);
    for (const run of runs) if (String(run.id) !== String(currentRunId)) active.set(String(run.id), run.status || status);
  }
  return { available: true, reason: active.size ? "ACTIVE_WRITER_RUNS" : null, checkedStatuses,
    activeCount: active.size, activeStatuses: [...new Set(active.values())] };
}

export async function verifyD1WriterWorkflowGates({ repo, defaultBranch, token, fetcher = fetch } = {}) {
  if (repo !== "possee41/docentetuc" || !/^[A-Za-z0-9._/-]{1,100}$/.test(defaultBranch || "") ||
      defaultBranch.includes("..") || !token) return { verified: false, reason: "CONFIGURATION_UNAVAILABLE", checked: 0, missing: [] };
  const headers = { Accept: "application/vnd.github.raw+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" };
  const missing = [];
  for (const file of D1_WRITER_WORKFLOWS) {
    let response;
    try {
      response = await fetcher(`https://api.github.com/repos/${repo}/contents/.github/workflows/${file}?ref=${encodeURIComponent(defaultBranch)}`,
        { method: "GET", headers, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) return { verified: false, reason: "WORKFLOW_SOURCE_UNAVAILABLE", checked: missing.length, missing };
      if (!hasD1WriterWorkflowFreezeGate(await response.text(), file)) missing.push(file);
    } catch { return { verified: false, reason: "WORKFLOW_SOURCE_UNAVAILABLE", checked: missing.length, missing }; }
  }
  return { verified: missing.length === 0, reason: missing.length ? "FREEZE_GATE_MISSING" : null,
    checked: D1_WRITER_WORKFLOWS.length, missing };
}

export async function verifyD1WriterBranchProtection({ repo, branches, token, fetcher = fetch } = {}) {
  if (repo !== "possee41/docentetuc" || !token || !Array.isArray(branches) || branches.length !== 2 ||
      branches.some(branch => !/^[A-Za-z0-9._/-]{1,100}$/.test(branch || "") || branch.includes("..")) ||
      new Set(branches).size !== branches.length) {
    return { verified: false, reason: "BRANCH_PROTECTION_CONFIGURATION_UNAVAILABLE", branches: [] };
  }
  const checked = [];
  for (const branch of branches) {
    let response, rules;
    try {
      response = await fetcher(`https://api.github.com/repos/${repo}/rules/branches/${encodeURIComponent(branch)}`,
        { method: "GET", headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28" }, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) return { verified: false, reason: "BRANCH_PROTECTION_READ_FAILED", branches: checked, failedBranch: branch, httpStatus: response.status };
      rules = await response.json();
    } catch { return { verified: false, reason: "BRANCH_PROTECTION_READ_FAILED", branches: checked, failedBranch: branch };
    }
    if (!Array.isArray(rules)) return { verified: false, reason: "BRANCH_PROTECTION_RESPONSE_INVALID", branches: checked, failedBranch: branch };
    const types = new Set(rules.map(rule => rule?.type));
    const pullRequest = rules.find(rule => rule?.type === "pull_request");
    const approvals = Number(pullRequest?.parameters?.required_approving_review_count);
    const required = [...REQUIRED_D1_WRITER_BRANCH_RULES];
    const missing = required.filter(type => !types.has(type));
    if (!Number.isSafeInteger(approvals) || approvals < 1) missing.push("pull_request.required_approving_review_count>=1");
    checked.push({ branch, requiredRules: required, approvals: Number.isSafeInteger(approvals) ? approvals : null });
    if (missing.length) return { verified: false, reason: "BRANCH_PROTECTION_RULE_MISSING", branches: checked, failedBranch: branch, missing };
  }
  return { verified: true, branches: checked };
}
