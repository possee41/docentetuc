import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";

const SOURCE_MIGRATIONS = [
  "../drizzle/0000_docentetuc.sql", "../drizzle/0001_training_metadata.sql",
  "../drizzle/0002_reminders_ai.sql", "../drizzle/0003_web_push.sql",
  ...["0002", "0003", "0004", "0005", "0006", "0007", "0008", "0009", "0010", "0011", "0012", "0013", "0014", "0015",
    "0016", "0017", "0018", "0019", "0020", "0026", "0029", "0030", "0031", "0032", "0033", "0034", "0036"].map(name => `../migrations/${name}_${{
      "0002": "designations", "0003": "information_agenda", "0004": "agenda_reminders",
      "0005": "training_match_threshold", "0006": "manual_events", "0007": "manual_event_recurrence",
      "0008": "personal_matching_circuits", "0009": "reliability_lifecycle", "0010": "data_freshness",
      "0011": "board_crawl", "0012": "public_profiles", "0013": "auth_identity",
      "0014": "account_data_identity", "0015": "community", "0016": "community_saved_posts",
      "0017": "installation_credentials", "0018": "community_admin", "0019": "admin_notices",
      "0020": "community_pre_moderation", "0026": "juntas_incremental", "0029": "import_gateway_identity",
      "0030": "manual_internal_notices", "0031": "import_gate_lease", "0032": "fdci_import_checkpoint",
      "0033": "fdci_automation_control", "0034": "fdci_delta_queue", "0036": "news_sync_status",
    }[name]}.sql`),
];

const PRIVATE_TABLES = [
  "user", "session", "account", "verification", "profiles", "public_profiles", "account_installations",
  "installation_credentials", "saved_publications", "notifications", "training_reminders", "ai_rate_limits",
  "push_subscriptions", "push_preferences", "push_deliveries", "push_rate_limits", "designation_tracking",
  "manual_events", "manual_event_push_queue", "community_rules_acceptances", "community_moderators",
  "community_posts", "community_comments", "community_reports", "community_blocks", "community_moderation_events",
  "community_rate_limits", "community_saved_posts", "community_report_reviews", "community_pre_moderation",
  "community_pre_moderation_events", "community_user_restrictions", "community_user_restriction_events",
  "admin_notices", "admin_notice_events", "import_gateway_identity", "import_gate_lease",
  "juntas_import_checkpoint", "juntas_import_applied", "fdci_import_checkpoint", "fdci_automation_control",
  "fdci_delta_state", "fdci_delta_queue", "news_sync_status",
];

async function apply(client: ReturnType<typeof createClient>, files: string[]) {
  for (const file of files) await client.executeMultiple(await readFile(new URL(file, import.meta.url), "utf8"));
}

async function columns(client: ReturnType<typeof createClient>, table: string) {
  const result = await client.execute(`PRAGMA table_info("${table.replaceAll('"', '""')}")`);
  return new Set(result.rows.map(row => String(row.name)));
}

test("esquema privado cubre las columnas de las migraciones D1 locales sin copiar el catálogo público", async () => {
  const source = createClient({ url: "file::memory:" }), privateDb = createClient({ url: "file::memory:" });
  try {
    await apply(source, SOURCE_MIGRATIONS);
    for (const file of ["../turso/private-migrations/0001_auth_identity.sql", "../turso/private-migrations/0002_private_account_data.sql",
      "../turso/private-migrations/0003_private_news_editorial.sql"])
      await apply(privateDb, [file]);
    for (const table of PRIVATE_TABLES) {
      const [sourceColumns, privateColumns] = await Promise.all([columns(source, table), columns(privateDb, table)]);
      assert.ok(sourceColumns.size, `la migración de origen no creó ${table}`);
      assert.deepEqual([...privateColumns].sort(), [...sourceColumns].sort(), `columnas incompatibles en ${table}`);
    }
    const publicTable = await privateDb.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='publications'");
    assert.equal(publicTable.rows.length, 0, "el almacén privado no debe contener el catálogo público");
    const newsTables = await privateDb.execute(`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('news_items','news_sources','news_events')`);
    assert.equal(newsTables.rows.length, 3, "el almacén privado debe tener el flujo editorial, no el catálogo publicado");
  } finally {
    await source.close();
    await privateDb.close();
  }
});
