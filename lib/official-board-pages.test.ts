import assert from "node:assert/strict";
import test from "node:test";
import type { Publication } from "./types.ts";
import { readLastUpdatedAt, simeActoFromPublication, simeCallFromPublication, type PublicBoardDb } from "./official-board-pages.ts";

const base: Publication = {
  id: "sime:1", source: "SIME", external_id: "1", kind: "vacante", category: "Procedimiento pendiente de verificar",
  title: "Escuela de prueba", summary: "Documento oficial", level: "Secundaria", area: "", junta: "Secundaria",
  location: "", shift: "", character: "", starts_at: "2026-12-10T09:00:00-03:00", ends_at: "2026-12-15T09:00:00-03:00",
  status: "cerrada", official_url: "https://sime.educaciontuc.gov.ar/Vacantes/Detalle/1", metadata: "{}",
  first_seen_at: "2026-12-10T00:00:00Z", updated_at: "2026-12-10T00:00:00Z", normalized_status: "CLOSED",
};
const withDesignation = (value: string, status = "reported") => JSON.stringify({
  official: { version: 1, entity: "opportunity", junta: "Secundaria", sources: [{ id: "sime:1", source: "SIME",
    url: base.official_url, excerpt: "designación" }], topics: ["LLAMADO_ABIERTO"], procedure: "unknown",
    codes: [], scope: {}, facts: { designation: { value, precision: "datetime", status, evidence: [] } },
    relatedIds: [], issues: [], sourceCategory: "SIME", correction: false, noticeKey: null, textFingerprint: null, sourceRootId: null, section: "", bodyHash: null },
});

test("un acto SIME futuro se deriva de la fecha oficial y no se inventa", () => {
  const act = simeActoFromPublication({ ...base, metadata: withDesignation("2026-12-15T09:00:00-03:00") }, new Date("2026-12-13T12:00:00Z"));
  assert.equal(act?.id, "acto:sime:1");
  assert.equal(act?.category, "Actos de designación");
  assert.equal(act?.starts_at, "2026-12-15T09:00:00-03:00");
  assert.equal(simeActoFromPublication({ ...base, metadata: withDesignation("2026-12-01T09:00:00-03:00") }, new Date("2026-12-13T12:00:00Z")), null);
  assert.equal(simeActoFromPublication({ ...base, metadata: withDesignation("2026-12-15T09:00:00-03:00", "provisional") }, new Date("2026-12-13T12:00:00Z")), null);
});

test("un llamado SIME solo se muestra si su cierre sigue vigente", () => {
  const row = { ...base, category: "Llamado abierto", registration_close_at: "2026-12-15T09:00:00-03:00" };
  assert.equal(simeCallFromPublication(row, new Date("2026-12-13T12:00:00Z"))?.category, "Llamados abiertos");
  assert.equal(simeCallFromPublication({ ...row, registration_close_at: "2026-12-01T09:00:00-03:00", ends_at: "2026-12-01T09:00:00-03:00" }, new Date("2026-12-13T12:00:00Z")), null);
});

test("la fecha de última actualización toma la fuente más reciente", async () => {
  const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [
    { source: "SIME", last_attempt_at: "2026-12-12 19:09:02", last_successful_sync_at: "2026-12-12 19:09:02" },
    { source: "Comunicados", last_attempt_at: "2026-12-12T20:06:15.640Z", last_successful_sync_at: "2026-12-12T19:50:27.654Z" },
  ] }) }) }) };
  assert.equal(await readLastUpdatedAt(db as unknown as PublicBoardDb), "2026-12-12T20:06:15.640Z");
});
