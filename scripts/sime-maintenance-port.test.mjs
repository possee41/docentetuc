import assert from "node:assert/strict";
import test from "node:test";
import { emptyBoardCursors, resolveSimeDeferred, rotateSimeRows, SIME_BOARD_NAMES } from "./sime-maintenance.mjs";

test("la rotación de pendientes conserva orden numérico y no descarta filas", () => {
  const rows = ["sime:10", "sime:1", "sime:2"].map(id => ({ id }));
  assert.deepEqual(rotateSimeRows(rows, "sime:2").map(row => row.id), ["sime:10", "sime:1", "sime:2"]);
  assert.deepEqual(emptyBoardCursors(), { 1: "", 2: "", 3: "", 4: "" });
});

test("un pendiente con identidad inconsistente falla antes de consultar la fuente", async () => {
  let calls = 0;
  const queue = { "sime:1": { id: "sime:1", externalId: "2", junta: SIME_BOARD_NAMES[0] } };
  await assert.rejects(resolveSimeDeferred(queue, new Set(), {}, async () => { calls++; }, new Date()),
    /SIME_DEFERRED_IDENTITY_INVALID/);
  assert.equal(calls, 0);
});

test("una junta incompleta no consulta ni publica sus pendientes", async () => {
  let calls = 0;
  const queue = { "sime:1": { id: "sime:1", externalId: "1", junta: SIME_BOARD_NAMES[0] } };
  const result = await resolveSimeDeferred(queue, new Set(), {}, async () => { calls++; }, new Date(),
    { 1: false, 2: true, 3: true, 4: true });
  assert.deepEqual(result.items, []);
  assert.equal(calls, 0);
});
