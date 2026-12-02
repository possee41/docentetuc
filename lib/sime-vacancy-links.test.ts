import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isSimeRegistrationAction, SIME_VACANCY_INSCRIPTION_URL, simeVacancyActionUrl } from "./sime-vacancy-links.ts";

const detailUrl = "https://sime.educaciontuc.gov.ar/Vacantes/Detalle/145185?seleccionado=3&tab=1&accion=-1";

test("las acciones Consultar e Inscribirme usan el destino de inscripción exacto", () => {
  for (const label of ["Consultar vacante en SIME", "Inscribirme en SIME"]) {
    assert.equal(isSimeRegistrationAction(label), true);
    assert.equal(simeVacancyActionUrl(label, detailUrl), "https://sime.educaciontuc.gov.ar:8089/Vacantes/Inscripcion#no-back-button");
    assert.equal(simeVacancyActionUrl(label, detailUrl), SIME_VACANCY_INSCRIPTION_URL);
  }
});

test("el acceso separado Ver detalle oficial conserva el URL específico de la vacante", () => {
  assert.equal(isSimeRegistrationAction("Ver detalle oficial"), false);
  assert.equal(simeVacancyActionUrl("Ver detalle oficial", detailUrl), detailUrl);
});

test("tarjetas y ficha usan el mismo enrutamiento de enlaces SIME", () => {
  const source = readFileSync(new URL("../app/docente-app.tsx", import.meta.url), "utf8");
  assert.match(source, /simeVacancyActionUrl\(actionLabel, item\.official_url\)/u);
  assert.match(source, /simeVacancyActionUrl\(simeLabel, publication\.official_url\)/u);
  assert.match(source, /Ver detalle oficial/u);
});
