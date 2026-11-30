type SyncHealthRow = Record<string, unknown>;

const nullableString = (value: unknown) => typeof value === "string" ? value : null;

export function publicSyncHealth(rows: SyncHealthRow[]) {
  return rows.map((row) => ({
    source: String(row.source || ""),
    synced_at: nullableString(row.synced_at),
    last_successful_sync_at: nullableString(row.last_successful_sync_at),
    last_official_query_success_at: nullableString(row.last_official_query_success_at ?? row.last_successful_sync_at),
    last_partial_sync_at: nullableString(row.last_partial_sync_at),
    sync_status: nullableString(row.sync_status),
  }));
}

type SyncHealthDB = { prepare(sql: string): { all(): Promise<unknown> | unknown } };

export async function simeSyncTimestampColumnsAvailable(db: SyncHealthDB) {
  try {
    await db.prepare("SELECT last_official_query_success_at, last_partial_sync_at FROM sync_state LIMIT 0").all();
    return true;
  } catch (error) {
    const message = error instanceof Error ? `${error.message} ${String(error.cause || "")}` : String(error);
    if (/no such column/i.test(message)) return false;
    throw error;
  }
}

export function syncStateUpdateStatement(input: {
  source: string;
  status: string;
  at: string;
  itemCount: number;
  errorMessage: string | null;
  changedCount: number;
  recordsCreated: number;
  recordsUpdated: number;
  recordsRemoved: number;
  recordsExpired: number;
  errorCode: string | null;
  hasSimeTimestampColumns: boolean;
}) {
  const timestampAssignments = input.hasSimeTimestampColumns ? `
      last_official_query_success_at=CASE WHEN source='SIME' AND ? IN ('OK','PARTIAL') THEN ? ELSE last_official_query_success_at END,
      last_partial_sync_at=CASE WHEN source='SIME' AND ?='PARTIAL' THEN ? ELSE last_partial_sync_at END,` : "";
  const bindings: (string | number | null)[] = [input.status, input.at, input.status, input.itemCount, input.status, input.errorMessage, input.status, input.at];
  if (input.hasSimeTimestampColumns) bindings.push(input.status, input.at, input.status, input.at);
  bindings.push(input.status, input.changedCount, input.at, input.recordsCreated, input.recordsUpdated, input.recordsRemoved, input.recordsExpired, input.status, input.errorCode, input.errorMessage, input.source);
  return {
    sql: `UPDATE sync_state SET
      synced_at=CASE WHEN ?='OK' THEN ? ELSE synced_at END,
      item_count=CASE WHEN ? IN ('OK','PARTIAL') THEN ? ELSE item_count END,
      error=CASE WHEN ?='OK' THEN NULL ELSE ? END,
      last_successful_sync_at=CASE WHEN ?='OK' THEN ? ELSE last_successful_sync_at END,${timestampAssignments}
      last_content_change_at=CASE WHEN ?='OK' AND ?>0 THEN ? ELSE last_content_change_at END,
      records_created=?, records_updated=?, records_removed=?, records_expired=?, sync_status=?, error_code=?, error_message=?, parser_version='2'
      WHERE source=?`,
    bindings,
  };
}
