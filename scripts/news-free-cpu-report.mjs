// Read-only Cloudflare GraphQL report for one Worker's native invocation CPU.
// It does not deploy or write anything. Requires a token with analytics access:
//   $env:CLOUDFLARE_API_TOKEN='...'
//   node scripts/news-free-cpu-report.mjs --script docentetuc-news-canary-1-2 --since 2026-11-29T20:00:00Z --until 2026-11-29T21:00:00Z
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const account = option('--account', process.env.CLOUDFLARE_ACCOUNT_ID || '6bbc3dae7e111660f0c835677ceffb69');
const script = option('--script', '');
const since = option('--since', '');
const until = option('--until', new Date().toISOString());
const token = process.env.CLOUDFLARE_API_TOKEN || '';
if (!token) throw new Error('CLOUDFLARE_API_TOKEN_REQUIRED');
if (!script || !Number.isFinite(Date.parse(since)) || !Number.isFinite(Date.parse(until)))
  throw new Error('SCRIPT_AND_WINDOW_REQUIRED');

const quantiles = ['cpuTimeP50', 'cpuTimeP75', 'cpuTimeP90', 'cpuTimeP99', 'cpuTimeP999'];
const buildQuery = (fields) => `query($account:String!,$script:String!,$start:Time!,$end:Time!){
  viewer { accounts(filter:{accountTag:$account}) { workersInvocationsAdaptive(limit:10000,
    filter:{scriptName:$script,datetime_geq:$start,datetime_leq:$end}) {
      sum { requests errors subrequests }
      quantiles { ${fields.join(' ')} }
      dimensions { scriptName }
    } } } }`;

async function run(fields) {
  const response = await fetch('https://api.cloudflare.com/client/v4/graphql', { method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: buildQuery(fields), variables: { account, script, start: since, end: until } }) });
  return { response, payload: await response.json().catch(() => null) };
}

let fields = quantiles;
let { response, payload } = await run(fields);
// Older accounts may not expose P999; retry with the documented set.
if (payload?.errors?.some((error) => /cpuTimeP999/.test(JSON.stringify(error)))) {
  fields = quantiles.slice(0, 4);
  ({ response, payload } = await run(fields));
}
if (!response.ok || payload?.errors?.length) {
  console.error(JSON.stringify({ http: response.status, errors: payload?.errors ?? null }));
  process.exit(1);
}
const rows = payload?.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive ?? [];
const requests = rows.reduce((total, row) => total + Number(row.sum?.requests || 0), 0);
const errors = rows.reduce((total, row) => total + Number(row.sum?.errors || 0), 0);
const cpu = (key) => rows.map((row) => row.quantiles?.[key]).filter((value) => Number.isFinite(value));
const worst = (key) => cpu(key).length ? Math.max(...cpu(key)) : null;
console.log(JSON.stringify({ script, since, until, buckets: rows.length, requests, errors,
  cpuMicroseconds: { p50: worst('cpuTimeP50'), p75: worst('cpuTimeP75'), p90: worst('cpuTimeP90'),
    p99: worst('cpuTimeP99'), p999: worst('cpuTimeP999') },
  p999Available: fields.includes('cpuTimeP999') }, null, 2));
if (errors > 0) process.exitCode = 1;
