import { appendFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const RESERVED_NAMES = ["TURSO_USAGE_RESERVED_ROWS_READ", "TURSO_USAGE_RESERVED_ROWS_WRITTEN",
  "TURSO_USAGE_RESERVED_STORAGE_BYTES", "TURSO_USAGE_RESERVED_BYTES_SYNCED"];

export function addTursoMigrationReservation(existingText, migrationReservation) {
  const current = new Map();
  for (const line of existingText.split(/\r?\n/)) {
    const match = /^(TURSO_USAGE_RESERVED_[A-Z_]+)=(\d+)$/.exec(line);
    if (match) current.set(match[1], Number(match[2]));
  }
  const combined = {};
  for (const name of RESERVED_NAMES) {
    const amount = (current.get(name) || 0) + migrationReservation[name];
    if (!Number.isSafeInteger(amount)) throw new Error("MIGRATION_CAP_INVALID");
    combined[name] = amount;
  }
  return combined;
}

export async function writeTursoMigrationReservation(env = process.env) {
  const maxRows = Number(env.D1_TURSO_MAX_ROWS), maxBytes = Number(env.D1_TURSO_MAX_BYTES), target = env.GITHUB_ENV;
  if (!target || !Number.isSafeInteger(maxRows) || maxRows < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error("MIGRATION_CAP_INVALID");
  }
  const migrationReservation = {
    TURSO_USAGE_RESERVED_ROWS_READ: maxRows * 4 + 1000,
    TURSO_USAGE_RESERVED_ROWS_WRITTEN: maxRows * 2 + 1000,
    TURSO_USAGE_RESERVED_STORAGE_BYTES: maxBytes * 4 + 1_000_000,
    TURSO_USAGE_RESERVED_BYTES_SYNCED: maxBytes * 4 + 1_000_000,
  };
  if (Object.values(migrationReservation).some(value => !Number.isSafeInteger(value))) throw new Error("MIGRATION_CAP_INVALID");
  let existing = "";
  try { existing = await readFile(target, "utf8"); } catch {}
  for (const name of RESERVED_NAMES) {
    const value = env[name];
    if (value !== undefined) {
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error("MIGRATION_CAP_INVALID");
      existing += `${name}=${value}\n`;
    }
  }
  const reservation = addTursoMigrationReservation(existing, migrationReservation);
  await appendFile(target, Object.entries(reservation).map(([name, value]) => `${name}=${value}`).join("\n") + "\n", { mode: 0o600 });
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, Object.entries(reservation)
    .map(([name, value]) => `${name.toLowerCase().replace(/^turso_usage_reserved_/, "")}=${value}`).join("\n") + "\n", { mode: 0o600 });
  return { reservationPrepared: true, priorReservationsIncluded: true, credentialValuesIncluded: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(await writeTursoMigrationReservation())); }
  catch (error) { console.error(error?.message === "MIGRATION_CAP_INVALID" ? error.message : "MIGRATION_RESERVATION_FAILED"); process.exitCode = 1; }
}
