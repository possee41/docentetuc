import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { D1_WRITER_WORKFLOWS, TURSO_SOURCE_WORKFLOWS, hasD1WriterWorkflowFreezeGate } from "./d1-writer-workflow-gates.mjs";

test("todos los workflows de escritura D1 no migratoria obedecen el freeze global", async () => {
  for (const file of D1_WRITER_WORKFLOWS) {
    const source = await readFile(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
    assert.equal(hasD1WriterWorkflowFreezeGate(source, file), true, `${file} must gate writer job conditions while freeze is active`);
  }
});

test("los workflows Turso activos no dependen del freeze de D1", async () => {
  for (const file of TURSO_SOURCE_WORKFLOWS) {
    const source = await readFile(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
    assert.equal(source.includes("D1_TURSO_MIGRATION_FREEZE"), false, `${file} writes Turso and must keep running with D1 frozen`);
  }
});

test("un comentario o un paso auxiliar no puede acreditar el freeze del job escritor", () => {
  const commented = `jobs:\n  import:\n    if: github.repository == 'possee41/docentetuc' # vars.D1_TURSO_MIGRATION_FREEZE != 'true'\n    steps:\n      - run: echo test`;
  const auxiliaryStep = `jobs:\n  import:\n    if: github.repository == 'possee41/docentetuc'\n    steps:\n      - if: vars.D1_TURSO_MIGRATION_FREEZE != 'true'\n        run: echo test`;
  const stringLiteral = `jobs:\n  import:\n    if: "'vars.D1_TURSO_MIGRATION_FREEZE != 'true'' == 'anything'"\n    steps:\n      - run: echo test`;
  assert.equal(hasD1WriterWorkflowFreezeGate(commented, "fdci-import.yml"), false);
  assert.equal(hasD1WriterWorkflowFreezeGate(auxiliaryStep, "fdci-import.yml"), false);
  assert.equal(hasD1WriterWorkflowFreezeGate(stringLiteral, "fdci-import.yml"), false);
});

test("el workflow de migración recibe freeze explícito sin bloquear su propio Apply autorizado", async () => {
  const source = await readFile(new URL("../.github/workflows/turso-public-catalog-migrate.yml", import.meta.url), "utf8");
  const job = source.slice(source.indexOf("  full-d1-migration:"));
  assert.match(job, /D1_TURSO_MIGRATION_FREEZE:\s*\$\{\{\s*vars\.D1_TURSO_MIGRATION_FREEZE\s*\}\}/);
  assert.doesNotMatch(job.slice(0, job.indexOf("    steps:")), /D1_TURSO_MIGRATION_FREEZE\s*!=\s*'true'/);
});
