import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fact, officialFactLabel } from "./official-publication.ts";

const source = { id: "sime:1", source: "SIME", url: "https://sime.educaciontuc.gov.ar/Vacantes/Detalle/1", excerpt: "" };

test("las etiquetas oficiales muestran hora solo cuando la fuente la informa", () => {
  assert.equal(officialFactLabel(fact("16/12/2026", source)!), "16/12/2026 · horario no informado");
  assert.equal(officialFactLabel(fact("16/12/2026 16:00", source)!), "16/12/2026 · 16:00 hs");
  assert.equal(officialFactLabel({ value: "AV. COLON 451", precision: "text", status: "reported", evidence: [source] }), "AV. COLON 451");
});

test("tarjetas y detalle SIME muestran apertura y cierre con la hora oficial exacta", () => {
  const cargo = readFileSync(new URL("../components/conseguir-cargo.tsx", import.meta.url), "utf8");
  const app = readFileSync(new URL("../app/docente-app.tsx", import.meta.url), "utf8");
  const details = readFileSync(new URL("../components/official-publication-details.tsx", import.meta.url), "utf8");
  assert.match(cargo, /const hasTimePrecision =/);
  assert.match(cargo, /formatExactDate\(open\)/);
  assert.match(cargo, /formatExactDate\(close\)/);
  assert.match(cargo, /formatExactDate\(openDate\(selected\)\)/);
  assert.match(cargo, /formatExactDate\(closeDate\(selected\)\)/);
  assert.doesNotMatch(cargo, /formatDate\(close\)/);
  assert.doesNotMatch(app, /fromNow\(/);
  assert.doesNotMatch(app, /fromNow\(item\.ends_at\)/);
  assert.match(app, /Abre \$\{dateLabel\(item\.starts_at, true\)\} · /);
  assert.match(app, /Cierre informado/);
  assert.match(app, /Apertura de publicación/);
  assert.match(app, /Cierre de publicación/);
  assert.match(app, /dateLabel\(publicationOpen, true\)/);
  assert.match(app, /dateLabel\(publicationClose, true\)/);
  assert.match(details, /officialFactLabel\(value\)/);
});
