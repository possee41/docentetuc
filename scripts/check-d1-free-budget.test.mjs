import test from "node:test";
import assert from "node:assert/strict";
import { evaluateD1Budget, sumD1AnalyticsGroups } from "./check-d1-free-budget.mjs";

test("la guarda D1 permite margen y bloquea cerca del límite Free", () => {
  assert.equal(evaluateD1Budget({ rowsRead: 100, rowsWritten: 10, maxRead: 1000, maxWrite: 100 }).ok, true);
  assert.equal(evaluateD1Budget({ rowsRead: 999, rowsWritten: 99, maxRead: 1000, maxWrite: 100 }).ok, true);
  const overRead = evaluateD1Budget({ rowsRead: 1000, rowsWritten: 0, maxRead: 1000, maxWrite: 100 });
  assert.equal(overRead.ok, false);
  assert.equal(overRead.readHeadroom, 0);
  const overWrite = evaluateD1Budget({ rowsRead: 0, rowsWritten: 100, maxRead: 1000, maxWrite: 100 });
  assert.equal(overWrite.ok, false);
  assert.equal(overWrite.writeHeadroom, 0);
  assert.equal(evaluateD1Budget({ rowsRead: "invalid", rowsWritten: 0 }).ok, false);
  assert.throws(() => sumD1AnalyticsGroups([{ sum: { rowsRead: 1, rowsWritten: 0 } }], { limit: 1 }), /ANALYTICS_GROUP_LIMIT_REACHED/);
  assert.throws(() => sumD1AnalyticsGroups([{ sum: { rowsRead: "invalid", rowsWritten: 0 } }]), /ANALYTICS_INVALID/);
  assert.deepEqual(sumD1AnalyticsGroups([
    { sum: { rowsRead: 10, rowsWritten: 2 } },
    { sum: { rowsRead: 20, rowsWritten: 3 } },
  ]), { rowsRead: 30, rowsWritten: 5 });
});
