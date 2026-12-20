import { createClient } from "@libsql/client";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { markD1TursoCutover } from "./d1-turso-migration-runner.mjs";

const fail = code => { throw new Error(code); };
export async function recordD1TursoCutover(env = process.env) {
  if (env.D1_TURSO_CUTOVER_APPROVED !== "true") fail("D1_CUTOVER_APPROVAL_REQUIRED");
  const operationId = env.OPERATION_ID || "";
  if (!/^[A-Za-z0-9:_-]{6,100}$/.test(operationId)) fail("D1_MIGRATION_IDENTITY_INVALID");
  if (!env.TURSO_PRIVATE_DATABASE_URL || !env.TURSO_PRIVATE_AUTH_TOKEN) fail("D1_MIGRATION_CONFIGURATION_MISSING");
  const client = createClient({ url: env.TURSO_PRIVATE_DATABASE_URL, authToken: env.TURSO_PRIVATE_AUTH_TOKEN });
  try {
    const result = await markD1TursoCutover(client, { operationId, approved: true });
    return { operationId, ...result, credentialValuesIncluded: false };
  } finally { client.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(await recordD1TursoCutover())); }
  catch (error) { console.error(/^[A-Z0-9_:-]{1,120}$/.test(error?.message || "") ? error.message : "D1_CUTOVER_RECORD_FAILED"); process.exitCode = 1; }
}
