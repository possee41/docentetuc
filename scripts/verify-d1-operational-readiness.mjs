import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { diagnoseD1Turso } from "./diagnose-d1-turso-migration.mjs";

export async function verifyD1OperationalReadiness(options = {}) {
  const report = await diagnoseD1Turso(options);
  return { ...report, operationalReadiness: {
    ...report.operationalReadiness,
    scope: "preparation_only",
    strictWriterFreezeChecked: false,
  } };
}

async function main() {
  const report = await verifyD1OperationalReadiness();
  const outputPath = process.env.D1_TURSO_DIAGNOSTIC_REPORT_FILE;
  if (outputPath) await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (!report.operationalReadiness.verified) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${/^[A-Z0-9_:-]{1,100}$/.test(error?.message || "") ? error.message : "D1_OPERATIONAL_READINESS_FAILED"}\n`);
    process.exitCode = 1;
  }
}
