# SIME catalog query cost and release notes (2026-12-02)

## Candidate change

Based on production reference `c8116b278d371d0e46b4cdc9cdc3611b6bc6d90c`, this candidate incorporates the previously reviewed SIME pagination and uncertain-match change, then bounds catalog reads with the existing `idx_publications_source_external (source, external_id)` index. Pages remain capped at 120 rows examined and 20 results returned. A 60-second Cloudflare Cache API entry is used for the public page response when the Worker cache is available; cache misses and cache failures still use the same read-only D1 query.

The old query ordered by `id` while filtering by `source` and `kind`; because no matching composite index existed, it could walk unrelated publication rows for each API page. The new cursor query filters SIME vacancies by `source` and `kind`, keysets on `external_id`, and orders by the indexed external ID. Existing SIME ingestion maps official numeric IDs to both `id = sime:<id>` and `external_id = <id>`; the UI cursor keeps that established `sime:<id>` form. No schema change or migration is required.

## Local evidence

- SQLite `EXPLAIN QUERY PLAN` test confirms use of `idx_publications_source_external`.
- Synthetic catalog test traverses 501 records without duplicates, verifies final/active and junta/character/search filters, and confirms all 500 non-expired notices remain reachable.
- Focused SIME and personalized catalog tests pass: 5/5.
- TypeScript check passes.
- No production D1 query, write, import, workflow change, or deployment was performed for this candidate.

## Production observations (read-only evidence gathered before local changes)

- The official source returned 438 unique current IDs across the four juntas (45, 318, 37, 38) for the audited period; all seven list fields were present. The persisted D1 set was not reconciled during this continuation because the account had already incurred a large read-only query and remaining daily read quota could not be safely established.
- The GitHub Actions daily production workflow was already active with SIME enabled. The latest artifact available for review described a partial run (`completed=false`, 48 processed, 668 pending) and therefore is not evidence of a complete current catalog. The workflow definition was not changed; a temporary SIME-only variable pause is recorded below.
- A prior audit query consumed 3,408,126 D1 rows read and zero rows written. Analytics lagged during the audit; no additional production DB reads were made afterward.

## Quota incident follow-up (read-only Analytics and GitHub state)

- Cloudflare Analytics sampled at `2026-12-02T04:23Z` reported 8,494,337 account-wide rows read and 78,204 written for the UTC day. The production D1 database accounted for 7,959,128 reads / 44 writes; a separate PublicSnapshot canary database accounted for 534,995 reads / 78,160 writes. This is well above the Free read allowance and creates a real risk that D1-backed production paths will be throttled or unavailable until reset.
- D1 Insights' highest read groups were: a notice-key lookup query, 3,303,070 rows across 626 executions (5,276 average); a scalar-count diagnostics query, 1,567,720 across 101 (15,521 average); and publication JSON serialization, 1,024,948 across 64 (16,014 average). These recurring queries are not SIME. The top-100 Insights snapshot did not surface the exact one-off 3,408,126-row audit statement, so its literal SQL was not independently recovered from Analytics. The recorded execution metadata and the earlier command review identify its structural cause: repeated scalar aggregates over the same unbounded publications/CTE set, which rescanned rows instead of sharing a materialized result. The statement made no writes.
- The workflow's SIME schedule flag was temporarily set to `false` at `2026-12-02T04:15:53Z`, before the next scheduled run. No workflow run was active or queued. The workflow itself remains active and global daily sync remains enabled; INFoD and CeNET flags were left unchanged. Restore the SIME flag only after quota headroom and a complete, bounded recovery plan are established.
- State branch `daily-state-production-sime` at commit `d221975d04e0fe42a444f6861a06e28e2c13dd9c` has generation 971, cursor `sime:145185`, 668 queued records, no active owner/in-flight lease, not halted, last scheduled day `2026-11-30`, and no recorded complete success timestamp. The run's four Junta board traversals were all marked complete, with 24 SIME source requests, 48 processed items, 428 D1 rows written, and the lease closed; the source run itself remained incomplete.
- Comparing that preserved queue with the official December 2026 list (438 unique IDs: 45/318/37/38 by Junta) shows 342 pending IDs in the current list and 326 outside it. The 326 non-current queue records are retained historical work (300 marked `cerrada`, 26 `vigente`); they must not be removed. The checkpoint has 35 current-list IDs in its confirmed map and 61 in neither its current queue nor that map. This is checkpoint evidence only, not proof of whether those 61 rows exist in D1.

## Guarded future reconciliation

`scripts/sime-reconciliation-query.mjs` now builds exact-key `SELECT` statements only. It rejects invalid or duplicate IDs, splits input into batches of at most 50, forces `idx_publications_source_external`, and never executes the query. `lib/sime-reconciliation-query.test.ts` verifies the index plan, read-only shape, and batch cap against local SQLite. Do not invoke a remote D1 query until Analytics shows sufficient headroom for the web reserve and an operator has established the current UTC usage window.

## Release boundary

This commit is a review candidate only. It does not change workflow definitions, checkpoints, D1 data, migrations, PublicSnapshot, Capacitaciones, Comunicados, Noticias, or production Worker versions. The reversible GitHub variable pause described above is operational state outside the commit. Before any production rollout, reconcile the 438 official IDs with the persisted SIME set using the guarded query generator after quota headroom is proven, then run a single approved validation and verify integrity.
