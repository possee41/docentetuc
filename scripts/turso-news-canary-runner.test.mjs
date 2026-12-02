import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("news runner blocks without protected environment approval before reading providers",()=>{
  const sha="a".repeat(40);
  const result=spawnSync(process.execPath,["scripts/run-news-turso-canary-page.mjs"],{encoding:"utf8",env:{...process.env,
    GITHUB_REPOSITORY:"possee41/docentetuc",GITHUB_REF:"refs/heads/candidate/turso-stage7-consolidated-20261202",
    GITHUB_SHA:sha,CANDIDATE_SHA:sha,TURSO_NEWS_CANARY_REVIEWED_SHA:sha,OPERATION_ID:"news-prod-canary-v1",
    NEWS_CANARY_ENTITY:"news_item",TURSO_CANARY_APPLY_APPROVED:"false"}});
  assert.equal(result.status,1);
  assert.match(result.stderr,/NEWS_CANARY_ENVIRONMENT_APPROVAL_REQUIRED/);
  assert.doesNotMatch(result.stdout+result.stderr,/Bearer\s+|libsql:\/\//i);
});

test("news runner rejects a commit different from the protected reviewed SHA",()=>{
  const result=spawnSync(process.execPath,["scripts/run-news-turso-canary-page.mjs"],{encoding:"utf8",env:{...process.env,
    GITHUB_REPOSITORY:"possee41/docentetuc",GITHUB_REF:"refs/heads/candidate/turso-stage7-consolidated-20261202",
    GITHUB_SHA:"a".repeat(40),CANDIDATE_SHA:"a".repeat(40),TURSO_NEWS_CANARY_REVIEWED_SHA:"b".repeat(40),
    OPERATION_ID:"news-prod-canary-v1",NEWS_CANARY_ENTITY:"news_item",TURSO_CANARY_APPLY_APPROVED:"true"}});
  assert.equal(result.status,1);
  assert.match(result.stderr,/NEWS_CANARY_SHA_NOT_APPROVED/);
});

test("news runner does not permit a second operation ID to reset the aggregate canary cap",()=>{
  const sha="a".repeat(40);
  const result=spawnSync(process.execPath,["scripts/run-news-turso-canary-page.mjs"],{encoding:"utf8",env:{...process.env,
    GITHUB_REPOSITORY:"possee41/docentetuc",GITHUB_REF:"refs/heads/candidate/turso-stage7-consolidated-20261202",
    GITHUB_SHA:sha,CANDIDATE_SHA:sha,TURSO_NEWS_CANARY_REVIEWED_SHA:sha,OPERATION_ID:"news-prod-canary-v2",
    NEWS_CANARY_ENTITY:"news_item",TURSO_CANARY_APPLY_APPROVED:"true"}});
  assert.equal(result.status,1);
  assert.match(result.stderr,/NEWS_CANARY_INPUT_INVALID/);
});
