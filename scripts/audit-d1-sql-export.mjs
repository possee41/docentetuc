#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const D1_TABLE_GROUPS = {
  identity: ["user", "session", "account", "verification", "account_installations", "profiles", "public_profiles", "installation_credentials"],
  personal: ["saved_publications", "notifications", "training_reminders", "designation_tracking", "manual_events", "manual_event_push_queue", "community_saved_posts", "push_subscriptions", "push_preferences", "push_deliveries", "push_rate_limits"],
  community: ["community_rules_acceptances", "community_moderators", "community_posts", "community_comments", "community_reports", "community_blocks", "community_moderation_events", "community_rate_limits", "community_report_reviews", "community_pre_moderation", "community_pre_moderation_events", "community_user_restrictions", "community_user_restriction_events"],
  public_and_mixed_catalogs: ["publications", "news_items", "news_sources", "public_snapshot_revision", "juntas_document_revisions"],
  editorial_private: ["news_events", "news_automation_control", "news_sync_status"],
  operational: ["sync_state", "ai_rate_limits", "board_crawl_state", "external_publication_events", "external_event_sources", "juntas_import_checkpoint", "juntas_import_applied", "external_notice_cycle", "import_gateway_identity", "import_gate_lease", "fdci_import_checkpoint", "fdci_automation_control", "fdci_delta_state", "fdci_delta_queue", "turso_catalog_transfer_state", "turso_public_catalog_outbox", "admin_notices", "admin_notice_events", "admin_operations"],
};
const TABLE_GROUP = new Map(Object.entries(D1_TABLE_GROUPS).flatMap(([group, tables]) => tables.map((table) => [table, group])));
const INTERNAL_TABLES = new Set(["sqlite_sequence", "sqlite_stat1", "sqlite_stat4", "d1_migrations", "__drizzle_migrations"]);
export const D1_TRIGGER_NAMES = [
  "trg_external_publication_created", "trg_external_publication_updated",
  "trg_turso_public_catalog_insert", "trg_turso_public_catalog_update", "trg_turso_public_catalog_delete",
  "trg_turso_public_news_insert", "trg_turso_public_news_update", "trg_turso_public_news_source_insert",
  "trg_turso_public_news_source_update", "trg_turso_public_news_source_delete", "trg_turso_public_news_delete",
  "trg_turso_public_junta_revision_insert", "trg_turso_public_junta_checkpoint_insert",
  "trg_turso_public_junta_checkpoint_update", "trg_turso_public_junta_checkpoint_delete",
  "trg_turso_public_sync_state_insert", "trg_turso_public_sync_state_update", "trg_turso_public_sync_state_delete",
  "trg_turso_public_fdci_checkpoint_update", "trg_juntas_revision_created", "trg_juntas_revision_previous",
  "trg_juntas_revision_changed", "public_snapshot_pub_insert", "public_snapshot_pub_update",
  "public_snapshot_pub_delete", "public_snapshot_sync_insert", "public_snapshot_sync_update",
  "public_snapshot_sync_delete",
];
const EXPECTED_TRIGGERS = new Set(D1_TRIGGER_NAMES);

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

export function auditD1SqlExport(sql) {
  const db = new DatabaseSync(":memory:");
  try {
    // Match dump-import behavior so the audit can report, rather than hide,
    // broken references in a source export.
    db.exec("PRAGMA foreign_keys=OFF");
    db.exec(sql.replace(/PRAGMA\s+foreign_keys\s*=\s*(?:ON|1)\s*;/gi, "PRAGMA foreign_keys=OFF;"));
    const entries = db.prepare(`SELECT name, sql FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all();
    const unknown = entries.map(({ name }) => name).filter((name) => !TABLE_GROUP.has(name) && !INTERNAL_TABLES.has(name));
    const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all();
    const unknownTriggers = triggers.map(({ name }) => name).filter((name) => !EXPECTED_TRIGGERS.has(name));
    const views = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'view' ORDER BY name").all();
    const virtualTables = entries.filter(({ sql: definition }) => /^\s*CREATE\s+VIRTUAL\s+TABLE/i.test(definition ?? "")).map(({ name }) => name);
    const tables = entries.map(({ name, sql: definition }) => ({
      name,
      domain: TABLE_GROUP.get(name) ?? "migration_metadata",
      rows: Number(db.prepare(`SELECT count(*) AS count FROM "${name.replaceAll('"', '""')}"`).get().count),
      schemaSha256: createHash("sha256").update(definition ?? "").digest("hex"),
    }));
    const foreignKeyViolations = Number(db.prepare("SELECT count(*) AS count FROM pragma_foreign_key_check").get().count);
    const pageCount = Number(db.prepare("PRAGMA page_count").get().page_count);
    const pageSize = Number(db.prepare("PRAGMA page_size").get().page_size);
    const indexes = db.prepare(`SELECT name, tbl_name, sql FROM sqlite_master
      WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all();
    return {
      format: "docentetuc-d1-export-audit-v1",
      tables,
      unknownTables: unknown.sort(),
      tableCount: tables.length,
      indexCount: indexes.length,
      triggerCount: triggers.length,
      triggerNames: triggers.map(({ name }) => name),
      unknownTriggers: unknownTriggers.sort(),
      viewNames: views.map(({ name }) => name),
      virtualTables,
      indexSchemaSha256: createHash("sha256").update(JSON.stringify(indexes)).digest("hex"),
      schemaSha256: createHash("sha256").update(JSON.stringify(tables.map(({ name, schemaSha256 }) => [name, schemaSha256]))).digest("hex"),
      rowCount: tables.reduce((sum, table) => sum + table.rows, 0),
      localSqliteBytes: pageCount * pageSize,
      foreignKeyViolations,
      readyForReview: unknown.length === 0 && unknownTriggers.length === 0 && views.length === 0 && virtualTables.length === 0 && foreignKeyViolations === 0,
      dataCopied: false,
    };
  } finally {
    db.close();
  }
}

async function main() {
  const [flag, input] = process.argv.slice(2);
  if (flag !== "--input" || !input || process.argv.length !== 4) {
    fail("Usage: node scripts/audit-d1-sql-export.mjs --input <local-d1-export.sql>");
    return;
  }
  const path = resolve(input);
  try {
    const [sql, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    const report = auditD1SqlExport(sql);
    report.exportFileBytes = info.size;
    report.exportFileName = path.split(/[\\/]/).at(-1);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.readyForReview) process.exitCode = 2;
  } catch {
    fail("Export audit failed. Input could not be parsed; no row values were emitted.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
