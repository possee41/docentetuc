import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { auditD1SqlExport, D1_TABLE_GROUPS, D1_TRIGGER_NAMES } from "./audit-d1-sql-export.mjs";

test("el inventario cubre todas las tablas declaradas en las migraciones versionadas", async () => {
  const known = new Set(Object.values(D1_TABLE_GROUPS).flat());
  const knownTriggers = new Set(D1_TRIGGER_NAMES);
  const files = ["migrations", "drizzle"];
  for (const folder of files) {
    for (const name of await readdir(folder)) {
      if (!name.endsWith(".sql")) continue;
      const sql = await readFile(join(folder, name), "utf8");
      for (const match of sql.matchAll(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+["`]?([A-Za-z_][A-Za-z_0-9]*)/gi)) {
        assert.equal(known.has(match[1]), true, `${folder}/${name} declares an unclassified table: ${match[1]}`);
      }
      for (const match of sql.matchAll(/CREATE\s+TRIGGER(?:\s+IF\s+NOT\s+EXISTS)?\s+([A-Za-z_][A-Za-z_0-9]*)/gi)) {
        assert.equal(knownTriggers.has(match[1]), true, `${folder}/${name} declares an unclassified trigger: ${match[1]}`);
      }
    }
  }
});

test("audita un dump sintético sin emitir valores privados", () => {
  const report = auditD1SqlExport(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE "user" (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL);
    CREATE TABLE "session" (id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES "user"(id));
    CREATE TABLE publications (id TEXT PRIMARY KEY, title TEXT NOT NULL);
    INSERT INTO "user" VALUES ('user-synthetic', 'private@example.invalid');
    INSERT INTO "session" VALUES ('session-synthetic', 'user-synthetic');
    INSERT INTO publications VALUES ('publication-1', 'synthetic public title');
    CREATE INDEX session_userId_idx ON "session"(userId);
  `);
  const serialized = JSON.stringify(report);
  assert.equal(report.readyForReview, true);
  assert.equal(report.tableCount, 3);
  assert.equal(report.rowCount, 3);
  assert.equal(report.indexCount, 1);
  assert.equal(report.dataCopied, false);
  assert.equal(report.tables.find((table) => table.name === "user").domain, "identity");
  assert.equal(report.tables.find((table) => table.name === "publications").domain, "public_and_mixed_catalogs");
  assert.equal(serialized.includes("private@example.invalid"), false);
  assert.equal(serialized.includes("synthetic public title"), false);
});

test("rechaza tablas nuevas no inventariadas y las devuelve solo por nombre", () => {
  const report = auditD1SqlExport("CREATE TABLE newly_added_private_table (secret TEXT); INSERT INTO newly_added_private_table VALUES ('hidden');");
  assert.equal(report.readyForReview, false);
  assert.deepEqual(report.unknownTables, ["newly_added_private_table"]);
  assert.equal(JSON.stringify(report).includes("hidden"), false);
});

test("no declara listo un dump con triggers desconocidos o vistas", () => {
  const report = auditD1SqlExport(`
    CREATE TABLE publications (id TEXT PRIMARY KEY);
    CREATE TRIGGER unexpected_trigger AFTER INSERT ON publications BEGIN SELECT 1; END;
    CREATE VIEW unexpected_view AS SELECT id FROM publications;
  `);
  assert.equal(report.readyForReview, false);
  assert.deepEqual(report.unknownTriggers, ["unexpected_trigger"]);
  assert.deepEqual(report.viewNames, ["unexpected_view"]);
});

test("no permite considerar íntegro un dump con referencias rotas", () => {
  const report = auditD1SqlExport(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE "user" (id TEXT PRIMARY KEY);
    CREATE TABLE "session" (id TEXT PRIMARY KEY, userId TEXT REFERENCES "user"(id));
    INSERT INTO "session" VALUES ('s1', 'missing-user');
  `);
  assert.equal(report.foreignKeyViolations, 1);
  assert.equal(report.readyForReview, false);
});

test("no admite SQL malformado", () => {
  assert.throws(() => auditD1SqlExport("CREATE TABLE broken ("));
});
