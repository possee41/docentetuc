import assert from "node:assert/strict";
import test from "node:test";
import { fdciCatalogSummary, isFdciUpcomingOpening } from "./training.ts";

const now = new Date("2026-12-14T12:00:00-03:00");
const item = (metadata: Record<string, unknown>, kind = "capacitacion") => ({ kind, metadata: JSON.stringify(metadata) });

test("FDCI: acepta una apertura futura confirmada", () => {
  assert.equal(isFdciUpcomingOpening(item({
    entity: "commission", trainingId: "1", commissionId: "2",
    registrationOpensAt: "2026-12-20T09:00:00-03:00", registrationClosesAt: "2026-12-22T18:00:00-03:00",
    dateStatus: "confirmed", preinscripcionFechaConfirmada: true,
  }), now), true);
});

test("FDCI: excluye una apertura pasada o vencida", () => {
  assert.equal(isFdciUpcomingOpening(item({
    entity: "commission", trainingId: "1", commissionId: "2",
    registrationOpensAt: "2026-12-01T09:00:00-03:00", registrationClosesAt: "2026-12-03T18:00:00-03:00",
    dateStatus: "confirmed", preinscripcionFechaConfirmada: true,
  }), now), false);
});

test("FDCI: no presenta una fecha tentativa como apertura confirmada", () => {
  assert.equal(isFdciUpcomingOpening(item({
    entity: "commission", trainingId: "1", commissionId: "2",
    registrationOpensAt: "2026-12-20T09:00:00-03:00", dateStatus: "tentative", preinscripcionFechaConfirmada: true,
  }), now), false);
});

test("FDCI: excluye cursos finalizados y registros sin apertura", () => {
  assert.equal(isFdciUpcomingOpening(item({
    entity: "commission", trainingId: "1", commissionId: "2",
    registrationOpensAt: "2026-12-20T09:00:00-03:00", courseEndsAt: "2026-12-01T18:00:00-03:00",
    dateStatus: "confirmed", preinscripcionFechaConfirmada: true,
  }), now), false);
  assert.equal(isFdciUpcomingOpening(item({ entity: "course", trainingId: "1", dateStatus: "unknown" }), now), false);
});

test("FDCI: resume el catálogo manual y muestra cero aperturas cuando sólo quedan cursos vencidos", () => {
  const expired = { kind: "capacitacion", source: "Capacitación Docente", metadata: JSON.stringify({
    entity: "commission", trainingId: "1", commissionId: "6375",
    registrationOpensAt: "2026-10-09T22:00:00-03:00", registrationClosesAt: "2026-10-12T08:00:00-03:00",
    dateStatus: "confirmed", preinscripcionFechaConfirmada: true,
  }) };
  const upcoming = { kind: "capacitacion", source: "CAPACITACIÓN DOCENTE", metadata: item({
    entity: "commission", trainingId: "1", commissionId: "2",
    registrationOpensAt: "2026-12-20T09:00:00-03:00", dateStatus: "confirmed", preinscripcionFechaConfirmada: true,
  }).metadata };
  const other = { kind: "capacitacion", source: "INFoD / AulaS-TIC", metadata: "{}" };
  assert.deepEqual(fdciCatalogSummary([expired, other], now), { total: 1, upcoming: 0 });
  assert.deepEqual(fdciCatalogSummary([expired, upcoming, other], now), { total: 2, upcoming: 1 });
  assert.deepEqual(fdciCatalogSummary([expired, { ...expired, kind: "informacion" }], now), { total: 1, upcoming: 0 });
});
