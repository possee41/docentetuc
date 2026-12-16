import assert from "node:assert/strict";
import test from "node:test";
import { applySimeDetail, designationFromOpportunity, normalizeSimeVacancy, selectSimeDetails, validSimeDetail } from "./sime-publications.ts";
import { officialLifecycle, officialMetadata } from "./official-publication.ts";
const raw = { id: 1, codigo: "PDVC-20261009-142784", caracter: "SUPLENTE", fechaPublicacionInicio: "09/10/2026 18:00", fechaPublicacionFin: "14/10/2026 18:00", cargos: "[9000306/00] ESC. 172 - MAESTRO DE JARDIN - 116 [TURNO TARDE]", abierto: true };
test("detalle SIME produce acto sin Comunicado y conserva ID de inscripción", () => {
  let item = normalizeSimeVacancy(raw, "Primaria", 1);
  applySimeDetail(item, { fechaDesignacion: "15/10/2026" }, "2026-10-09T12:00:00Z");
  item = normalizeSimeVacancy(raw, "Primaria", 1, item.metadata);
  const act = designationFromOpportunity(item)!;
  assert.equal(item.id, "sime:1");
  assert.equal(act.id, "acto:sime:1");
  assert.equal(act.endsAt, null);
  assert.equal(act.startsAt, null);
  assert.equal(officialMetadata(act)?.facts.designation.value, "2026-10-15");
  assert.deepEqual(officialMetadata(item)?.topics, ["CLASIFICACION_PENDIENTE"]);
});
test("dato provisional sigue siendo acto, no se copia como horario confirmado", () => {
  let item = normalizeSimeVacancy(raw, "Técnica", 3);
  applySimeDetail(item, { fechaDesignacion: "16/10/2026 09:00 a.m.", descripcion: "HORARIO A CONFIRMAR EN COMUNICADOS" }, "2026-10-09");
  item = normalizeSimeVacancy(raw, "Técnica", 3, item.metadata);
  assert.equal(designationFromOpportunity(item)?.startsAt, null);
  assert.equal(officialMetadata(item)?.facts.designation.status, "provisional");
  applySimeDetail(item, null, "2026-10-10");
  assert.equal(officialMetadata(item)?.detailStatus, "STALE");
});
test("detalle no persiste datos del designado y rotación no bloquea registros", () => {
  const item = normalizeSimeVacancy(raw, "Primaria", 1);
  assert.equal(validSimeDetail({ vacante: { fechaDesignacion: 42 } }), false);
  applySimeDetail(item, { fechaDesignacion: "15/10/2026", designado: "NO ALMACENAR" } as never, "2026-10-09");
  assert.equal(item.metadata?.includes("NO ALMACENAR"), false);
  const other = normalizeSimeVacancy({ ...raw, id: 2 }, "Primaria", 1);
  assert.equal(selectSimeDetails([item, other], 1)[0].id, "sime:2");
});
test("SIME espera evidencia, reclasifica sin cambiar ID y mantiene el acto separado", () => {
  const closed = { ...raw, abierto: false };
  let item = normalizeSimeVacancy(closed, "Primaria", 1);
  assert.equal(officialMetadata(item)?.procedure, "unknown");
  assert.deepEqual(officialMetadata(item)?.topics, ["CLASIFICACION_PENDIENTE"]);
  assert.equal(item.category, "Procedimiento pendiente de verificar");
  applySimeDetail(item, { descripcion: "Inscripción online por SIME del 09/10 al 14/10", fechaDesignacion: "15/10/2026" }, "2026-10-09");
  item = normalizeSimeVacancy(closed, "Primaria", 1, item.metadata);
  assert.equal(item.id, "sime:1");
  assert.deepEqual(officialMetadata(item)?.topics, ["INSCRIPCION_SIME"]);
  assert.deepEqual(officialMetadata(designationFromOpportunity(item)!)?.topics, ["ACTO_DESIGNACION"]);
  assert.equal(designationFromOpportunity(item)?.id, "acto:sime:1");
  applySimeDetail(item, { descripcion: "Sin inscripción en SIME. Presentarse directamente en Junta." }, "2026-10-10");
  item = normalizeSimeVacancy({ ...closed, abierto: true }, "Primaria", 1, item.metadata);
  assert.equal(item.id, "sime:1");
  assert.deepEqual(officialMetadata(item)?.topics, ["LLAMADO_ABIERTO"]);
});
test("SIME evalúa vigencia por fechas oficiales exactas y no por el campo abierto", () => {
  const now = new Date("2026-10-21T16:00:00Z");
  const vacancy = { ...raw, fechaPublicacionInicio: "21/10/2026 08:00", fechaPublicacionFin: "23/10/2026 08:00", abierto: false };
  let item = normalizeSimeVacancy(vacancy, "Primaria", 1, undefined, now);
  applySimeDetail(item, { descripcion: "Inscripción online por SIME" }, now.toISOString());
  item = normalizeSimeVacancy(vacancy, "Primaria", 1, item.metadata, now);
  assert.deepEqual(officialMetadata(item)?.topics, ["INSCRIPCION_SIME"]);
  assert.equal(item.status, "vigente");
  assert.equal(officialLifecycle(item, now), "ACTIVE");
  const open = normalizeSimeVacancy({ ...vacancy, abierto: true }, "Primaria", 1, item.metadata, now);
  assert.equal(officialLifecycle(open, now), "ACTIVE");
  const upcoming = normalizeSimeVacancy({ ...vacancy, fechaPublicacionInicio: "22/10/2026 08:00" }, "Primaria", 1, item.metadata, now);
  assert.equal(upcoming.status, "próximamente");
  assert.equal(officialLifecycle(upcoming, now), "UPCOMING");
  // 23/10 08:00 ART = 11:00Z: la vigencia vence en la hora exacta informada.
  assert.equal(officialLifecycle(open, new Date("2026-10-23T10:59:59Z")), "ACTIVE");
  assert.equal(officialLifecycle(open, new Date("2026-10-23T11:00:00Z")), "CLOSED");
  assert.equal(officialLifecycle(open, new Date("2026-10-24T00:00:00Z")), "CLOSED");
});
test("SIME conserva todos los cargos, horas, materias y establecimientos en multi-cargo", () => {
  const cargos = "[9000340/00] INSTITUTO DE ENSEÑANZA SUPERIOR AGUILARES - 2HS. DE DIDACTICA DE LAS CIENCIAS SOCIALES [3 / A # TURNO NOCHE] - 239820, [9000340/00] INSTITUTO DE ENSEÑANZA SUPERIOR AGUILARES - 1HS. DE DIDACTICA DE LAS CIENCIAS SOCIALES [3 / A # TURNO NOCHE] - 426165";
  const vacancy = { id: 146553, codigo: "PDVC-20261210-147498", caracter: "INTERINO", fechaPublicacionInicio: "14/12/2026 16:00",
    fechaPublicacionFin: "16/12/2026 16:00", cargos, abierto: false };
  const now = new Date("2026-12-16T16:08:00Z");
  const item = normalizeSimeVacancy(vacancy, "Superior, Especial y Artística", 4, undefined, now);
  const official = officialMetadata(item)!;
  assert.equal(item.status, "vigente");
  assert.equal(officialLifecycle(item, now), "ACTIVE");
  assert.equal(item.startsAt, "2026-12-14T16:00:00-03:00");
  assert.equal(item.endsAt, "2026-12-16T16:00:00-03:00");
  assert.equal(item.summary.includes("426165"), true);
  assert.equal(official.positions?.length, 2);
  assert.deepEqual(official.positions?.map(p => ({ school: p.school, role: p.role, subject: p.subject, hours: p.hours, shift: p.shift, character: p.character })), [
    { school: "9000340/00", role: "2HS. DE DIDACTICA DE LAS CIENCIAS SOCIALES", subject: "DIDACTICA DE LAS CIENCIAS SOCIALES", hours: "2", shift: "NOCHE", character: "INTERINO" },
    { school: "9000340/00", role: "1HS. DE DIDACTICA DE LAS CIENCIAS SOCIALES", subject: "DIDACTICA DE LAS CIENCIAS SOCIALES", hours: "1", shift: "NOCHE", character: "INTERINO" },
  ]);
  assert.equal(official.scope.school, null);
  // 16:00 ART = 19:00Z: cierre exacto.
  assert.equal(officialLifecycle(item, new Date("2026-12-16T18:59:59Z")), "ACTIVE");
  assert.equal(officialLifecycle(item, new Date("2026-12-16T19:00:00Z")), "CLOSED");
  assert.equal(normalizeSimeVacancy(vacancy, "Superior, Especial y Artística", 4, item.metadata, new Date("2026-12-16T19:00:00Z")).status, "cerrada");
  const supervisor = normalizeSimeVacancy({ id: 146557, codigo: "PDVC-20261211-147502", caracter: "INTERINO",
    fechaPublicacionInicio: "14/12/2026 17:00", fechaPublicacionFin: "16/12/2026 17:00", abierto: false,
    cargos: "[9000000/00] MINISTERIO DE EDUCACION - SUPERVISOR ESCOLAR - 103 [TURNO SIN DATOS] - 8177" }, "Inicial y Primaria", 1, undefined, now);
  assert.equal(officialMetadata(supervisor)?.positions?.[0]?.role, "SUPERVISOR ESCOLAR - 103");
  assert.equal(officialMetadata(supervisor)?.positions?.[0]?.shift, "SIN DATOS");
  assert.equal(supervisor.status, "vigente");
});
