import assert from "node:assert/strict";
import test from "node:test";
import { formatTucumanDate, formatTucumanTime, msUntilNextClockTick } from "./tucuman-clock.ts";

test("formatea fecha y hora actuales de Tucumán en 24 h, incluso a medianoche", () => {
  const afternoon = Date.parse("2026-12-16T13:26:00.000Z"); // 10:26 ART
  assert.equal(formatTucumanTime(afternoon), "10:26");
  assert.match(formatTucumanDate(afternoon), /16/u);
  assert.match(formatTucumanDate(afternoon), /dic/iu);
  const midnight = Date.parse("2026-12-16T03:00:00.000Z"); // 00:00 ART
  assert.equal(formatTucumanTime(midnight), "00:00");
});

test("el próximo tick se alinea al siguiente minuto sin consultar al backend", () => {
  const now = Date.parse("2026-12-16T13:26:10.000Z");
  assert.equal(msUntilNextClockTick(now), 50_050);
  assert.equal(msUntilNextClockTick(now + 49_990), 60);
  assert.ok(msUntilNextClockTick(now + 20) >= 50);
  assert.ok(msUntilNextClockTick(now + 59_999) >= 50);
});
