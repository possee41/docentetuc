// Never log provider messages, SQL, arguments, URLs, or arbitrary error codes.
const applicationCodes = new Set([
  "LOCAL_MIGRATION_APPROVAL_AND_FROZEN_EXPORT_REQUIRED", "LOCAL_EXPORT_SHA256_MISMATCH",
  "LOCAL_EXPORT_PERMISSIONS_OR_SIZE_INVALID", "LOCAL_TURSO_BUDGET_DENIED",
  "LOCAL_TURSO_RESERVATION_DENIED", "FREEZE_DENIED",
  "D1_MIGRATION_PRIVATE_SCHEMA_PARTIAL", "D1_MIGRATION_PRIVATE_SCHEMA_INIT_FAILED",
  "D1_MIGRATION_STATE_CREATE_FAILED", "D1_MIGRATION_LEASE_BUSY",
  "D1_MIGRATION_RECONCILIATION_FAILED", "D1_MIGRATION_TARGET_FOREIGN_KEYS_INVALID",
]);
const providerCodes = new Set([
  "SQLITE_ERROR", "SQLITE_BUSY", "SQLITE_LOCKED", "SQLITE_CONSTRAINT",
  "SQLITE_AUTH", "SQLITE_READONLY", "SQLITE_FULL", "SQLITE_TOOBIG",
  "SQLITE_CONSTRAINT_FOREIGNKEY", "SQLITE_CONSTRAINT_UNIQUE",
  "SERVER_ERROR", "HTTP_ERROR", "NETWORK_ERROR", "FETCH_ERROR",
  "UND_ERR_SOCKET",
  "URL_INVALID", "AUTH_TOKEN_INVALID", "TRANSACTION_CLOSED",
]);
const dynamicApplicationCodes = [
  "D1_EXPORT_TARGET_COLUMN_MISSING", "D1_EXPORT_TARGET_PRIMARY_KEY_MISSING",
  "D1_EXPORT_TARGET_PRIMARY_KEY_MISMATCH", "D1_EXPORT_TARGET_SCHEMA_MISSING",
  "D1_EXPORT_IDENTITY_CONFLICT", "D1_EXPORT_CONCURRENT_CONFLICT",
  "D1_EXPORT_RECONCILIATION_MISMATCH",
];

export class SafeMigrationError extends Error {
  constructor(stage, error) {
    const message = typeof error?.message === "string" ? error.message : "";
    const appCode = applicationCodes.has(message) ? message :
      dynamicApplicationCodes.find(code => message.startsWith(`${code}_`) || message.startsWith(`${code}:`)) || null;
    const providerCode = [error?.code, error?.cause?.code].find(code => providerCodes.has(code)) || null;
    super(appCode || "LOCAL_MIGRATION_FAILED", { cause: error });
    this.stage = stage;
    this.category = appCode ? "application" : providerCode ? "provider" : "unknown";
    this.code = appCode || providerCode || "UNCLASSIFIED";
    this.providerCode = providerCode;
  }
}

export async function migrationStage(stage, action) {
  try { return await action(); }
  catch (error) {
    if (error instanceof SafeMigrationError) throw error;
    throw new SafeMigrationError(stage, error);
  }
}

export function safeMigrationErrorReport(error) {
  const safe = error instanceof SafeMigrationError ? error : new SafeMigrationError("configuration", error);
  return { status: "failed", stage: safe.stage, category: safe.category, code: safe.code, providerCode: safe.providerCode,
    credentialValuesIncluded: false };
}
