import { readFileSync } from "node:fs";
import { missingAuthVersionBindings } from "../lib/auth-config.ts";

const input = readFileSync(0, "utf8").trim();
const backend = process.argv.includes("--turso") ? "turso" : "d1";
if (!input) {
  console.error("AUTH_VERSION_METADATA_REQUIRED");
  process.exitCode = 2;
} else {
  try {
    const version = JSON.parse(input);
    const missing = missingAuthVersionBindings(version?.resources?.bindings, backend);
    if (missing.length) {
      console.error(`AUTH_VERSION_INCOMPLETE:${missing.join(",")}`);
      process.exitCode = 1;
    } else {
      console.log("Auth runtime binding names present; no binding values were read.");
    }
  } catch {
    console.error("AUTH_VERSION_METADATA_INVALID");
    process.exitCode = 2;
  }
}
