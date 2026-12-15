import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflows = ["fdci", "sime", "juntas", "cenet", "infd"];

test("los cinco importadores siguen manuales y sin calendario activo", () => {
  for (const source of workflows) {
    const yaml = readFileSync(new URL(`../.github/workflows/${source}-import.yml`, import.meta.url), "utf8");
    assert.match(yaml, /^  workflow_dispatch:/m, source);
    assert.doesNotMatch(yaml, /^\s+schedule:/m, source);
    assert.match(yaml, /contents: read/, source);
    assert.match(yaml, /cancel-in-progress: false/, source);
  }
});

test("FDCI automático queda inactivo por variable, rama, entorno, schedule y freno de historial", () => {
  const yaml = readFileSync(new URL("../.github/workflows/fdci-automation.yml", import.meta.url), "utf8");
  assert.match(yaml, /#\s+-\s+cron: '17 11,23 \* \* \*'/);
  assert.doesNotMatch(yaml, /^\s+schedule:/m);
  assert.match(yaml, /vars\.FDCI_AUTOMATION_ENABLED == 'true'/);
  assert.match(yaml, /vars\.FDCI_CPU_TRACKING_VERIFIED == 'true'/);
  assert.match(yaml, /github\.event\.repository\.default_branch/);
  assert.match(yaml, /environment: fdci-automation/);
  assert.match(yaml, /group: fdci-import\r?\n  cancel-in-progress: false/);
  assert.match(yaml, /permissions:\r?\n  contents: read\r?\n  actions: read/);
  assert.match(yaml, /scripts\/fdci-automation-history\.mjs/);
  assert.match(yaml, /FDCI_AUTOMATION_BOOTSTRAP_SHA/);
  assert.match(yaml, /FDCI_AUTOMATION_RECOVERY_RUN_ID/);
  assert.match(yaml, /github\.event_name == 'schedule'/);
  assert.match(yaml, /github\.actor_id == '296786704'/);
  assert.match(yaml, /FDCI_SCOPE: active/);
  assert.doesNotMatch(yaml, /FDCI_SCOPE: \$\{\{ inputs\.scope \}\}/);
  assert.match(yaml, /actions\/checkout@[a-f0-9]{40}/);
  assert.match(yaml, /actions\/setup-node@[a-f0-9]{40}/);
  assert.doesNotMatch(yaml, /actions\/checkout@v4|actions\/setup-node@v4/);
});

test("FDCI automático reutiliza el gateway acotado, verifica destino/SHA y no expone secretos al checkout", () => {
  const yaml = readFileSync(new URL("../.github/workflows/fdci-automation.yml", import.meta.url), "utf8");
  assert.match(yaml, /test "\$IMPORT_GATEWAY_ORIGIN" = https:\/\/docentetuc-import-1-2\.possee41\.workers\.dev/);
  assert.match(yaml, /test "\$IMPORT_GATEWAY_DATABASE_NAME" = docentetuc-private-prod/);
  assert.match(yaml, /test "\$IMPORT_GATEWAY_DATABASE_ID" = 01a2452c-0001-7f7d-b98b-1f14f978b606/);
  assert.match(yaml, /FDCI_AUTOMATION_APPROVED_SHA/);
  assert.match(yaml, /test "\$\(git rev-parse HEAD\)" = "\$APPROVED_SHA"/);
  assert.match(yaml, /IMPORT_GATE_TTL_SECONDS: '600'/);
  assert.match(yaml, /FDCI_MAX_REQUESTS: '6'/);
  assert.match(yaml, /FDCI_MAX_PUBLICATIONS: '2'/);
  assert.match(yaml, /FDCI_PAUSE_MS: '400'/);
  assert.match(yaml, /FDCI_DELTA_ENABLED: 'false'/);
  assert.match(yaml, /FDCI_CPU_OBSERVATION: \$\{\{ \(github\.event_name == 'workflow_dispatch' && 'external_dashboard'\) \|\| 'not_approved' \}\}/);
  assert.doesNotMatch(yaml, /^\s+FDCI_CPU_OBSERVATION: external_dashboard/m);
  assert.match(yaml, /timeout-minutes: 5/);
  assert.match(yaml, /node --experimental-strip-types scripts\/fdci-automation\.mjs \| tee fdci-automation-result\.json/);
  const checkout = yaml.slice(yaml.indexOf("actions/checkout@"), yaml.indexOf("actions/setup-node@"));
  assert.doesNotMatch(checkout, /secrets\./);
  assert.match(checkout, /persist-credentials: false/);
  assert.match(yaml, /Safe result summary/);
  assert.match(yaml, /suspended: /);
  assert.ok(yaml.indexOf("scripts/fdci-automation-history.mjs") < yaml.indexOf("scripts/fdci-automation.mjs"));
});

test("el workflow manual FDCI conserva su protección y destino Turso privado", () => {
  const yaml = readFileSync(new URL("../.github/workflows/fdci-gateway-import.yml", import.meta.url), "utf8");
  assert.match(yaml, /^  workflow_dispatch:/m);
  assert.doesNotMatch(yaml, /^\s+schedule:/m);
  assert.match(yaml, /environment: fdci-pilot/);
  assert.match(yaml, /scripts\/import-gate\.mjs preflight/);
  assert.match(yaml, /scripts\/import-gate\.mjs run/);
  assert.match(yaml, /scripts\/import-gate\.mjs close/);
  assert.match(yaml, /IMPORT_GATE_TTL_SECONDS: '600'/);
  assert.match(yaml, /if: always\(\)/);
  assert.match(yaml, /set -o pipefail/);
  assert.match(yaml, /tee fdci-import\.json/);
  assert.match(yaml, /complete sweep claimed: no/);
  const jobEnv = yaml.slice(yaml.indexOf("    env:"), yaml.indexOf("    steps:"));
  assert.doesNotMatch(jobEnv, /secrets\./);
  assert.match(yaml, /test "\$IMPORT_REF" = "\$APPROVED_SHA"/);
  assert.match(yaml, /FDCI_MAX_REQUESTS: '6'/);
  assert.match(yaml, /FDCI_MAX_PUBLICATIONS: '2'/);
  assert.match(yaml, /FDCI_PAUSE_MS: '400'/);
  assert.doesNotMatch(yaml, /options:.*full|d321e722/);
  assert.match(yaml, /test "\$IMPORT_GATEWAY_DATABASE_NAME" = docentetuc-private-prod/);
  assert.match(yaml, /test "\$IMPORT_GATEWAY_DATABASE_ID" = 01a2452c-0001-7f7d-b98b-1f14f978b606/);
});

test("el build Linux se dispara solo en la rama aislada, sin secretos ni despliegue", () => {
  const yaml = readFileSync(new URL("../.github/workflows/build-1.2-linux.yml", import.meta.url), "utf8");
  assert.match(yaml, /^  push:\r?\n    branches: \[feat\/1\.2-sync-integration\]/m);
  assert.match(yaml, /^  workflow_dispatch:/m);
  assert.doesNotMatch(yaml, /^\s+schedule:/m);
  assert.match(yaml, /pnpm install --frozen-lockfile/);
  assert.match(yaml, /pnpm build/);
  assert.doesNotMatch(yaml, /secrets\.|wrangler deploy|D1_DATABASE_ID/);
});
