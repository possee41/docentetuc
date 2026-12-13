import test from "node:test";
import assert from "node:assert/strict";
import { linkedActFor } from "./cargo-links.ts";

const official = (relatedIds: string[] = [], codes: string[] = []) => JSON.stringify({
  official: {
    version: 1,
    entity: "event",
    topics: ["ACTO_DESIGNACION"],
    procedure: "unknown",
    junta: "Secundaria",
    codes,
    sources: [],
    facts: {},
    relatedIds,
    scope: { school: null, role: null, subject: null, hours: null, shift: null, character: null, circuit: null },
    issues: [],
  },
});

const opportunity = (id: string, codes: string[] = []) => ({ id, metadata: official([], codes) });

test("links an act derived from the same SIME vacancy", () => {
  const act = { id: "acto:sime:146544", metadata: official(["sime:146544"]) };
  assert.equal(linkedActFor(opportunity("sime:146544"), [act]), act);
});

test("links an act that declares the opportunity in relatedIds", () => {
  const act = { id: "acto:junta:1", metadata: official(["sime:146544"]) };
  assert.equal(linkedActFor(opportunity("sime:146544"), [act]), act);
});

test("links through an official code shared by both records", () => {
  const act = { id: "acto:junta:2", metadata: official([], ["PDVC-20261211-147508"]) };
  assert.equal(linkedActFor(opportunity("sime:9", ["PDVC-20261211-147508"]), [act]), act);
});

test("never links records that only share junta, title or date", () => {
  const act = { id: "acto:junta:3", metadata: official(["sime:other"], ["PDVC-OTHER"]) };
  assert.equal(linkedActFor(opportunity("sime:146544", ["PDVC-20261211-147508"]), [act]), null);
});

test("returns null when the act has no verifiable identifier", () => {
  const act = { id: "acto:junta:4", metadata: official() };
  assert.equal(linkedActFor(opportunity("sime:146544"), [act]), null);
});
