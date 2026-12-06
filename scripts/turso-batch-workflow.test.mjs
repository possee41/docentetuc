import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inventoryCloudflareWorkers } from "./inventory-cloudflare-workers.mjs";
import { D1_TRANSITION_WORKERS } from "./d1-transition-manifest.mjs";

const workflow=readFileSync(new URL("../.github/workflows/turso-public-catalog-migrate.yml",import.meta.url),"utf8");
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
const workerInventory=block("worker-inventory");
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

test("diagnose is Apply-protected and cannot enter a write job",()=>{
  assert.match(workflow,/options: \[diagnose, worker-inventory, worker-domains, catalog, migrate, rollback-before-cutover, rollback-after-cutover\]/);
  assert.match(identity,/MODE" == "diagnose" \|\| "\$MODE" == "worker-inventory" \|\| "\$MODE" == "worker-domains"[\s\S]*?EXECUTE" == "false"/);
  assert.match(paired,/if: inputs\.mode != 'diagnose'/);
  assert.match(diagnose,/if: \$\{\{ !cancelled\(\) && needs\.identity\.result == 'success'/);
  assert.equal((diagnose.match(/if: \$\{\{ !cancelled\(\)/g) || []).length,3);
  assert.doesNotMatch(diagnose,/if: !cancelled\(\)/);
  assert.doesNotMatch(diagnose,/if: always\(\)/);
  assert.match(diagnose,/inputs\.execute == false/);
  assert.match(diagnose,/environment: turso-news-canary-apply/);
  assert.match(diagnose,/D1_TURSO_EXECUTE: 'false'/);
  assert.match(diagnose,/D1_EXPORT_TOKEN: \$\{\{ secrets\.D1_EXPORT_TOKEN \}\}/);
  assert.match(diagnose,/TURSO_PRIVATE_AUTH_TOKEN: \$\{\{ secrets\.TURSO_PRIVATE_AUTH_TOKEN \}\}/);
  assert.match(diagnose,/TURSO_PUBLIC_AUTH_TOKEN: \$\{\{ secrets\.TURSO_SYNC_AUTH_TOKEN \}\}/);
  assert.match(diagnose,/CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.D1_EXPORT_TOKEN \}\}/);
  assert.match(diagnose,/diagnose-d1-turso-migration\.mjs/);
  assert.doesNotMatch(diagnose,/wrangler d1 export|d1:migrate-to-turso|run-public-catalog-turso-transfer|executeMultiple|\.batch\(/);
  assert.doesNotMatch(diagnose,/needs:.*paired-preflight/);
  assert.match(workflow,/inputs\.mode == 'migrate' \|\| inputs\.mode == 'rollback-before-cutover' \|\| inputs\.mode == 'rollback-after-cutover'/);
});

test("worker inventory is a separately bounded, Apply-protected read-only workflow job",()=>{
  assert.match(workerInventory,/inputs\.mode == 'worker-inventory'/);
  assert.match(workerInventory,/inputs\.execute == false/);
  assert.match(workerInventory,/environment: turso-news-canary-apply/);
  assert.match(workerInventory,/secrets\.D1_EXPORT_TOKEN/);
  assert.match(workerInventory,/D1_TURSO_EXECUTE: 'false'/);
  assert.match(workerInventory,/node scripts\/inventory-cloudflare-workers\.mjs/);
  assert.doesNotMatch(workerInventory,/wrangler d1 export|\/d1\/database\/[^\s]+\/query|TURSO_SYNC_AUTH_TOKEN|\.batch\(/);
  assert.match(cloudflare,/if: inputs\.mode != 'worker-inventory'/);
  assert.match(turso,/if: inputs\.mode != 'worker-inventory'/);
  assert.match(paired,/inputs\.mode != 'worker-inventory'/);
  assert.match(cloudflare,/inputs\.mode != 'worker-domains'/);
  assert.match(turso,/inputs\.mode != 'worker-domains'/);
  assert.match(paired,/inputs\.mode != 'worker-domains'/);
});

test("custom-domain workflow reads only the dedicated domains endpoint under Apply",()=>{
  const job=block("worker-domains");
  assert.match(job,/inputs\.mode == 'worker-domains'/);
  assert.match(job,/inputs\.execute == false/);
  assert.match(job,/environment: turso-news-canary-apply/);
  assert.match(job,/secrets\.D1_EXPORT_TOKEN/);
  assert.match(job,/D1_TURSO_EXECUTE: 'false'/);
  assert.match(job,/D1_TURSO_WORKER_DOMAINS_ONLY: 'true'/);
  assert.match(job,/WORKER_DOMAINS_REPORT_FILE: worker-domains\.json/);
  assert.match(job,/node scripts\/inventory-cloudflare-workers\.mjs/);
  assert.doesNotMatch(job,/preflight|wrangler d1 export|\/d1\/database\/[^\s]+\/query|TURSO_SYNC_AUTH_TOKEN|\.batch\(/);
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
