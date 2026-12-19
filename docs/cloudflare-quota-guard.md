# Cloudflare quota guard

Production imports must pass the reusable `cloudflare-quota-gate.yml` job from
the same workflow revision. It reads account-wide D1, Workers, and D1 storage
Analytics for the current UTC day. Missing groups, incomplete groups, stale
data (older than 30 minutes), request errors, or insufficient reserved headroom
fail closed. The Cloudflare token is used only in the protected GitHub
environment and is never written to logs or artifacts.

The productive runner loads `cloudflare-quota-runtime-guard.mjs` from the
workflow revision while keeping its approved runtime SHA pinned. It counts
Workers calls and acknowledged D1 row reads/writes, blocks before a request when
the remaining budget cannot cover the bounded request allowance, and stops on
missing or excessive per-request metrics. News has no row-count acknowledgement;
its receiver accepts one candidate per call and the source runner is capped at
five candidates, for which the guard reserves a conservative per-candidate
allowance.

For direct D1 REST workflows, the guard also rejects broad read statements
before sending them unless they use a bounded key selector or one of the small,
fixed control tables. In particular, notification queries that filter only on
status/date and scan a queue remain blocked until they are rewritten around a
bounded indexed cursor. The per-request metric check is an additional stop
condition; it does not replace this pre-request query-shape check.

## Before a recovery

1. Run the manual, read-only **Cloudflare account analytics read** workflow on
   `fix/navigation-community-1.1`. Do not dispatch a source import as a quota
   check.
2. Require `safeToStart: true`, fresh D1 and Workers observations, complete D1
   storage data, and positive headroom after the run, web, concurrency, and
   analytics-lag reserves. Treat `NO_DATA` as unknown, never as zero.
3. Keep only one source enabled and dispatch one operation with its narrowest
   supported scope. The account-wide workflow concurrency serializes the jobs;
   `cancel-in-progress: false` prevents new runs from terminating one in
   progress. The worker lease expires after ten minutes if an operator cancels
   a runner before its cleanup completes.
4. Inspect the run result and then read Analytics again before enabling the
   next source. Any quota guard error, missing per-operation D1 metrics,
   uncertain write, or failed lease close stops the recovery sequence for
   manual review.

## Recovery order

With fresh headroom and the source switches still disabled by default, recover
one at a time in this order: Comunicados (100,000 read-row cap), FDCI (one
commission), INFoD, CeNET, Noticias (at most five candidates), Juntas, and SIME
last. SIME stays last because a previous audit used 3,408,126 D1 reads; its
first recovery must use its strict five-item production selection and a
50,000-row preflight/runtime reservation. Re-run Analytics after every
operation; never batch recoveries into one approval.

This workflow guard is an operational reservation and fail-closed control. The
runtime guard is not a Cloudflare account limit; its effectiveness depends on
the receiver returning D1 metadata and its existing single-request SQL paths
remaining bounded. If that contract changes, disable the source until the
receiver and cap are reviewed again.
