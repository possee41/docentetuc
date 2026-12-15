import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  isCurrentPublicTraining, isPublicTrainingRecord, TRAINING_PUBLICATION_ELIGIBILITY_SQL,
} from "./training-publication.ts";

const future = { entity: "commission", trainingId: "10", commissionId: "20", dateStatus: "confirmed",
  preinscripcionFechaConfirmada: true, registrationOpensAt: "2099-01-01T12:00:00.000Z", registrationClosesAt: "2099-02-01T12:00:00.000Z" };

function item(overrides: Record<string, unknown> = {}) {
  return { id: "fdci:commission:20", kind: "capacitacion", source: "Capacitación Docente",
    official_url: "https://capacitaciondocente.educaciontuc.gov.ar/capacitaciones/t/s/20",
    metadata: JSON.stringify(future), source_status: "próximamente", normalized_status: "UPCOMING",
    removed_at: null, ...overrides } as Parameters<typeof isPublicTrainingRecord>[0];
}

test("criterios públicos: FDCI solo apertura futura confirmada; fuente canónica, HTTPS y sin tombstones", () => {
  const now = new Date("2026-12-15T12:00:00.000Z");
  assert.equal(isCurrentPublicTraining(item(), now), true);
  assert.equal(isPublicTrainingRecord(item(), now), true);
  assert.equal(isCurrentPublicTraining(item({ metadata: JSON.stringify({ ...future, registrationOpensAt: "2020-01-01T12:00:00.000Z" }) }), now), false);
  assert.equal(isCurrentPublicTraining(item({ metadata: JSON.stringify({ ...future, dateStatus: "tentative" }) }), now), false);
  assert.equal(isCurrentPublicTraining(item({ metadata: JSON.stringify({ ...future, entity: "course" }) }), now), false);
  assert.equal(isCurrentPublicTraining(item({ removed_at: "2026-12-14T00:00:00Z" }), now), false);
  assert.equal(isCurrentPublicTraining(item({ normalized_status: "REMOVED_FROM_SOURCE" }), now), false);
  assert.equal(isCurrentPublicTraining(item({ metadata: JSON.stringify({ ...future, preview: true }) }), now), false);
  assert.equal(isCurrentPublicTraining(item({ metadata: JSON.stringify({ ...future, catalogOnly: true }) }), now), false);
  assert.equal(isCurrentPublicTraining(item({ id: "fdci:commission:980000001" }), now), false);
  assert.equal(isCurrentPublicTraining(item({ official_url: "http://capacitaciondocente.educaciontuc.gov.ar/x" }), now), false);
  assert.equal(isCurrentPublicTraining(item({ source: "Otra fuente" }), now), false);
  const infod = { id: "infd:1", kind: "capacitacion", source: "INFoD / AulaS-TIC", official_url: "https://red.infd.edu.ar/curso/", metadata: "{}", removed_at: null };
  assert.equal(isCurrentPublicTraining(infod, now), true);
});

test("condición SQL excluye retirados, sintéticos, preview/catalogOnly y FDCI no vigente; conserva históricos válidos", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE publications (id TEXT PRIMARY KEY, kind TEXT, source TEXT, official_url TEXT,
      metadata TEXT, source_status TEXT, normalized_status TEXT, removed_at TEXT)`);
    const insert = db.prepare("INSERT INTO publications VALUES (?,?,?,?,?,?,?,?)");
    const add = (id: string, source: string, metadata: unknown, extra: Record<string, string | null> = {}) =>
      insert.run(id, "capacitacion", source, extra.official_url ?? "https://official.example/curso",
        typeof metadata === "string" ? metadata : JSON.stringify(metadata), extra.source_status ?? "vigente",
        extra.normalized_status ?? "ACTIVE", extra.removed_at ?? null);
    add("fdci:commission:20", "Capacitación Docente", future);
    add("fdci:commission:21", "Capacitación Docente", { ...future, registrationOpensAt: "2020-01-01T12:00:00.000Z", registrationClosesAt: "2020-02-01T12:00:00.000Z" });
    add("fdci:commission:22", "Capacitación Docente", { ...future, dateStatus: "tentative" });
    add("fdci:commission:980000001", "Capacitación Docente", future);
    add("infd:valid", "INFoD / AulaS-TIC", {});
    add("infd:preview", "INFoD / AulaS-TIC", { preview: true });
    add("infd:catalog", "INFoD / AulaS-TIC", { catalogOnly: true });
    add("infd:removed", "INFoD / AulaS-TIC", {}, { removed_at: "2026-12-14T00:00:00Z", normalized_status: "REMOVED_FROM_SOURCE" });
    add("cenet:gone", "CeNET / INET", {}, { source_status: "desaparecida del origen", normalized_status: "REMOVED_FROM_SOURCE" });
    add("cenet:http", "CeNET / INET", {}, { official_url: "http://cenet.inet.edu.ar/curso" });
    add("infd:closed-history", "INFoD / AulaS-TIC", {}, { normalized_status: "CLOSED", source_status: "cerrada" });
    const rows = (db.prepare(`SELECT id FROM publications WHERE kind='capacitacion' AND ${TRAINING_PUBLICATION_ELIGIBILITY_SQL} ORDER BY id`).all() as { id: string }[]).map(row => row.id);
    assert.deepEqual(rows, ["fdci:commission:20", "infd:closed-history", "infd:valid"]);
  } finally { db.close(); }
});
