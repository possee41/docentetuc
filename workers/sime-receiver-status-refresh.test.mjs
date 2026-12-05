import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createTursoPublicDatabase } from "./turso-public-owner.mjs";
import { storeSimeBatch } from "./sime-receiver.mjs";

test("SIME actualiza el estado de ciclo de vida aunque el hash del contenido no cambie", async () => {
  const raw = new DatabaseSync(":memory:");
  for (const name of ["0001_public_catalog.sql", "0002_full_public_catalog.sql", "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"])
    raw.exec(readFileSync(new URL(`../turso/migrations/${name}`, import.meta.url), "utf8"));
  const client = {
    async execute({ sql, args = [] }) {
      const statement = raw.prepare(sql);
      if (/^\s*SELECT/i.test(sql)) {
        const rows = statement.all(...args);
        return { rows, rowsRead: rows.length };
      }
      const result = statement.run(...args);
      return { rows: [], rowsAffected: Number(result.changes), rowsWritten: Number(result.changes) };
    },
    close() {},
  };
  const db = createTursoPublicDatabase(client);
  const item = (normalizedStatus, status = "ACTIVE") => ({
    id: "sime:status-1", externalId: "status-1", kind: "vacante", category: "Vacantes", title: "Vacante sintética",
    summary: "", level: "Inicial", area: "Capital", junta: "", location: "Capital", shift: "Mañana", character: "Titular",
    startsAt: null, endsAt: null, status, officialUrl: "https://sime.educaciontuc.gov.ar/9001", metadata: "{}",
    contentHash: "a".repeat(64), sourceUpdatedAt: null, sourcePublishedAt: null, registrationOpenAt: null,
    registrationCloseAt: null, expiresAt: null, normalizedStatus,
  });

  try {
    assert.equal((await storeSimeBatch(db, [item("ACTIVE")])).created, 1);
    assert.equal((await storeSimeBatch(db, [item("ACTIVE")])).unchanged, 1);

    const expired = await storeSimeBatch(db, [item("EXPIRED")]);
    assert.equal(expired.updated, 1);
    assert.equal(expired.rowsWritten, 1);
    assert.equal(raw.prepare("SELECT normalized_status,content_hash FROM publications WHERE id='sime:status-1'").get().normalized_status, "EXPIRED");

    const closed = await storeSimeBatch(db, [item("CLOSED", "CLOSED")]);
    assert.equal(closed.updated, 1);
    const row = raw.prepare("SELECT status,source_status,normalized_status FROM publications WHERE id='sime:status-1'").get();
    assert.deepEqual([row.status, row.source_status, row.normalized_status], ["CLOSED", "CLOSED", "CLOSED"]);
  } finally {
    raw.close();
  }
});
