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
- The GitHub Actions daily production workflow was already active with SIME enabled. The latest artifact available for review described a partial run (`completed=false`, 48 processed, 668 pending) and therefore is not evidence of a complete current catalog. Automation was not modified.
- A prior audit query consumed 3,408,126 D1 rows read and zero rows written. Analytics lagged during the audit; no additional production DB reads were made afterward.

## Release boundary

This commit is a local review candidate only. It does not change automation, checkpoints, D1 data, migrations, PublicSnapshot, Capacitaciones, Comunicados, Noticias, or production Worker versions. Before any production rollout, reconcile the 438 official IDs with the persisted SIME set using a measured, bounded read plan after quota has reset, then run a single approved validation and verify integrity.
