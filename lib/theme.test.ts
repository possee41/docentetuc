import test from "node:test";
import assert from "node:assert/strict";
import { nextThemeChange, parseThemePreference, resolveTheme } from "./theme.ts";

const at = (hour: number, minute = 0) => new Date(2026, 11, 13, hour, minute, 0);
const preference = (value: string | null) => parseThemePreference(value); // "light" | "dark" | "auto"

test("auto is the safe default and invalid values fall back to auto", () => {
  assert.equal(preference(null), "auto");
  assert.equal(preference(""), "auto");
  assert.equal(preference("system"), "auto");
  assert.equal(preference("dark"), "dark");
  assert.equal(preference("light"), "light");
});

test("automatic theme is light during the day", () => {
  assert.equal(resolveTheme("auto", at(7, 0)), "light");
  assert.equal(resolveTheme("auto", at(12, 30)), "light");
  assert.equal(resolveTheme("auto", at(18, 59)), "light");
});

test("automatic theme is dark at night", () => {
  assert.equal(resolveTheme("auto", at(19, 0)), "dark");
  assert.equal(resolveTheme("auto", at(23, 30)), "dark");
  assert.equal(resolveTheme("auto", at(0, 0)), "dark");
  assert.equal(resolveTheme("auto", at(6, 59)), "dark");
});

test("manual preference always wins", () => {
  assert.equal(resolveTheme("light", at(23, 0)), "light");
  assert.equal(resolveTheme("dark", at(12, 0)), "dark");
});

test("automatic theme schedules the next local boundary", () => {
  assert.equal(nextThemeChange(at(6, 30)).getHours(), 7);
  assert.equal(nextThemeChange(at(12, 0)).getHours(), 19);
  const nextDay = nextThemeChange(at(21, 15));
  assert.equal(nextDay.getDate(), 14);
  assert.equal(nextDay.getHours(), 7);
});
