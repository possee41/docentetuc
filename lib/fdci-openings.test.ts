import assert from "node:assert/strict";
import test from "node:test";
import { isFdciUpcomingOpening } from "./training.ts";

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
