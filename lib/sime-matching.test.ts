import assert from "node:assert/strict";
import test from "node:test";
import { isEligibleSimeMatch } from "./sime-matching.ts";
import type { MatchProfile, MatchPublication } from "./matching.ts";
import type { Publication } from "./types.ts";

const item = { source: "SIME", metadata: "{}" } as Publication;
const profile: MatchProfile = { boards: ["Secundaria"], subjects: ["Matemática"], roles: ["Profesor"], circuits: ["1"], locality: "Tafí del Valle", shifts: ["Noche"], personalMatchThreshold: 85 };
const publication: MatchPublication = { kind: "vacante", title: "Profesor de Matemática", role: "Profesor", area: "Matemática", junta: "Secundaria", level: "Secundaria" };

test("SIME puede recomendar con perfil incompleto y dos hechos concordantes, sin inferir el circuito", () => {
  assert.equal(isEligibleSimeMatch(item, publication, profile), true);
});

test("un conflicto oficial conocido sigue excluyendo una oportunidad SIME", () => {
  assert.equal(isEligibleSimeMatch(item, { ...publication, location: "Capital" }, profile), false);
});
