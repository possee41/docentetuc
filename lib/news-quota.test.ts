import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { reserveNewsCandidateQuota } from "./news-quota.ts";
import type { CommunityDatabase } from "./community.ts";

function database() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(readFileSync(new URL("../migrations/0036_news_sync_status.sql", import.meta.url), "utf8"));
  const db = { prepare(sql: string) { return { bind(...args: (string | number | null)[]) {
    return { first: async <T>() => raw.prepare(sql).get(...args) as T | null };
  } }; } } as unknown as CommunityDatabase;
  return { raw, db };
}

test("News quota reserves at most ten candidate attempts per UTC day and resets atomically", async () => {
  const { raw, db } = database();
  try {
    const day = new Date("2026-12-02T11:00:00.000Z");
    for (let i = 0; i < 10; i++) {
      const reservation = await reserveNewsCandidateQuota(db, 1, day);
      assert.equal(reservation?.daily_candidate_attempts, i + 1);
    }
    assert.equal((await reserveNewsCandidateQuota(db, 1, day)) ?? null, null);
    assert.equal(Number(raw.prepare("SELECT daily_candidate_attempts FROM news_sync_status WHERE id=1").get()?.daily_candidate_attempts), 10);
    assert.equal((await reserveNewsCandidateQuota(db, 1, new Date("2026-12-03T00:00:00.000Z")))?.daily_candidate_attempts, 1);
    await assert.rejects(reserveNewsCandidateQuota(db, 6, day), /NEWS_QUOTA_RESERVATION_INVALID/);
  } finally { raw.close(); }
});
