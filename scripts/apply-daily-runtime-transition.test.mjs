import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(new URL("./apply-daily-runtime-transition.mjs", import.meta.url));
const run = (args, env = { PATH: process.env.PATH }) =>
  spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], { encoding: "utf8", timeout: 10000, env });

test("el aplicador de transición falla cerrado sin token, acción o fuente válida", () => {
  assert.equal(run(["apply", "sime", "a".repeat(40), "b".repeat(40), "/tmp/x.json"], { PATH: process.env.PATH }).stderr.trim(),
    "DAILY_TRANSITION_INPUT_REQUIRED");
  assert.equal(run(["apply", "juntas", "a".repeat(40), "b".repeat(40), "/tmp/x.json"],
    { PATH: process.env.PATH, GH_TOKEN: "synthetic" }).stderr.trim(), "DAILY_TRANSITION_SOURCE_INVALID");
  assert.equal(run(["noop"], { PATH: process.env.PATH, GH_TOKEN: "synthetic" }).stderr.trim(),
    "DAILY_TRANSITION_INPUT_REQUIRED");
});
