import { appendFile } from "node:fs/promises";
import { priorD1Usage } from "./news-d1-usage-ledger.mjs";

const usage = priorD1Usage({ runId: process.env.GITHUB_RUN_ID, day: new Date().toISOString().slice(0, 10), workflows: [
  { file: "turso-news-canary.yml", jobName: "transfer-page", stepName: "Copy one resumable public News page" },
  { file: "turso-public-catalog-migrate.yml", jobs: [
    { jobName: "catalog-transfer", stepName: "Transfer bounded catalog batch" },
    { jobName: "full-d1-migration", stepName: "Extract or resume bounded D1 pages" },
    { jobName: "d1-analytics-probe", stepName: "Issue exactly one fixed read-only D1 query", receiptKind: "probe" },
  ] },
] });
if (!process.env.GITHUB_ENV) throw new Error("GITHUB_ENV_REQUIRED");
await appendFile(process.env.GITHUB_ENV, `TURSO_USAGE_RESERVED_ROWS_WRITTEN=${usage.tursoRowsReserved}\n`);
await appendFile(process.env.GITHUB_ENV, `TURSO_USAGE_RESERVED_ROWS_READ=${usage.tursoRowsReadReserved}\n`);
await appendFile(process.env.GITHUB_ENV, `TURSO_USAGE_RESERVED_STORAGE_BYTES=${usage.tursoStorageBytesReserved}\n`);
await appendFile(process.env.GITHUB_ENV, `TURSO_USAGE_RESERVED_BYTES_SYNCED=${usage.tursoBytesSyncedReserved}\n`);
await appendFile(process.env.GITHUB_ENV, `D1_GUARD_PRIOR_ROWS_READ=${usage.rowsRead}\nD1_GUARD_PRIOR_ROWS_WRITTEN=${usage.rowsWritten}\n`);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT,
  `d1_prior_rows_read=${usage.rowsRead}\nd1_prior_rows_written=${usage.rowsWritten}\nturso_rows_read_reserved=${usage.tursoRowsReadReserved}\n` +
  `turso_rows_written_reserved=${usage.tursoRowsReserved}\nturso_storage_reserved=${usage.tursoStorageBytesReserved}\nturso_sync_reserved=${usage.tursoBytesSyncedReserved}\n`);
console.log(JSON.stringify({ d1RowsReadReserved: usage.rowsRead, d1RowsWrittenReserved: usage.rowsWritten,
  tursoRowsReadReserved: usage.tursoRowsReadReserved, tursoRowsWrittenReserved: usage.tursoRowsReserved,
  tursoStorageBytesReserved: usage.tursoStorageBytesReserved, tursoBytesSyncedReserved: usage.tursoBytesSyncedReserved,
  credentialValuesIncluded: false }));
