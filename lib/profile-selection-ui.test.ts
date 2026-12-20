import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("Perfil docente usa controles semánticos violeta/lavanda sin clases celestes heredadas", () => {
  const app = read("../app/docente-app.tsx");
  const profile = app.slice(app.indexOf("function ProfileForm("), app.indexOf("function PlatformAccessSection("));
  assert.match(profile, /className="dt-profile-chip"/u);
  assert.match(profile, /className="dt-profile-option dt-profile-board"/u);
  assert.match(profile, /className="dt-profile-option dt-profile-circuit"/u);
  assert.match(profile, /dt-profile-option-mark/u);
  assert.match(profile, /dt-profile-circuit-departments/u);
  assert.doesNotMatch(profile, /bg-\[#e8f6ff\]|text-\[#075f9b\]|border-\[#0878be\]/u);
  assert.doesNotMatch(app, /border-\[#0878be\] bg-\[#e8f6ff\]|border-\[#0878be\] bg-\[#edf6fc\]/u);
  const css = read("../app/docentetuc.css");
  assert.match(css, /\.dt-profile-chip\[aria-pressed="true"\] \{[^}]*color: #fff;[^}]*background: linear-gradient\(135deg, #5b3fce, #8a4bb0\)/u);
  assert.match(css, /\.dt-profile-option\[aria-pressed="true"\] \{[^}]*color: #fff;[^}]*background: linear-gradient\(135deg, #5b3fce, #8a4bb0\)/u);
  assert.match(css, /\.dt-profile-option\[aria-pressed="true"\] \.dt-profile-circuit-departments \{ color: #f4ecff; \}/u);
  assert.match(css, /\.dt-profile-form \{ gap: 1\.25rem; align-items: start; \}/u);
  assert.doesNotMatch(css, /\.dt-profile-(?:chip|option)[^}]*background: #0878be/u);
});

test("otros filtros seleccionados usan el mismo contraste violeta accesible", () => {
  const css = read("../app/docentetuc.css");
  assert.match(css, /\.dt-filter-chip\.is-selected \{ border-color: transparent; color: #fff; background: linear-gradient\(135deg, #5b3fce, #8a4bb0\)/u);
  assert.match(css, /\.dt-filter-chip\.is-selected:hover \{ color: #fff; background: linear-gradient\(135deg, #5137c4, #7f43a5\)/u);
  assert.match(css, /\.dt13-toggle button\[aria-pressed="true"\] \{ color: #fff; background: linear-gradient\(135deg, #5b3fce, #8a4bb0\)/u);
  assert.match(css, /\.dt-select-row\[aria-pressed="true"\] \{ border-color: transparent; color: #fff; background: linear-gradient\(135deg, #5b3fce, #8a4bb0\)/u);
  const app = read("../app/docente-app.tsx");
  assert.match(app, /className="dt-select-row flex min-h-11 w-full/u);
  assert.doesNotMatch(app, /border-\[#0878be\] bg-\[#edf6fc\] text-\[#075c91\]/u);
});
