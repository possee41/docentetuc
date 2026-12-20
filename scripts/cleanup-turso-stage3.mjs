import assert from "node:assert/strict";

const databaseUrl = process.env.TURSO_DATABASE_URL;
const writeToken = process.env.TURSO_INIT_AUTH_TOKEN;
if (!databaseUrl || !writeToken) throw new Error("TURSO_TEST_CREDENTIALS_REQUIRED");

const { createClient } = await import("@libsql/client");
const client = createClient({ url: databaseUrl, authToken: writeToken });
try {
  const found = await client.execute({
    sql: "SELECT DISTINCT substr(id,1,instr(id,':pub:')-1) AS run_id FROM publications WHERE id LIKE 'stage3-%:pub:%' LIMIT 11",
  });
  assert.ok(found.rows.length <= 10, "TOO_MANY_SYNTHETIC_RUNS_TO_CLEAN_AUTOMATICALLY");
  const prefixes = found.rows.map(row => String(row.run_id ?? ""));
  for (const prefix of prefixes) assert.match(prefix, /^stage3-\d{13}-[0-9a-f]{8}$/);

  const removed = [];
  for (const prefix of prefixes) {
    const pubLike = `${prefix}:pub:%`;
    const padronLike = `padrones:${prefix}:%`;
    const newsLike = `${prefix}:news:%`;
    const counts = await client.execute({
      sql: `SELECT
        (SELECT count(*) FROM publications WHERE id LIKE ? OR id LIKE ?) AS publications,
        (SELECT count(*) FROM news_items WHERE id LIKE ?) AS news,
        (SELECT count(*) FROM news_sources WHERE news_item_id LIKE ?) AS sources,
        (SELECT count(*) FROM juntas_document_revisions WHERE publication_id LIKE ?) AS revisions`,
      args: [pubLike, padronLike, newsLike, newsLike, padronLike],
    });
    const count = counts.rows[0];
    const pubCount = Number(count?.publications ?? 0);
    const newsCount = Number(count?.news ?? 0);
    const sourceCount = Number(count?.sources ?? 0);
    const revisionCount = Number(count?.revisions ?? 0);
    assert.ok(pubCount <= 10_000 && newsCount <= 100 && sourceCount <= 100 && revisionCount <= 1,
      "SYNTHETIC_CLEANUP_ROW_LIMIT_EXCEEDED");

    const tx = await client.transaction("write");
    try {
      await tx.batch([
        { sql: "DELETE FROM juntas_document_revisions WHERE publication_id LIKE ?", args: [padronLike] },
        { sql: "DELETE FROM news_sources WHERE news_item_id LIKE ?", args: [newsLike] },
        { sql: "DELETE FROM news_items WHERE id LIKE ?", args: [newsLike] },
        { sql: "DELETE FROM publications WHERE id LIKE ?", args: [pubLike] },
        { sql: "DELETE FROM publications WHERE id LIKE ?", args: [padronLike] },
      ], "write");
      await tx.commit();
      removed.push({ prefix, publications: pubCount, news: newsCount, sources: sourceCount, revisions: revisionCount });
    } catch (error) {
      await tx.rollback().catch(() => {});
      throw error;
    }
  }
  console.log(JSON.stringify({ staleSyntheticRunsFound: prefixes.length, removed }));
} finally {
  client.close();
}
