import { pathToFileURL } from "node:url";
// Read-only guard: refuse a manual Comunicados run when the D1 Free daily
// read/write budget is already close to exhaustion. It only queries Cloudflare
// GraphQL analytics; it never reads or writes D1 data.
const DEFAULT_ACCOUNT = "6bbc3dae7e111660f0c835677ceffb69";
const DEFAULT_DATABASE = "baaf5886-0123-4948-96da-aa7106424549";
const DEFAULT_MAX_READ = 4_500_000;
const DEFAULT_MAX_WRITE = 80_000;

export function evaluateD1Budget({ rowsRead, rowsWritten, maxRead = DEFAULT_MAX_READ, maxWrite = DEFAULT_MAX_WRITE }) {
  const read = Number(rowsRead), write = Number(rowsWritten);
  if (!Number.isFinite(read) || read < 0 || !Number.isFinite(write) || write < 0) {
    return { ok: false, rowsRead: null, rowsWritten: null, maxRead, maxWrite, reason: "ANALYTICS_INVALID" };
  }
  const ok = read < maxRead && write < maxWrite;
  return { ok, rowsRead: read, rowsWritten: write, maxRead, maxWrite,
    readHeadroom: Math.max(0, maxRead - read), writeHeadroom: Math.max(0, maxWrite - write) };
}

export function sumD1AnalyticsGroups(groups, { limit = 10_000 } = {}) {
  if (!Array.isArray(groups)) throw Error("ANALYTICS_INVALID");
  if (groups.length >= limit) throw Error("ANALYTICS_GROUP_LIMIT_REACHED");
  return groups.reduce((total, group) => {
    const rowsRead = Number(group?.sum?.rowsRead);
    const rowsWritten = Number(group?.sum?.rowsWritten);
    if (!Number.isFinite(rowsRead) || rowsRead < 0 || !Number.isFinite(rowsWritten) || rowsWritten < 0) {
      throw Error("ANALYTICS_INVALID");
    }
    total.rowsRead += rowsRead;
    total.rowsWritten += rowsWritten;
    return total;
  }, { rowsRead: 0, rowsWritten: 0 });
}

const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 && args[index + 1] ? args[index + 1] : fallback; };
const today = new Date().toISOString().slice(0, 10);
const since = option("--since", `${today}T00:00:00Z`);
const until = option("--until", new Date().toISOString());
const maxRead = Number(option("--max-read", DEFAULT_MAX_READ));
const maxWrite = Number(option("--max-write", DEFAULT_MAX_WRITE));
const account = option("--account", process.env.CLOUDFLARE_ACCOUNT_ID || DEFAULT_ACCOUNT);
const database = option("--database", process.env.CLOUDFLARE_D1_DATABASE_ID || DEFAULT_DATABASE);
const token = process.env.CLOUDFLARE_API_TOKEN || "";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!token) throw Error("CLOUDFLARE_API_TOKEN_REQUIRED");
    if (!Number.isFinite(maxRead) || !Number.isFinite(maxWrite) || maxRead <= 0 || maxWrite <= 0) throw Error("BUDGET_INVALID");
    const groupLimit = 10_000;
    const query = `query($account:String!,$database:String!,$since:Time!,$until:Time!){
      viewer { accounts(filter:{accountTag:$account}) {
        d1QueriesAdaptiveGroups(limit:${groupLimit}, filter:{databaseId:$database,datetime_geq:$since,datetime_leq:$until}) {
          count sum { rowsRead rowsWritten }
        }
      } }
    }`;
    const response = await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: { account, database, since, until } }) });
    const payload = await response.json();
    if (!response.ok || payload.errors?.length) throw Error("ANALYTICS_FAILED");
    const groups = payload.data?.viewer?.accounts?.[0]?.d1QueriesAdaptiveGroups || [];
    const totals = sumD1AnalyticsGroups(groups, { limit: groupLimit });
    const result = { since, until, ...evaluateD1Budget({ ...totals, maxRead, maxWrite }) };
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error?.message || "D1_BUDGET_CHECK_FAILED");
    process.exitCode = 2;
  }
}
