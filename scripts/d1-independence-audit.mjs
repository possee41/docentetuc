import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const sourceExtensions = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];
const d1Runtime = /(?:from\s*["']@\/db(?:\/d1)?["']|\bgetD1\s*\(|\bgetDb\s*\(|\benv\.DB\b|\bbindings\.DB\b|\bdatabase\s*:\s*bindings\.DB\b)/;
const routePattern = /(?:^|\/)route\.tsx?$/;
const directD1Access = /(?:\bgetD1\s*\(\s*\)|\bgetDb\s*\(\s*\)|\b(?:env|bindings)\.DB\b)/;
const backendSelectorUse = /\b(?:getPrivateD1|privateDatabaseFor|getPublicReadDatabase|juntasPublicApi)\s*\(/;
const backendAdapterModules = new Set([
  "db/d1.ts", "db/index.ts", "lib/auth-factory.ts", "lib/current-user.ts", "lib/private-database-factory.ts",
  "lib/public-app.ts", "lib/turso-public-catalog.ts", "lib/juntas-public-api.ts", "lib/community-route.ts",
]);
// Explicit allowlist for reviewed routes whose module closure has no database
// runtime dependency. /api/weather only calls public METAR/Open-Meteo endpoints
// and reads its own in-memory memo; it imports no DB, auth or private modules.
const reviewedDatabaseIndependentRoutes = new Set([
  "app/api/weather/route.ts",
]);

function filesUnder(directory) {
  const absolute = resolve(root, directory);
  if (!statSafe(absolute)) return [];
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const path = join(absolute, entry.name);
    if (entry.isDirectory()) return filesUnder(relative(root, path));
    return sourceExtensions.includes(extname(entry.name)) ? [path] : [];
  });
}

function statSafe(path) { try { return statSync(path).isDirectory(); } catch { return false; } }
function fileSafe(path) { try { return statSync(path).isFile(); } catch { return false; } }
function rel(path) { return relative(root, path).replaceAll("\\", "/"); }
function source(path) { try { return readFileSync(path, "utf8"); } catch { return ""; } }

function resolveImport(from, specifier) {
  if (!specifier.startsWith("./") && !specifier.startsWith("../") && !specifier.startsWith("@/")) return null;
  const base = specifier.startsWith("@/") ? resolve(root, specifier.slice(2)) : resolve(dirname(from), specifier);
  const candidates = [base, ...sourceExtensions.map((extension) => `${base}${extension}`), ...sourceExtensions.map((extension) => join(base, `index${extension}`))];
  return candidates.find((candidate) => fileSafe(candidate) && sourceExtensions.includes(extname(candidate))) || null;
}

function imports(text) {
  const result = [];
  const pattern = /(?:\bimport\s+(?:[^"']*?\s+from\s*)?|\bexport\s+(?:[^"']*?\s+from\s*)?|\bimport\s*\()(["'])([^"']+)\1/g;
  for (const match of text.matchAll(pattern)) result.push(match[2]);
  return result;
}

function moduleClosure(entry) {
  const found = new Set();
  const pending = [entry];
  while (pending.length) {
    const file = pending.pop();
    if (!file || found.has(file)) continue;
    found.add(file);
    for (const specifier of imports(source(file))) {
      const target = resolveImport(file, specifier);
      if (target) pending.push(target);
    }
  }
  return [...found];
}

function parseJsonc(file) {
  return JSON.parse(source(file).replace(/^\s*\/\/.*$/gm, "").replace(/,\s*([}\]])/g, "$1"));
}

export function classifyD1Route(routeSource, adapterModules, unreviewedModules = []) {
  if (directD1Access.test(routeSource) || unreviewedModules.length) return "operational-d1-required";
  if (backendSelectorUse.test(routeSource) || adapterModules.length) return "conditional-backend-adapter";
  return "unclassified-d1-path";
}

export function auditD1Independence() {
  const apiRoutes = filesUnder("app/api").filter((file) => routePattern.test(rel(file)));
  const routeInventory = apiRoutes.map((file) => {
    const modules = moduleClosure(file);
    const route = `/${rel(file).replace(/^app\/api\//, "api/").replace(/\/route\.tsx?$/, "")}`;
    return {
      route,
      sourcePath: file,
      databaseDependentModules: modules.filter((module) => d1Runtime.test(source(module))).map(rel).sort(),
    };
  }).sort((a, b) => a.route.localeCompare(b.route));

  const workerConfigs = readdirSync(root).filter((name) => /^wrangler(?:\..+)?\.jsonc?$/.test(name)).map((name) => resolve(root, name));
  const workerBindings = workerConfigs.map((file) => {
    const config = parseJsonc(file);
    return {
      config: rel(file),
      databaseBindings: (config.d1_databases || []).map(({ binding, database_name }) => ({ binding, database_name })),
      crons: config.triggers?.crons || [],
      durableObjects: (config.durable_objects?.bindings || []).map(({ name }) => name),
    };
  }).filter((entry) => entry.databaseBindings.length || entry.crons.length || entry.durableObjects.length).sort((a, b) => a.config.localeCompare(b.config));

  const workflowDirectory = resolve(root, ".github/workflows");
  const workflows = readdirSync(workflowDirectory).filter((name) => /\.ya?ml$/.test(name)).map((name) => resolve(workflowDirectory, name));
  const resourceWorkflows = workflows.filter((file) => /D1|DATABASE_(?:ID|NAME)|wrangler\s+d1|IMPORT_GATEWAY|PUSH_D1_TOKEN/i.test(source(file)))
    .map((file) => ({ path: rel(file), permissions: (source(file).match(/^permissions:\s*([^\r\n]+)/m) || [])[1] || "implicit" })).sort((a, b) => a.path.localeCompare(b.path));

  const hostConfigPath = resolve(root, ".openai/hosting.json");
  const hosting = fileSafe(hostConfigPath) ? JSON.parse(source(hostConfigPath)) : {};
  const independentConfigPath = resolve(root, "wrangler.d1-independent.local.jsonc");
  const independentConfig = fileSafe(independentConfigPath) ? parseJsonc(independentConfigPath) : null;
  const routeClassifications = routeInventory.map((route) => {
    const routeText = source(route.sourcePath);
    const adapterModules = route.databaseDependentModules.filter((module) => backendAdapterModules.has(module));
    const unreviewedModules = route.databaseDependentModules.filter((module) => module !== rel(route.sourcePath)
      && !backendAdapterModules.has(module) && !backendSelectorUse.test(source(resolve(root, module))));
    const baseClassification = classifyD1Route(routeText, adapterModules, unreviewedModules);
    const classification = baseClassification === "unclassified-d1-path"
      && route.databaseDependentModules.length === 0
      && reviewedDatabaseIndependentRoutes.has(rel(route.sourcePath))
      ? "database-independent"
      : baseClassification;
    return { route: route.route, classification, adapterModules, unreviewedModules };
  });
  const scheduledTaskFiles = ["app/api/community/retention/route.ts", "app/api/push/dispatch/route.ts"];
  const scheduledBudgetGuard = scheduledTaskFiles.every((path) => {
    const file = resolve(root, path);
    return fileSafe(file) && source(file).includes("turso-scheduled-budget");
  });
  const scriptFiles = filesUnder("scripts").filter((file) => file !== resolve(root, "scripts/d1-independence-audit.mjs")
    && d1Runtime.test(source(file)));
  const databaseScripts = scriptFiles.filter((file) => !file.endsWith(".test.mjs")).map(rel).sort();
  const historicalTestScripts = scriptFiles.filter((file) => file.endsWith(".test.mjs")).map(rel).sort();
  const importerComponents = filesUnder("scripts").filter((file) => /(?:import|runner|receiver|gateway)/i.test(file.split(/[\\/]/).at(-1))).map(rel).sort();
  const databaseWorkers = filesUnder("workers").filter((file) => d1Runtime.test(source(file))).map(rel).sort();
  const independentBlockers = [];
  if (!independentConfig) independentBlockers.push("INDEPENDENT_LOCAL_CONFIG_MISSING");
  if (independentConfig?.d1_databases?.length) independentBlockers.push("INDEPENDENT_LOCAL_CONFIG_HAS_D1");
  for (const route of routeClassifications) if (!["conditional-backend-adapter", "database-independent"].includes(route.classification))
    independentBlockers.push(`${route.route}:UNCLASSIFIED_D1_PATH`);
  if (!scheduledBudgetGuard) independentBlockers.push("SCHEDULED_TURSO_BUDGET_GUARD_MISSING");

  return {
    mode: "audit-only; no production access",
    hostingDatabaseBinding: hosting.d1 ?? null,
    independentRuntimeConfig: independentConfig ? {
      path: rel(independentConfigPath), databaseBindings: independentConfig.d1_databases || [], crons: independentConfig.triggers?.crons || [],
      authBackend: independentConfig.vars?.AUTH_DATABASE_BACKEND || null,
      publicBackend: independentConfig.vars?.PUBLIC_APP_BACKEND || null,
    } : null,
    routes: routeInventory.map((route) => ({ route: route.route, databaseDependentModules: route.databaseDependentModules })),
    d1DependentRoutes: routeInventory.filter((route) => route.databaseDependentModules.length).map((route) => route.route),
    routeClassifications,
    databaseIndependentRoutes: routeClassifications.filter((route) => route.classification === "database-independent").map((route) => route.route),
    operationalD1Routes: routeClassifications.filter((route) => route.classification === "operational-d1-required").map((route) => route.route),
    unclassifiedD1Routes: routeClassifications.filter((route) => route.classification === "unclassified-d1-path").map((route) => route.route),
    scheduledBudgetGuard,
    workerBindings,
    transitionAndHistoricalD1Bindings: workerBindings,
    resourceWorkflows,
    databaseScripts,
    historicalTestScripts,
    importerComponents,
    databaseWorkers,
    independentBlockers: [...new Set(independentBlockers)].sort(),
  };
}

const report = auditD1Independence();
const strict = process.argv.includes("--assert-independent");
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  console.log(JSON.stringify(report, null, 2));
  if (strict && report.independentBlockers.length) {
    console.error(`D1_INDEPENDENCE_FAILED: ${report.independentBlockers.join(", ")}`);
    process.exitCode = 1;
  }
}
