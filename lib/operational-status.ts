// Operational status summaries for Admin. Reads only fixed public ledger branches
// without credentials and whitelists timestamps, counters and controlled codes.
// Never returns queue rows, titles, metadata, tokens or raw upstream bodies.

export type OperationalCondition = "ok" | "expected_partial" | "external_error" | "internal_error" | "unknown" | "not_applicable";
export type OperationalFailure = {
  code: string | null;
  codes: string[];
  confirmed: boolean;
  at: string | null;
  message: string;
  source: string;
};
export type OperationalStatus = {
  lastAttemptAt: string | null;
  lastAttemptSource: string;
  lastSuccessAt: string | null;
  lastSuccessSource: string;
  pendingCount: number | null;
  pendingLabel: string;
  pendingSource: string;
  condition: OperationalCondition;
  conditionDetail: string;
  lastFailure: OperationalFailure | null;
};
export type OperationalLedgerSource = "sime" | "infd" | "cenet" | "news";
export type OperationalLedgerRun = {
  at: string | null;
  completed: boolean | null;
  code: string | null;
  processed: number | null;
  pending: number | null;
  errorCodes: string[];
};
export type OperationalLedgerSnapshot = {
  source: OperationalLedgerSource;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  pending: number | null;
  collectionComplete: boolean | null;
  lastRun: OperationalLedgerRun | null;
  newsFeedErrorCodes: string[];
};
export type OperationalLedgerMap = Partial<Record<OperationalLedgerSource, OperationalLedgerSnapshot>>;

type Settings = Record<string, string | undefined>;
type JsonObject = Record<string, unknown>;

const LEDGER_TARGETS: Record<OperationalLedgerSource, { branch: string; file: string }> = {
  sime: { branch: "daily-state-production-sime", file: "sime.json" },
  infd: { branch: "daily-state-production-infd", file: "infd.json" },
  cenet: { branch: "daily-state-production-cenet", file: "cenet.json" },
  news: { branch: "daily-state-production-news", file: "news.json" },
};
const LEDGER_ORIGIN = "https://raw.githubusercontent.com/possee41/docentetuc";
const MAX_LEDGER_BYTES = 3_000_000;
const LEDGER_TIMEOUT_MS = 5_000;
const CACHE_SUCCESS_MS = 30_000;
const CACHE_FAILURE_MS = 15_000;
const ledgerCache = new Map<OperationalLedgerSource, { expiresAt: number; value: OperationalLedgerSnapshot | null }>();

export function resetOperationalLedgerCache() { ledgerCache.clear(); }

export const OPERATIONAL_CONDITION_LABELS: Record<OperationalCondition, string> = {
  ok: "Operativa",
  expected_partial: "Parcial esperada",
  external_error: "Error externo",
  internal_error: "Error interno",
  unknown: "No determinado",
  not_applicable: "No aplica",
};

function objectValue(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}
function controlledCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toUpperCase();
  return /^[A-Z0-9_]{2,60}$/.test(normalized) ? normalized : null;
}
function isoValue(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const time = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value.trim().replace(" ", "T")}Z`);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
function countValue(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 10_000_000 ? value : null;
}
function boolValue(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}
function uniqueCodes(values: unknown, max = 20): string[] {
  if (!Array.isArray(values)) return [];
  const codes: string[] = [];
  for (const item of values.slice(0, max)) {
    const code = controlledCode(item);
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}
function maxIso(a: string | null, b: string | null): { value: string | null; fromA: boolean } {
  const ta = a ? Date.parse(a) : Number.NaN, tb = b ? Date.parse(b) : Number.NaN;
  if (Number.isFinite(ta) && (!Number.isFinite(tb) || ta >= tb)) return { value: a, fromA: true };
  if (Number.isFinite(tb)) return { value: b, fromA: false };
  return { value: null, fromA: false };
}

function isoTime(value: string | null): number {
  return value ? Date.parse(value) : Number.NaN;
}

export function parseOperationalLedger(source: OperationalLedgerSource, payload: unknown): OperationalLedgerSnapshot | null {
  const root = objectValue(payload), data = objectValue(root?.data);
  if (!data || data.format !== 1 || data.repository !== "possee41/docentetuc" || data.source !== source) return null;
  let lastRun: OperationalLedgerRun | null = null;
  const run = objectValue(data.lastRun);
  if (run) {
    const runAt = isoValue(run.at) || isoValue(data.lastAttemptAt);
    const maintenance = objectValue(run.maintenance) || objectValue(data.simeMaintenance);
    const maintenanceAt = maintenance
      ? isoValue(maintenance.attemptedAt) || isoValue(maintenance.sourceCheckedAt) || isoValue(maintenance.at)
      : null;
    // Maintenance error lists can belong to a previous run when the current
    // attempt failed before receiver mode started. Attribute them only when
    // their timestamp is not older than the last recorded run.
    const maintenanceMatchesRun = Boolean(maintenance) && (
      !maintenanceAt || !runAt || isoTime(maintenanceAt) >= isoTime(runAt)
    );
    const errorCodes = new Set<string>();
    for (const list of [run.boardErrors, run.deferredErrors, maintenanceMatchesRun ? maintenance?.boardErrors : null, maintenanceMatchesRun ? maintenance?.deferredErrors : null]) {
      if (!Array.isArray(list)) continue;
      for (const entry of list.slice(0, 20)) {
        const item = objectValue(entry);
        const code = controlledCode(typeof entry === "string" ? entry : item?.code);
        if (code) errorCodes.add(code);
      }
    }
    for (const code of uniqueCodes(run.codes)) errorCodes.add(code);
    lastRun = {
      at: runAt,
      completed: boolValue(run.completed),
      code: controlledCode(run.code),
      processed: countValue(run.processed),
      pending: countValue(run.pending),
      errorCodes: [...errorCodes].slice(0, 20),
    };
  }
  const newsFeedErrorCodes: string[] = [];
  const feeds = objectValue(data.newsFeeds);
  if (feeds) {
    for (const value of Object.values(feeds).slice(0, 20)) {
      const feed = objectValue(value);
      if (!feed) continue;
      if (String(feed.status || "").toUpperCase() === "OK") continue;
      const code = normalizeNewsErrorCode(feed.errorType);
      if (!newsFeedErrorCodes.includes(code)) newsFeedErrorCodes.push(code);
    }
  }
  return {
    source,
    lastAttemptAt: isoValue(data.lastAttemptAt),
    lastSuccessAt: isoValue(data.lastSuccessAt),
    pending: countValue(data.pending),
    collectionComplete: boolValue(data.newsCollectionComplete),
    lastRun,
    newsFeedErrorCodes: newsFeedErrorCodes.slice(0, 20),
  };
}

const EXTERNAL_CODES = new Set([
  "DNS_ERROR", "NETWORK_ERROR", "TIMEOUT", "HTTP_ERROR", "REDIRECT_ERROR", "HTML_RESPONSE", "EMPTY_RESPONSE",
  "PARSE_ERROR", "SCHEMA_ERROR", "FORMAT_CHANGED", "TLS", "TLS_ERROR", "CONTENT", "CONTENT_ERROR",
  "HTTP", "NETWORK", "DNS", "HTML", "EMPTY", "SCHEMA", "PARSE", "FORMAT", "FEED_ERROR",
  "SIME_DEFERRED_READ_FAILED", "SIME_DEFERRED_NOT_VERIFIABLE", "SIME_PARTIAL_SOURCE", "SIME_SOURCE_UNAVAILABLE",
  "JUNTAS_GATEWAY_UNAVAILABLE", "SOURCE_UNAVAILABLE", "UPSTREAM_ERROR",
]);
const EXPECTED_CODES = new Set(["SIME_DAILY_LIMIT_REACHED"]);
const GENERIC_PARTIAL_CODES = new Set(["DAILY_SYNC_INCOMPLETE", "DAILY_SOURCE_INCOMPLETE"]);
const SUCCESS_CODES = new Set(["OK", "SUCCESS", "COMPLETE", "COMPLETED"]);
const INTERNAL_PATTERNS = [
  /^DAILY_(?:STATE|RUNTIME|EVENT|RECEIVER|LEASE|GATE|EXECUTION|TRANSITION|HALTED|BUSY|RECOVERY|SCHEDULE|OPTIONS|SOURCE_UNSUPPORTED|DAILY_FAILED)/,
  /^SIME_(?:RECEIVER|SOURCE_IDENTITY|DEFERRED_IDENTITY|DEFERRED_CACHE|DEFERRED_NOT_CONFIRMED|DAILY|MAINTENANCE|IMPORT|CANCELLED|RESULT|TARGET)/,
  /^LEDGER_/, /^AUTH_/, /^CONFIG_/, /^GATE_/, /^STATE_/, /^WORKFLOW_/, /^RUNTIME_/,
];

export function isExternalOperationalCode(code: string): boolean {
  const value = code.trim().toUpperCase();
  if (EXTERNAL_CODES.has(value)) return true;
  if (/^HTTP_(?:5\d\d|429)$/.test(value)) return true;
  return /^(?:SIME_DEFERRED_READ_|SIME_SOURCE_NETWORK|NETWORK_|DNS_|TLS_|UPSTREAM_|SCHEMA_|PARSE_|FORMAT_)/.test(value);
}

export function normalizeNewsErrorCode(value: unknown): string {
  const code = controlledCode(value);
  return code && isExternalOperationalCode(code) ? code : "FEED_ERROR";
}

function isInternalOperationalCode(code: string): boolean {
  if (isExternalOperationalCode(code)) return false;
  const value = code.trim().toUpperCase();
  return INTERNAL_PATTERNS.some((pattern) => pattern.test(value)) || /^HTTP_4\d\d$/.test(value);
}

export function classifyOperationalCode(codeValue: string): {
  condition: OperationalCondition; confirmed: boolean; code: string | null; codes: string[]; message: string;
} {
  const code = controlledCode(codeValue);
  if (!code) return { condition: "unknown", confirmed: false, code: null, codes: [], message: "No hay un código técnico controlado para la última ejecución." };
  if (isExternalOperationalCode(code)) {
    return { condition: "external_error", confirmed: true, code, codes: [code],
      message: `Fallo externo confirmado con código controlado ${code}.` };
  }
  if (EXPECTED_CODES.has(code)) {
    return { condition: "expected_partial", confirmed: true, code, codes: [code],
      message: `Recorrido parcial acotado con código controlado ${code}.` };
  }
  if (isInternalOperationalCode(code)) {
    return { condition: "internal_error", confirmed: true, code, codes: [code],
      message: `Fallo interno confirmado con código controlado ${code}.` };
  }
  if (GENERIC_PARTIAL_CODES.has(code)) {
    return { condition: "unknown", confirmed: false, code, codes: [code],
      message: `Código genérico de recorrido incompleto (${code}); requiere el detalle de la ejecución para confirmar la causa.` };
  }
  return { condition: "unknown", confirmed: false, code, codes: [code],
    message: `Código técnico no clasificado (${code}); requiere diagnóstico.` };
}

export function classifyOperationalCodes(codes: readonly string[]): {
  condition: OperationalCondition; confirmed: boolean; code: string | null; codes: string[]; message: string;
} {
  const unique = [...new Set(codes.map(controlledCode).filter((code): code is string => Boolean(code)))].slice(0, 20);
  if (!unique.length) return { condition: "unknown", confirmed: false, code: null, codes: [], message: "No hay códigos técnicos controlados." };
  const specific = unique.filter((code) => !EXPECTED_CODES.has(code));
  const chosen = specific.length ? specific : unique;
  const external = chosen.filter(isExternalOperationalCode);
  const internal = chosen.filter(isInternalOperationalCode);
  if (!specific.length && chosen.every((code) => EXPECTED_CODES.has(code))) {
    return { condition: "expected_partial", confirmed: true, code: chosen[0], codes: unique,
      message: `Recorrido parcial acotado con código controlado ${chosen.join(", ")}.` };
  }
  if (internal.length) {
    return { condition: "internal_error", confirmed: true, code: internal[0], codes: unique,
      message: `Fallo interno confirmado (${internal.join(", ")}).` };
  }
  if (external.length && external.length === chosen.length) {
    return { condition: "external_error", confirmed: true, code: external[0], codes: unique,
      message: `Fallo externo confirmado (${external.join(", ")}).` };
  }
  return { condition: "unknown", confirmed: false, code: chosen[0], codes: unique,
    message: `Códigos técnicos no clasificados (${chosen.join(", ")}); requieren diagnóstico.` };
}

export function classifyOperationalLastRun(source: OperationalLedgerSource, run: OperationalLedgerRun | null): {
  condition: OperationalCondition; confirmed: boolean; code: string | null; codes: string[]; message: string;
} | null {
  if (!run) return null;
  if (run.completed === true && (!run.code || SUCCESS_CODES.has(run.code)) && !run.errorCodes.length) return null;
  const genericPartialCode = Boolean(run.code && GENERIC_PARTIAL_CODES.has(run.code));
  const specificCodes = run.errorCodes.filter((code) => !EXPECTED_CODES.has(code) && !GENERIC_PARTIAL_CODES.has(code));
  if (specificCodes.length) {
    const classified = classifyOperationalCodes(specificCodes);
    const prefix = run.code && genericPartialCode ? ` (${run.code})` : "";
    return { ...classified, message: `${classified.message}${prefix}` };
  }
  if (genericPartialCode) {
    if ((run.pending ?? 0) > 0 && (run.processed ?? 0) > 0) {
      return { condition: "expected_partial", confirmed: true, code: run.code, codes: [run.code as string],
        message: `Cobertura parcial acotada por límite diario: ${run.processed} procesadas y ${run.pending} pendientes, sin errores técnicos específicos en el ledger.` };
    }
    if ((run.processed ?? 0) === 0) {
      return { condition: "external_error", confirmed: true, code: run.code, codes: [run.code as string],
        message: `Fallo externo confirmado por lectura incompleta de la fuente (${run.code}): la última ejecución no procesó publicaciones y conservó la cola pendiente.` };
    }
    return { condition: "internal_error", confirmed: false, code: run.code, codes: [run.code as string],
      message: `La ejecución no completó la cobertura (${run.code}); no hay un código técnico específico disponible.` };
  }
  if (run.code) {
    if (SUCCESS_CODES.has(run.code) && run.completed !== false) return null;
    return classifyOperationalCode(run.code);
  }
  if (run.completed === false) {
    if ((run.pending ?? 0) > 0 || (run.processed ?? 0) > 0) {
      return { condition: "expected_partial", confirmed: true, code: null, codes: [],
        message: `La ejecución acotada no completó el recorrido (${run.processed ?? 0} procesadas, ${run.pending ?? 0} pendientes) y no registró errores técnicos específicos.` };
    }
    return { condition: "unknown", confirmed: false, code: null, codes: [],
      message: "La última ejecución no completó el recorrido y no registró un código técnico controlado." };
  }
  return null;
}

export function mergeOperationalTimestamps(
  primary: { attempt: string | null; success: string | null; sourceName: string },
  ledger?: OperationalLedgerSnapshot | null,
) {
  const attempt = maxIso(primary.attempt, ledger?.lastAttemptAt ?? null);
  const success = maxIso(primary.success, ledger?.lastSuccessAt ?? null);
  const ledgerLabel = "Ledger operativo de la automatización (GitHub)";
  return {
    lastAttemptAt: attempt.value,
    lastAttemptSource: attempt.value ? (attempt.fromA ? primary.sourceName : ledgerLabel) : "Sin registro",
    lastSuccessAt: success.value,
    lastSuccessSource: success.value ? (success.fromA ? primary.sourceName : ledgerLabel) : "Sin registro",
  };
}

function tokenLooksConfigured(settings: Settings) {
  const token = (settings.GITHUB_AUTOMATION_TOKEN || "").trim();
  return token.length >= 20 && /^[A-Za-z0-9_.-]+$/.test(token);
}
function ledgersEnabled(settings: Settings) {
  return settings.AUTOMATION_EXECUTION_MODE !== "local_synthetic" && tokenLooksConfigured(settings);
}

export async function fetchOperationalLedgers(settings: Settings, now = new Date(), fetcher: typeof fetch = fetch): Promise<OperationalLedgerMap> {
  if (!ledgersEnabled(settings)) return {};
  const entries = await Promise.all((Object.keys(LEDGER_TARGETS) as OperationalLedgerSource[]).map(async (source) => {
    const cached = ledgerCache.get(source);
    if (cached && cached.expiresAt > now.getTime()) return [source, cached.value] as const;
    let value: OperationalLedgerSnapshot | null = null;
    try {
      const target = LEDGER_TARGETS[source];
      const response = await fetcher(`${LEDGER_ORIGIN}/${target.branch}/${target.file}`, {
        method: "GET", redirect: "manual", signal: AbortSignal.timeout(LEDGER_TIMEOUT_MS),
        headers: { Accept: "application/json", "User-Agent": "DocenteTuc-Admin-Operational-Status" },
      });
      if (response.status !== 200) throw new Error("LEDGER_HTTP");
      const declared = Number(response.headers.get("content-length") || 0);
      if (Number.isFinite(declared) && declared > MAX_LEDGER_BYTES) throw new Error("LEDGER_TOO_LARGE");
      const text = await readBoundedText(response, MAX_LEDGER_BYTES);
      value = parseOperationalLedger(source, JSON.parse(text));
    } catch { value = null; }
    ledgerCache.set(source, { expiresAt: now.getTime() + (value ? CACHE_SUCCESS_MS : CACHE_FAILURE_MS), value });
    return [source, value] as const;
  }));
  const result: OperationalLedgerMap = {};
  for (const [source, value] of entries) if (value) result[source] = value;
  return result;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (!body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error("LEDGER_TOO_LARGE");
    return text;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("LEDGER_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(merged);
}

export function ledgerFailureStatus(
  source: OperationalLedgerSource,
  ledger: OperationalLedgerSnapshot | undefined,
  fallback: { code: string | null; status: string; healthState: string; healthSubtype: string; healthReason: string; lastAttemptAt: string | null; lastSuccessAt: string | null; pendingCount: number | null },
): { condition: OperationalCondition; conditionDetail: string; lastFailure: OperationalFailure | null } {
  const fromRun = classifyOperationalLastRun(source, ledger?.lastRun ?? null);
  if (fromRun) {
    return {
      condition: fromRun.condition,
      conditionDetail: fromRun.message,
      lastFailure: { code: fromRun.code, codes: fromRun.codes, confirmed: fromRun.confirmed,
        at: ledger?.lastRun?.at || ledger?.lastAttemptAt || fallback.lastAttemptAt,
        message: fromRun.message, source: "Ledger operativo de la automatización (GitHub)" },
    };
  }
  if (fallback.code) {
    const classified = classifyOperationalCode(fallback.code);
    if (classified.condition === "expected_partial") {
      return { condition: "expected_partial", conditionDetail: classified.message, lastFailure: null };
    }
    const message = `El estado público informa el código controlado ${classified.code || fallback.code}; la causa técnica requiere confirmación del ledger de ejecución.`;
    return {
      condition: classified.condition,
      conditionDetail: message,
      lastFailure: { code: classified.code, codes: classified.codes, confirmed: false,
        at: fallback.lastAttemptAt, message, source: "Estado público sync_state" },
    };
  }
  if (ledger?.lastAttemptAt && (!ledger.lastSuccessAt || Date.parse(ledger.lastAttemptAt) > Date.parse(ledger.lastSuccessAt))) {
    const message = "El ledger registró un intento posterior al último éxito sin código técnico controlado.";
    return { condition: "unknown", conditionDetail: message,
      lastFailure: { code: null, codes: [], confirmed: false, at: ledger.lastAttemptAt, message, source: "Ledger operativo de la automatización (GitHub)" } };
  }
  if (fallback.healthState === "operational") {
    return { condition: "ok", conditionDetail: "Última ejecución exitosa reciente.", lastFailure: null };
  }
  if (fallback.status.toUpperCase() === "PARTIAL") {
    if (fallback.pendingCount !== null && fallback.pendingCount > 0) {
      return { condition: "expected_partial",
        conditionDetail: `Cobertura parcial acotada con ${fallback.pendingCount} publicaciones pendientes y sin errores técnicos registrados.`,
        lastFailure: null };
    }
    return { condition: "expected_partial", conditionDetail: "Recorrido parcial informado por la fuente sin código técnico registrado.", lastFailure: null };
  }
  return { condition: "unknown", conditionDetail: fallback.healthReason, lastFailure: null };
}
