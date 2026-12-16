import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inventoryCloudflareWorkers } from "./inventory-cloudflare-workers.mjs";
import { D1_TRANSITION_WORKERS } from "./d1-transition-manifest.mjs";

const workflow=readFileSync(new URL("../.github/workflows/turso-public-catalog-migrate.yml",import.meta.url),"utf8");
const independenceAudit=readFileSync(new URL("../.github/workflows/d1-independence-audit.yml",import.meta.url),"utf8");
const diagnosticSummary=readFileSync(new URL("./summarize-d1-turso-diagnostic.mjs",import.meta.url),"utf8");
const reservationSetup=readFileSync(new URL("./prepare-turso-catalog-reservations.mjs",import.meta.url),"utf8");
const jobNames=[...workflow.matchAll(/^  ([a-z0-9-]+):\r?$/gm)].map(match=>({name:match[1],index:match.index}));
const block=name=>{
  const current=jobNames.find(job=>job.name===name);
  if(!current)throw Error(`missing workflow job: ${name}`);
  const next=jobNames.find(job=>job.index>current.index);
  return workflow.slice(current.index,next?.index??workflow.length);
};
const identity=block("identity");
const cloudflare=block("cloudflare-preflight");
const turso=block("turso-preflight");
const paired=block("paired-preflight");
const diagnose=block("diagnose");
const cloudflareDiagnose=block("diagnose-cloudflare-readonly");
const tursoDiagnose=block("diagnose-turso-readonly");
const workerInventory=block("worker-inventory");
const probeJob=block("d1-analytics-probe");
const analyticsObservation=block("d1-analytics-observe");
const exportFreeze=block("export-verification-freeze");
const exportSourceSchema=block("export-verification-source-schema");
const exportTurso=block("export-verification-turso");
const exportJob=block("export-verification");
const exportCompare=block("export-equivalence");
const transfer=block("catalog-transfer");
const migration=block("full-d1-migration");

test("reuses read-environment secrets and applies only a same-run paired preflight",()=>{
  assert.match(cloudflare,/environment: turso-news-canary-cloudflare-read/);
  assert.match(cloudflare,/secrets\.CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(cloudflare,/D1_READ_TOKEN|TURSO_SYNC_AUTH_TOKEN/);
  assert.match(turso,/environment: turso-news-canary-turso-read/);
  assert.match(turso,/secrets\.TURSO_PLATFORM_READ_TOKEN/);
  assert.doesNotMatch(turso,/D1_READ_TOKEN|TURSO_SYNC_AUTH_TOKEN/);
  assert.match(paired,/verify-provider-preflight-pair\.mjs/);
  assert.match(paired,/github\.sha/);
  assert.match(transfer,/environment: turso-news-canary-apply/);
  assert.doesNotMatch(transfer,/secrets\.CLOUDFLARE_API_TOKEN|secrets\.TURSO_PLATFORM_READ_TOKEN/);
  assert.match(migration,/inputs\.execute == true/);
  assert.match(migration,/D1_TURSO_EXECUTE: \$\{\{ inputs\.execute \}\}/);
  assert.match(migration,/secrets\.CLOUDFLARE_API_TOKEN \|\| secrets\.D1_EXPORT_TOKEN/);
  assert.match(migration,/D1_WRITER_FREEZE_REPORT_FILE/);
  assert.match(workflow,/options: \[designaciones, capacitaciones, padrones, comunicados\]/);
  assert.match(workflow,/inputs\.execute == true/);
  assert.match(transfer,/name: Transfer bounded catalog batch/);
  assert.match(transfer,/TURSO_READ_AUTH_TOKEN: \$\{\{ secrets\.TURSO_READ_AUTH_TOKEN \}\}/);
  assert.match(transfer,/node scripts\/probe-turso-read-only\.mjs[\s\S]*?name: Transfer bounded catalog batch/);
});

test("full migration uses resumable, metered batch extraction as the default source",()=>{
  assert.match(workflow,/source_mode:[\s\S]*default: batch-spool[\s\S]*options: \[batch-spool, official-export\]/);
  assert.match(cloudflare,/prepare-turso-catalog-reservations\.mjs/);
  assert.match(cloudflare,/D1_GUARD_RUN_ROWS_READ:[\s\S]*inputs\.source_mode == 'batch-spool'/);
  assert.match(cloudflare,/d1_prior_rows_read: \$\{\{ steps\.prior-usage\.outputs\.d1_prior_rows_read \}\}/);
  assert.match(turso,/needs: \[identity, cloudflare-preflight\]/);
  assert.match(migration,/name: Locate the encrypted checkpoint for this operation/);
  assert.match(migration,/node scripts\/d1-batch-checkpoint\.mjs --find/);
  assert.match(migration,/actions\/download-artifact@v4[\s\S]*?github-token: \$\{\{ github\.token \}\}/);
  assert.match(migration,/node scripts\/d1-batch-checkpoint\.mjs --restore/);
  assert.match(migration,/name: Extract or resume bounded D1 pages/);
  assert.match(migration,/D1_READ_TOKEN: \$\{\{ secrets\.D1_READ_TOKEN \}\}/);
  assert.match(migration,/D1_BATCH_CLOUDFLARE_ATTESTATION_FILE: provider-reports\/cloudflare-attestation\.json/);
  assert.match(migration,/D1_BATCH_RUN_MAX_ROWS_READ: '100000'/);
  assert.match(migration,/D1_BATCH_RESOURCE_RECEIPT_FILE: d1-receipt\.json/);
  assert.match(migration,/D1_TURSO_SOURCE_MODE: \$\{\{ inputs\.source_mode \}\}/);
  assert.match(migration,/name: Seal resumable rows and metering before artifact upload/);
  assert.match(migration,/D1_BATCH_CHECKPOINT_STATE: \$\{\{ steps\.batch-extract\.outputs\.checkpoint_state \|\| steps\.batch-extract\.outputs\.status \|\| 'unknown' \}\}/);
  assert.match(migration,/status == 'error'/);
  assert.match(migration,/TURSO_PRIVATE_AUTH_TOKEN: \$\{\{ secrets\.TURSO_PRIVATE_AUTH_TOKEN \}\}/);
  assert.match(migration,/path: \$\{\{ runner\.temp \}\}\/d1-batch-checkpoint\/upload\//);
  const importStep=migration.split("- name: Export or import the completed snapshot and reconcile")[1]?.split("- uses: actions/upload-artifact")[0]||"";
  assert.match(importStep,/steps\.restore-checkpoint\.outputs\.restored_state == 'complete'/);
  assert.doesNotMatch(importStep,/steps\.batch-extract\.outputs\.status == 'complete'/);
  assert.match(importStep,/D1_DATABASE_ID: \$\{\{ vars\.D1_DATABASE_ID \}\}/);
  assert.match(identity,/MODE" == "migrate" \|\| "\$MODE" == "rollback-before-cutover" \|\| "\$MODE" == "rollback-after-cutover"[\s\S]*?GITHUB_RUN_ATTEMPT" == "1"/);
  assert.match(migration,/name: Resolve unknown D1 outcome and charge remaining operation allowance/);
  assert.match(workflow,/resolve_unknown_outcome:[\s\S]*default: false[\s\S]*type: boolean/);
  assert.match(migration,/name: Extract or resume bounded D1 pages/);
  assert.match(migration,/name: d1-resource-receipt, path: d1-receipt\.json/);
});

test("diagnose separates provider credentials and combines only sanitized reports outside protected environments",()=>{
  assert.match(workflow,/options: \[diagnose, batch-preflight, worker-inventory, worker-domains, d1-analytics-probe, d1-analytics-observe, verify-export-preflight, verify-export, catalog, migrate, rollback-before-cutover, rollback-after-cutover\]/);
  assert.match(identity,/MODE" == "diagnose" \|\| "\$MODE" == "worker-inventory" \|\| "\$MODE" == "worker-domains"[\s\S]*?EXECUTE" == "false"/);
  assert.match(identity,/MODE" == "d1-analytics-probe"[\s\S]*?EXECUTE" == "false" && "\$ANALYTICS_PROBE_CONFIRMED" == "true"[\s\S]*?GITHUB_RUN_ATTEMPT" == "1"/);
  assert.match(paired,/if: inputs\.mode != 'diagnose'/);
  assert.match(diagnose,/if: \$\{\{ always\(\) && needs\.identity\.result == 'success'/);
  assert.match(cloudflareDiagnose,/environment: turso-news-canary-cloudflare-read/);
  assert.match(cloudflareDiagnose,/secrets\.CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(cloudflareDiagnose,/secrets\.(?:D1_EXPORT_TOKEN|D1_READ_TOKEN|TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN)/);
  assert.match(cloudflareDiagnose,/create-provider-preflight-attestation\.mjs/);
  assert.match(cloudflareDiagnose,/create-provider-preflight-unavailable-attestation\.mjs/);
  assert.match(cloudflareDiagnose,/diagnose-cloudflare-readonly\.mjs/);
  assert.match(cloudflareDiagnose,/cloudflare-resource-analytics-report\.mjs --diagnose/);
  assert.match(cloudflareDiagnose,/CLOUDFLARE_ACCOUNT_ID: \$\{\{ vars\.D1_READ_ACCOUNT_ID \}\}/);
  assert.match(cloudflareDiagnose,/D1_ACCOUNT_ID: \$\{\{ vars\.D1_READ_ACCOUNT_ID \}\}/);
  assert.match(cloudflareDiagnose,/D1_DATABASE_ID: \$\{\{ vars\.D1_READ_DATABASE_ID \}\}/);
  assert.match(tursoDiagnose,/environment: turso-news-canary-turso-read/);
  assert.match(tursoDiagnose,/secrets\.TURSO_PLATFORM_READ_TOKEN/);
  assert.match(tursoDiagnose,/secrets\.TURSO_PUBLIC_READ_AUTH_TOKEN/);
  assert.match(tursoDiagnose,/secrets\.TURSO_PRIVATE_READ_AUTH_TOKEN/);
  assert.match(tursoDiagnose,/vars\.TURSO_PUBLIC_READ_DATABASE_URL/);
  assert.match(tursoDiagnose,/vars\.TURSO_PRIVATE_READ_DATABASE_URL/);
  assert.doesNotMatch(tursoDiagnose,/secrets\.(?:TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN|D1_EXPORT_TOKEN|D1_READ_TOKEN)/);
  assert.match(tursoDiagnose,/probe-turso-readonly-destinations\.mjs/);
  assert.match(tursoDiagnose,/REQUIRE_TURSO_MIGRATION_RESERVATION: 'true'/);
  assert.match(diagnose,/summarize-d1-turso-diagnostic\.mjs/);
  assert.match(diagnosticSummary,/verifyProviderPreflightPair/);
  assert.doesNotMatch(diagnose,/environment:|secrets\./);
  assert.match(diagnose,/always\(\)/);
  assert.match(diagnose,/inputs\.execute == false/);
  assert.match(diagnose,/needs: \[identity, diagnose-cloudflare-readonly, diagnose-turso-readonly\]/);
  assert.doesNotMatch(`${cloudflareDiagnose}\n${tursoDiagnose}\n${diagnose}`,/wrangler d1 export|d1:migrate-to-turso|run-public-catalog-turso-transfer|executeMultiple|\.batch\(/);
  assert.doesNotMatch(diagnose,/needs:.*paired-preflight/);
  assert.match(workflow,/inputs\.mode == 'migrate' \|\| inputs\.mode == 'rollback-before-cutover' \|\| inputs\.mode == 'rollback-after-cutover'/);
});

test("single export verification is separate from migrate and requires a fresh freeze plus same-run Turso attestation",()=>{
  assert.match(workflow,/export_verification_confirmed:[\s\S]*default: false[\s\S]*type: boolean/);
  assert.match(identity,/MODE" == "verify-export"[\s\S]*EXECUTE" == "false" && "\$EXPORT_VERIFICATION_CONFIRMED" == "true"[\s\S]*second-migration-20261209-e5a26dc4d1525a9d[\s\S]*GITHUB_RUN_ATTEMPT" == "1"/);
  for(const job of [cloudflare,turso,paired]){
    assert.match(job,/inputs\.mode != 'verify-export'/);
  }
  assert.match(exportFreeze,/environment: turso-news-canary-cloudflare-read/);
  assert.match(exportFreeze,/pnpm install --frozen-lockfile/);
  assert.match(exportFreeze,/node scripts\/verify-d1-writer-freeze\.mjs/);
  assert.match(exportFreeze,/GITHUB_RUN_ATTEMPT: \$\{\{ github\.run_attempt \}\}/);
  assert.doesNotMatch(exportFreeze,/secrets\.(?:D1_EXPORT_TOKEN|D1_READ_TOKEN|TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN)/);
  assert.match(exportSourceSchema,/environment: turso-news-canary-apply/);
  assert.match(exportSourceSchema,/secrets\.D1_READ_TOKEN/);
  assert.doesNotMatch(exportSourceSchema,/secrets\.(?:D1_EXPORT_TOKEN|TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN)/);
  assert.match(exportSourceSchema,/node scripts\/probe-d1-export-source-schema\.mjs/);
  assert.match(exportSourceSchema,/D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE/);
  assert.match(exportSourceSchema,/d1-export-source-schema-\$\{\{ github\.run_id \}\}/);
  assert.doesNotMatch(exportSourceSchema,/wrangler d1 export|\/d1\/database\/[^\s]+\/export|d1:migrate-to-turso|\.batch\(/);
  assert.match(exportTurso,/environment: turso-news-canary-turso-read/);
  assert.match(exportTurso,/needs: \[identity, export-verification-source-schema\]/);
  assert.match(exportTurso,/D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE: provider-reports\/source\/source-schema\.json/);
  assert.match(exportTurso,/if: \$\{\{ always\(\) && !cancelled\(\) \}\}/);
  assert.match(exportTurso,/if-no-files-found: warn/);
  assert.match(exportTurso,/REQUIRE_TURSO_MIGRATION_RESERVATION: 'true'/);
  assert.match(exportTurso,/create-provider-preflight-attestation\.mjs --provider turso/);
  assert.match(exportTurso,/probe-turso-readonly-destinations\.mjs/);
  assert.match(exportTurso,/probe-d1-turso-export-targets\.mjs/);
  assert.match(exportTurso,/TURSO_PUBLIC_READ_AUTH_TOKEN: \$\{\{ secrets\.TURSO_PUBLIC_READ_AUTH_TOKEN \}\}/);
  assert.match(exportTurso,/TURSO_PRIVATE_READ_AUTH_TOKEN: \$\{\{ secrets\.TURSO_PRIVATE_READ_AUTH_TOKEN \}\}/);
  assert.doesNotMatch(exportTurso,/secrets\.(?:D1_EXPORT_TOKEN|D1_READ_TOKEN|TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN)/);
  assert.match(exportJob,/needs: \[identity, export-verification-freeze, export-verification-source-schema, export-verification-turso\]/);
  assert.match(exportJob,/environment: turso-news-canary-apply/);
  assert.match(exportJob,/secrets\.D1_EXPORT_TOKEN/);
  assert.doesNotMatch(exportJob,/secrets\.(?:D1_READ_TOKEN|TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN|TURSO_PUBLIC_READ_AUTH_TOKEN|TURSO_PRIVATE_READ_AUTH_TOKEN)/);
  assert.match(exportJob,/node scripts\/run-d1-export-equivalence\.mjs/);
  assert.match(exportJob,/D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE: provider-reports\/source\/source-schema\.json/);
  assert.doesNotMatch(exportJob,/d1:migrate-to-turso|runD1TursoMigration|TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN/);
  assert.match(exportCompare,/environment: turso-news-canary-turso-read/);
  assert.match(exportCompare,/TURSO_PUBLIC_READ_AUTH_TOKEN: \$\{\{ secrets\.TURSO_PUBLIC_READ_AUTH_TOKEN \}\}/);
  assert.match(exportCompare,/TURSO_PRIVATE_READ_AUTH_TOKEN: \$\{\{ secrets\.TURSO_PRIVATE_READ_AUTH_TOKEN \}\}/);
  assert.match(exportCompare,/node scripts\/verify-d1-turso-export-equivalence\.mjs/);
  assert.doesNotMatch(exportCompare,/D1_EXPORT_TOKEN|TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN/);
  assert.match(exportCompare,/continue-on-error: true[\s\S]*?name: d1-turso-equivalence-report/);
  assert.match(exportCompare,/Return the comparison result after preserving its sanitized report/);
});

test("verify-export-preflight validates freeze and source/target schemas without reaching the export job",()=>{
  assert.match(workflow,/export_preflight_confirmed:[\s\S]*default: false[\s\S]*type: boolean/);
  assert.match(identity,/MODE" == "verify-export-preflight"[\s\S]*EXECUTE" == "false" && "\$EXPORT_PREFLIGHT_CONFIRMED" == "true"[\s\S]*second-migration-20261209-e5a26dc4d1525a9d[\s\S]*GITHUB_RUN_ATTEMPT" == "1"/);
  for(const job of [cloudflare,turso,paired]){
    assert.match(job,/inputs\.mode != 'verify-export-preflight'/);
  }
  assert.match(exportFreeze,/inputs\.mode == 'verify-export-preflight'/);
  assert.match(exportSourceSchema,/inputs\.mode == 'verify-export-preflight'/);
  assert.match(exportTurso,/inputs\.mode == 'verify-export-preflight'/);
  assert.doesNotMatch(exportJob,/inputs\.mode == 'verify-export-preflight'/);
  assert.match(exportJob,/inputs\.mode == 'verify-export'/);
  assert.match(exportSourceSchema,/D1_READ_TOKEN: \$\{\{ secrets\.D1_READ_TOKEN \}\}/);
  assert.doesNotMatch(exportSourceSchema,/D1_EXPORT_TOKEN/);
});

test("batch-preflight pairs one 100k D1 batch with the full migration Turso reserve without executing it",()=>{
  assert.match(workflow,/batch_preflight_confirmed:[\s\S]*?default: false/);
  assert.match(identity,/MODE" == "batch-preflight"[\s\S]*?EXECUTE" == "false" && "\$SOURCE_MODE" == "batch-spool" && "\$BATCH_PREFLIGHT_CONFIRMED" == "true"[\s\S]*?OPERATION_ID" =~[\s\S]*?GITHUB_RUN_ATTEMPT" == "1"/);
  assert.match(cloudflare,/D1_GUARD_RUN_ROWS_READ:[\s\S]*inputs\.mode == 'batch-preflight'[\s\S]*?'100000'/);
  assert.match(cloudflare,/REQUIRE_CLOUDFLARE_PRIOR_RESERVATION: 'true'/);
  assert.match(cloudflare,/CLOUDFLARE_PRIOR_RESERVATION_SETUP: \$\{\{ steps\.prior-usage\.outcome \}\}/);
  assert.match(turso,/Add full-migration reservation to delayed-usage reserves/);
  const tursoAttestationStep=turso.split("- name: Read and attest live organization-wide Turso resources")[1]?.split("- uses: actions/upload-artifact")[0]||"";
  assert.match(tursoAttestationStep,/D1_TURSO_MAX_ROWS: \$\{\{ vars\.D1_TURSO_MAX_ROWS \}\}/);
  assert.match(tursoAttestationStep,/D1_TURSO_MAX_BYTES: \$\{\{ vars\.D1_TURSO_MAX_BYTES \}\}/);
  assert.match(turso,/REQUIRE_TURSO_MIGRATION_RESERVATION: \$\{\{ inputs\.mode != 'catalog' \}\}/);
  assert.match(turso,/TURSO_MIGRATION_RESERVATION_SETUP: \$\{\{ steps\.migration-reservation\.outcome \}\}/);
  assert.match(paired,/verify-provider-preflight-pair\.mjs/);
  assert.match(paired,/EXPECTED_D1_RUN_ROWS_READ:[\s\S]*inputs\.mode == 'batch-preflight'[\s\S]*?'100000'/);
  assert.match(paired,/inputs\.mode != 'd1-analytics-observe'/);
  assert.match(transfer,/inputs\.mode == 'catalog' && inputs\.execute == true/);
  assert.match(migration,/inputs\.mode == 'migrate'[\s\S]*?inputs\.execute == true/);
  assert.doesNotMatch(`${cloudflare}\n${turso}\n${paired}`,/\/d1\/database\/[^\s]+\/query|d1 export|executeMultiple|\.batch\(/);
});

test("same-day reservation ledger includes the prior fixed D1 probe receipt",()=>{
  assert.match(reservationSetup,/jobName: "d1-analytics-probe", stepName: "Issue exactly one fixed read-only D1 query", receiptKind: "probe"/);
});

test("worker inventory is a separately bounded Cloudflare-read-only workflow job",()=>{
  assert.match(workerInventory,/inputs\.mode == 'worker-inventory'/);
  assert.match(workerInventory,/inputs\.execute == false/);
  assert.match(workerInventory,/environment: turso-news-canary-cloudflare-read/);
  assert.match(workerInventory,/secrets\.CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(workerInventory,/secrets\.D1_EXPORT_TOKEN/);
  assert.match(workerInventory,/D1_TURSO_EXECUTE: 'false'/);
  assert.match(workerInventory,/node scripts\/inventory-cloudflare-workers\.mjs/);
  assert.doesNotMatch(workerInventory,/wrangler d1 export|\/d1\/database\/[^\s]+\/query|TURSO_SYNC_AUTH_TOKEN|\.batch\(/);
  assert.match(cloudflare,/inputs\.mode != 'diagnose' && inputs\.mode != 'worker-inventory'/);
  assert.match(turso,/inputs\.mode != 'diagnose' && inputs\.mode != 'worker-inventory'/);
  assert.match(paired,/inputs\.mode != 'worker-inventory'/);
  assert.match(cloudflare,/inputs\.mode != 'worker-domains'/);
  assert.match(turso,/inputs\.mode != 'worker-domains'/);
  assert.match(paired,/inputs\.mode != 'worker-domains'/);
  assert.match(cloudflare,/inputs\.mode != 'd1-analytics-probe'/);
  assert.match(turso,/inputs\.mode != 'd1-analytics-probe'/);
  assert.match(paired,/inputs\.mode != 'd1-analytics-probe'/);
  assert.match(cloudflare,/inputs\.mode != 'd1-analytics-observe'/);
  assert.match(turso,/inputs\.mode != 'd1-analytics-observe'/);
  assert.match(paired,/inputs\.mode != 'd1-analytics-observe'/);
});

test("custom-domain workflow reads only the dedicated domains endpoint under Cloudflare read access",()=>{
  const job=block("worker-domains");
  assert.match(job,/inputs\.mode == 'worker-domains'/);
  assert.match(job,/inputs\.execute == false/);
  assert.match(job,/environment: turso-news-canary-cloudflare-read/);
  assert.match(job,/secrets\.CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(job,/secrets\.D1_EXPORT_TOKEN/);
  assert.match(job,/D1_TURSO_EXECUTE: 'false'/);
  assert.match(job,/D1_TURSO_WORKER_DOMAINS_ONLY: 'true'/);
  assert.match(job,/WORKER_DOMAINS_REPORT_FILE: worker-domains\.json/);
  assert.match(job,/node scripts\/inventory-cloudflare-workers\.mjs/);
  assert.doesNotMatch(job,/preflight|wrangler d1 export|\/d1\/database\/[^\s]+\/query|TURSO_SYNC_AUTH_TOKEN|\.batch\(/);
});

test("the confirmed D1 analytics probe is isolated to one fixed SELECT and Cloudflare-read credentials",()=>{
  assert.match(workflow,/analytics_probe_confirmed:[\s\S]*default: false[\s\S]*type: boolean/);
  assert.match(probeJob,/inputs\.mode == 'd1-analytics-probe'/);
  assert.match(probeJob,/inputs\.analytics_probe_confirmed == true/);
  assert.match(probeJob,/inputs\.execute == false/);
  assert.match(probeJob,/environment: turso-news-canary-cloudflare-read/);
  assert.match(probeJob,/secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(probeJob,/vars\.D1_READ_ACCOUNT_ID/);
  assert.match(probeJob,/vars\.D1_READ_DATABASE_ID/);
  assert.match(probeJob,/D1_ANALYTICS_PROBE_CONFIRMED: 'true'/);
  assert.match(probeJob,/node scripts\/probe-d1-analytics\.mjs/);
  assert.match(probeJob,/always\(\)[\s\S]*hashFiles\('d1-analytics-probe\.json'\)/);
  assert.doesNotMatch(probeJob,/turso-news-canary-apply|D1_READ_TOKEN|D1_EXPORT_TOKEN|TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN|\.batch\(/);
});

test("the confirmed Analytics observation issues one GraphQL read only against the fixed read target",()=>{
  assert.match(workflow,/analytics_observation_confirmed:[\s\S]*default: false[\s\S]*type: boolean/);
  assert.match(analyticsObservation,/inputs\.mode == 'd1-analytics-observe'/);
  assert.match(analyticsObservation,/inputs\.analytics_observation_confirmed == true/);
  assert.match(analyticsObservation,/inputs\.execute == false/);
  assert.match(analyticsObservation,/environment: turso-news-canary-cloudflare-read/);
  assert.match(analyticsObservation,/secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(analyticsObservation,/vars\.D1_READ_ACCOUNT_ID/);
  assert.match(analyticsObservation,/vars\.D1_READ_DATABASE_ID/);
  assert.match(analyticsObservation,/D1_ANALYTICS_OBSERVATION_CONFIRMED: 'true'/);
  assert.match(analyticsObservation,/node scripts\/observe-d1-analytics\.mjs/);
  assert.match(analyticsObservation,/always\(\)[\s\S]*hashFiles\('d1-analytics-observation\.json'\)/);
  assert.doesNotMatch(analyticsObservation,/turso-news-canary-apply|D1_READ_TOKEN|D1_EXPORT_TOKEN|TURSO_SYNC_AUTH_TOKEN|TURSO_PRIVATE_AUTH_TOKEN|\/d1\/database\/[^\s]+\/query|\.batch\(/);
});

test("the required candidate audit runs the bounded Cloudflare read-only regression tests",()=>{
  assert.match(independenceAudit,/Test bounded Cloudflare read-only modes[\s\S]*inventory-cloudflare-workers\.test\.mjs[\s\S]*probe-d1-analytics\.test\.mjs[\s\S]*observe-d1-analytics\.test\.mjs[\s\S]*diagnose-cloudflare-readonly\.test\.mjs[\s\S]*run-d1-export-equivalence\.test\.mjs[\s\S]*probe-d1-turso-export-targets\.test\.mjs[\s\S]*verify-d1-turso-export-equivalence\.test\.mjs[\s\S]*turso-batch-workflow\.test\.mjs/);
});

test("inventory reads official zone routes, Worker settings and Cron endpoints and sanitizes secret bindings",async()=>{
  const calls=[];
  const payloads=new Map([
    ["/client/v4/zones?account.id=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&name=docentetuc.com.ar&per_page=50&page=1",{result:[{id:"zone-1",name:"docentetuc.com.ar"}],result_info:{total_pages:1},success:true}],
    ["/client/v4/zones/zone-1/workers/routes",{result:[
      {id:"r1",pattern:"docentetuc.com.ar/api/*",script:"docentetuc-sources-1-2"},
      {id:"r2",pattern:"docentetuc.com.ar/fdci/*",script:"docentetuc-fdci-receiver-1-1"},
      {id:"r3",pattern:"docentetuc.example/other/*",script:"other-worker"}],success:true}],
  ]);
  const fetcher=async(url,init={})=>{
    const parsed=new URL(url);calls.push({path:parsed.pathname+parsed.search,method:init.method||"GET"});
    let payload=payloads.get(parsed.pathname+parsed.search);
    if(!payload&&parsed.pathname.endsWith("/settings"))payload={success:true,result:{
      bindings:[{name:"DB",type:"d1"},{name:"PRIVATE_TOKEN",type:"secret_text",text:"never-print-this"},{name:"LEGACY_SYNC_PAUSED",type:"plain_text",text:"true"}],
      compatibility_date:"2026-05-15",compatibility_flags:["nodejs_compat"],limits:{cpu_ms:50}}};
    if(!payload&&parsed.pathname.endsWith("/schedules"))payload={success:true,result:{schedules:[{cron:"*/5 * * * *"}]}};
    if(!payload&&parsed.pathname.endsWith("/deployments"))payload={success:true,result:{deployments:[{created_on:"2026-12-05T00:00:00Z",versions:[{number:4,percentage:100}]}]}};
    if(!payload&&parsed.pathname.endsWith("/subdomain"))payload={success:true,result:{enabled:true,previews_enabled:false}};
    if(!payload)throw Error(`unexpected official API request ${parsed.pathname}`);
    return new Response(JSON.stringify(payload),{status:200,headers:{"content-type":"application/json"}});
  };
  const report=await inventoryCloudflareWorkers({account:"a".repeat(32),token:"synthetic-token-not-output",fetcher});
  assert.deepEqual(report.zoneLookup,{status:200,matched:1},JSON.stringify({calls,zoneLookup:report.zoneLookup}));
  assert.deepEqual(report.workers.map(item=>item.name),D1_TRANSITION_WORKERS);
  const sources = report.workers.find(item=>item.name==="docentetuc-sources-1-2");
  const fdci = report.workers.find(item=>item.name==="docentetuc-fdci-receiver-1-1");
  assert.deepEqual(sources.routes,[{zone:"docentetuc.com.ar",pattern:"docentetuc.com.ar/api/*"}]);
  assert.deepEqual(fdci.routes,[{zone:"docentetuc.com.ar",pattern:"docentetuc.com.ar/fdci/*"}]);
  assert.deepEqual(sources.cron,["*/5 * * * *"]);
  assert.deepEqual(sources.configuration.bindings,[{name:"DB",type:"d1"},{name:"PRIVATE_TOKEN",type:"secret_text"},{name:"LEGACY_SYNC_PAUSED",type:"plain_text"}]);
  assert.equal(JSON.stringify(report).includes("never-print-this"),false);
  assert.equal(JSON.stringify(report).includes("synthetic-token-not-output"),false);
  assert.ok(calls.some(call=>call.path.startsWith("/client/v4/zones?account.id=")));
  assert.ok(calls.some(call=>call.path==="/client/v4/zones/zone-1/workers/routes"&&call.method==="GET"));
  assert.ok(calls.some(call=>call.path.endsWith("/settings")&&call.method==="GET"));
  assert.ok(calls.some(call=>call.path.endsWith("/schedules")&&call.method==="GET"));
  assert.ok(calls.every(call=>call.method==="GET"));
  assert.equal(report.execution.mutationAttempted,false);
});
