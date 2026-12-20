import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";

// workerd opens its D1 SQLite file in a child process. Keep that file in the
// writable checkout and isolate concurrent tests, including on Windows.
export function localD1TestDirectory(t) {
  const root = resolve(".wrangler", "local-d1-tests");
  mkdirSync(root, { recursive: true });
  const path = mkdtempSync(join(root, "db-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
