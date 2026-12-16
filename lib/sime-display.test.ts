import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fact, officialFactLabel, officialPositionsLabel } from "./official-publication.ts";
import { normalizeSimeVacancy } from "./sime-publications.ts";

const source = { id: "sime:1", source: "SIME", url: "https://sime.educaciontuc.gov.ar/Vacantes/Detalle/1", excerpt: "" };

test("las etiquetas oficiales muestran hora solo cuando la fuente la informa", () => {
  assert.equal(officialFactLabel(fact("16/12/2026", source)!), "16/12/2026 · horario no informado");
  assert.equal(officialFactLabel(fact("16/12/2026 16:00", source)!), "16/12/2026 · 16:00 hs");
  assert.equal(officialFactLabel({ value: "AV. COLON 451", precision: "text", status: "reported", evidence: [source] }), "AV. COLON 451");
});

test("trámites multi-cargo distinguen cargos y horas cátedra sin duplicar el trámite", () => {
  const cargos = "[9000340/00] INSTITUTO DE ENSEÑANZA SUPERIOR AGUILARES - 2HS. DE DIDACTICA DE LAS CIENCIAS SOCIALES [3 / A # TURNO NOCHE] - 239820, [9000340/00] INSTITUTO DE ENSEÑANZA SUPERIOR AGUILARES - 1HS. DE DIDACTICA DE LAS CIENCIAS SOCIALES [3 / A # TURNO NOCHE] - 426165";
  const multi = normalizeSimeVacancy({ id: 146553, codigo: "PDVC-20261210-147498", caracter: "INTERINO",
    fechaPublicacionInicio: "14/12/2026 16:00", fechaPublicacionFin: "16/12/2026 16:00", cargos, abierto: false }, "Superior, Especial y Artística", 4);
  assert.equal(officialPositionsLabel(multi), "2 cargos · 3 hs cátedra");
  const single = normalizeSimeVacancy({ id: 146557, codigo: "PDVC-20261211-147502", caracter: "INTERINO",
    fechaPublicacionInicio: "14/12/2026 17:00", fechaPublicacionFin: "16/12/2026 17:00", abierto: false,
    cargos: "[9000000/00] MINISTERIO DE EDUCACION - SUPERVISOR ESCOLAR - 103 [TURNO SIN DATOS] - 8177" }, "Inicial y Primaria", 1);
  assert.equal(officialPositionsLabel(single), "1 cargo");
});

test("tarjetas y detalle SIME muestran apertura, cierre y reloj vivo con la hora oficial exacta", () => {
  const cargo = readFileSync(new URL("../components/conseguir-cargo.tsx", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app/docente-app.tsx", import.meta.url), "utf8");
  const details = readFileSync(new URL("../components/official-publication-details.tsx", import.meta.url), "utf8");
  assert.match(cargo, /const hasTimePrecision =/);
  assert.match(cargo, /formatExactDate\(open\)/);
  assert.match(cargo, /formatExactDate\(close\)/);
  assert.match(cargo, /formatExactDate\(openDate\(selected\)\)/);
  assert.match(cargo, /formatExactDate\(closeDate\(selected\)\)/);
  assert.doesNotMatch(cargo, /formatDate\(close\)/);
  assert.doesNotMatch(cargo, /useMemo\(\(\) => new Date\(\), \[\]\)/);
  assert.match(cargo, /setNow\(new Date\(\)\)/);
  assert.match(cargo, /setInterval\(tick, 30_000\)/);
  assert.match(cargo, /officialPositionsLabel/);
  assert.match(cargo, /hourCycle: "h23"/);
  assert.match(app, /hourCycle: "h23"/);
  assert.doesNotMatch(app, /fromNow\(/);
  assert.doesNotMatch(app, /fromNow\(item\.ends_at\)/);
  assert.match(app, /Abre \$\{dateLabel\(item\.starts_at, true\)\} · /);
  assert.match(app, /Cierre informado/);
  assert.match(app, /Apertura de publicación/);
  assert.match(app, /Cierre de publicación/);
  assert.match(app, /dateLabel\(publicationOpen, true\)/);
  assert.match(app, /dateLabel\(publicationClose, true\)/);
  assert.match(app, /officialPositionsLabel/);
  assert.match(details, /officialFactLabel\(value\)/);
});
