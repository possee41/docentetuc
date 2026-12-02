import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";

export async function upgradeCatalog({ databaseUrl, authToken }) {
  if (!databaseUrl || !authToken) throw new Error("TURSO_CREDENTIALS_REQUIRED");
  const url = new URL(databaseUrl.replace(/^libsql:/, "https:"));
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash)
    throw new Error("TURSO_DATABASE_URL_INVALID");
  const client = createClient({ url: databaseUrl, authToken });
  try {
    const baseline = await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('publications','sync_state')");
    if (baseline.rows.length !== 2) throw new Error("TURSO_PUBLIC_CATALOG_BASELINE_MISSING");
    for (const filename of ["0002_full_public_catalog.sql", "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"]) {
      const migration = await readFile(new URL(`../turso/migrations/${filename}`, import.meta.url), "utf8");
      for (const sql of migration.split(";").map(part => part.trim()).filter(Boolean)) await client.execute(sql);
    }
    const required = ["news_items","news_sources","juntas_document_revisions","juntas_import_checkpoint","fdci_import_checkpoint_public","turso_catalog_transfer_state"];
    const result = await client.execute({
      sql: `SELECT name FROM sqlite_master WHERE type='table' AND name IN (${required.map(() => "?").join(",")})`,
      args: required,
    });
    const actual = new Set(result.rows.map(row => String(row.name)));
    const missing = required.filter(name => !actual.has(name));
    if (missing.length) throw new Error(`TURSO_PUBLIC_CATALOG_UPGRADE_INCOMPLETE:${missing.join(",")}`);
    return { migratedTables: required.length, migrations: ["0002_full_public_catalog.sql", "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"], additive: true };
  } finally { client.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv.slice(2).includes("--apply")) throw new Error("PASS --apply TO APPLY THE ADDITIVE PUBLIC CATALOG MIGRATION");
  const result = await upgradeCatalog({ databaseUrl: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_INIT_AUTH_TOKEN });
  console.log(JSON.stringify({ ok: true, ...result }));
}
