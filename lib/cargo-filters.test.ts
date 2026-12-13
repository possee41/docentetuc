import test from "node:test";
import assert from "node:assert/strict";
import { TUCUMAN_CIRCUITS } from "./circuits.ts";
import { actEstablishmentCircuit, actPlace, matchesCircuitSelection, matchesJuntaSelection, opportunityCircuit, selectedJuntas, selectedProfileCircuits } from "./cargo-filters.ts";

const official = (scope = {}) => JSON.stringify({
  official: {
    version: 1,
    entity: "event",
    topics: ["ACTO_DESIGNACION"],
    procedure: "unknown",
    junta: "Secundaria",
    codes: [],
    sources: [],
    facts: {},
    relatedIds: [],
    scope: { school: null, role: null, subject: null, hours: null, shift: null, character: null, circuit: null, ...scope },
    issues: [],
  },
});

test("official row circuit is preferred and labelled official", () => {
  const item = { id: "sime:1", metadata: official(), circuit: "II", circuit_inference_source: "explicit", source_circuit_raw: "Circuito II" } as never;
  assert.deepEqual(opportunityCircuit(item), { ids: ["II"], source: "official", raw: "Circuito II" });
});

test("official scope circuit is used when the row has none", () => {
  const item = { id: "acto:1", metadata: official({ circuit: "IV" }), circuit: "UNKNOWN" } as never;
  assert.deepEqual(actEstablishmentCircuit(item), { ids: ["IV"], source: "official", raw: "IV" });
});

test("locality is used only as a verifiable inferred fallback", () => {
  const item = { id: "sime:2", title: "ESCUELA - YERBA BUENA - CARGO", metadata: official(), circuit: "UNKNOWN", location: "" } as never;
  const result = opportunityCircuit(item);
  assert.deepEqual(result.ids, ["III"]);
  assert.equal(result.source, "inferred");
});

test("act place is not confused with the establishment circuit", () => {
  const item = { id: "acto:2", title: "Acto de designación · ESCUELA", metadata: official(), circuit: "UNKNOWN", location: "San Miguel de Tucumán" } as never;
  assert.deepEqual(actEstablishmentCircuit(item), { ids: [], source: "unknown", raw: "" });
  assert.equal(actPlace(item), "San Miguel de Tucumán");
});

test("unknown circuit stays visible instead of being silently dropped", () => {
  assert.equal(matchesCircuitSelection({ ids: [], source: "unknown", raw: "" }, ["II"]), "unknown");
  assert.equal(matchesCircuitSelection({ ids: ["III"], source: "inferred", raw: "Yerba Buena" }, ["II"]), "no");
  assert.equal(matchesCircuitSelection({ ids: ["II"], source: "official", raw: "Circuito II" }, ["I", "II"]), "match");
});

test("multiple juntas are combined with OR", () => {
  assert.equal(matchesJuntaSelection({ id: "x", junta: "Inicial y Primaria", level: "Primaria" } as never, ["inicial-primaria", "secundaria"]), true);
  assert.equal(matchesJuntaSelection({ id: "x", junta: "Técnica, Agrotécnica y No Formal", level: "" } as never, ["inicial-primaria", "secundaria"]), false);
  assert.equal(matchesJuntaSelection({ id: "x", junta: "Técnica, Agrotécnica y No Formal", level: "" } as never, []), true);
});

test("profile preferences are normalized", () => {
  assert.deepEqual(selectedJuntas({ boards: ["Inicial y Primaria", "Técnica, Agrotécnica y No Formal"] } as never), ["inicial-primaria", "tecnica"]);
  assert.deepEqual(selectedProfileCircuits({ circuits: ["Circuito III", "V"] } as never), ["III", "V"]);
});

test("the official circuit-department map matches the requested territories", () => {
  const expected = {
    I: ["Burruyacú", "Cruz Alta", "Leales"],
    II: ["Capital", "San Miguel de Tucumán"],
    III: ["Trancas", "Yerba Buena", "Tafí Viejo", "Lules"],
    IV: ["Tafí del Valle", "Famaillá", "Monteros", "Simoca"],
    V: ["Chicligasta", "Río Chico", "Juan Bautista Alberdi", "La Cocha", "Graneros"],
  };
  for (const circuit of TUCUMAN_CIRCUITS) assert.deepEqual(circuit.departments, expected[circuit.id]);
});

test("every requested Junta matches only its own publications", () => {
  const juntaRows = [
    ["inicial-primaria", "Inicial y Primaria"],
    ["secundaria", "Secundaria"],
    ["tecnica", "Técnica, Agrotécnica y No Formal"],
    ["superior-especial-artistica", "Superior, Especial y Artística"],
  ] as const;
  for (const [id, label] of juntaRows) {
    const item = { id: "x", junta: label, level: "" } as never;
    assert.equal(matchesJuntaSelection(item, [id]), true, label);
    for (const [otherId] of juntaRows) if (otherId !== id) assert.equal(matchesJuntaSelection(item, [otherId]), false, `${label} vs ${otherId}`);
  }
});

test("every circuit can be selected and combined", () => {
  for (const circuit of TUCUMAN_CIRCUITS) {
    assert.equal(matchesCircuitSelection({ ids: [circuit.id], source: "official", raw: "" }, [circuit.id]), "match");
    assert.equal(matchesCircuitSelection({ ids: [circuit.id], source: "official", raw: "" }, ["I", "II", "III", "IV", "V"]), "match");
    const other = TUCUMAN_CIRCUITS.find(item => item.id !== circuit.id)!;
    assert.equal(matchesCircuitSelection({ ids: [circuit.id], source: "official", raw: "" }, [other.id]), "no");
  }
});

test("El Chañar regression: unknown location is not a Circuit II match", () => {
  const elChanar = {
    id: "sime:146062",
    title: "ESC. SECUNDARIA EL CHAÑAR VIEJO - 4HS. DE FISICA I",
    metadata: official(),
    circuit: "UNKNOWN",
    location: "",
  } as never;
  const resolution = opportunityCircuit(elChanar);
  assert.deepEqual(resolution.ids, []);
  assert.equal(resolution.source, "unknown");
  assert.equal(matchesCircuitSelection(resolution, ["II"]), "unknown");
  assert.equal(matchesCircuitSelection(resolution, ["I"]), "unknown");
});
