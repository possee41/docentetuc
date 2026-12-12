import { pathToFileURL } from "node:url";
import { collectSimePublications } from "../lib/sime-collector.ts";
import { prepareSimeImport } from "../lib/sime-import.ts";
import { sourceErrorCode } from "../lib/publication-lifecycle.ts";
import { resolveSimeDeferred, emptyBoardCursors } from './sime-maintenance.mjs';

async function request(url, token, fetcher, body) {
  const send = () => fetcher(url, { method: body ? "POST" : "GET", headers: {
    Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}),
  }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
  // A single retry is allowed only for the read-only metadata page. Writes are
  // never retried: an ambiguous batch must stop and be reviewed by the runner.
  let response;
  try { response = await send(); }
  catch (error) { if (body) throw error; response = await send(); }
  if (!response.ok && !body && [502, 503, 504].includes(response.status)) {
    try { await response.body?.cancel(); } catch { /* the retry is independent */ }
    response = await send();
  }
  if (!response.ok) throw new Error(`SIME_RECEIVER_HTTP_${response.status}`);
  const result = await response.json();
  if (body && result.ok !== true) throw new Error("SIME_RECEIVER_ACK_INVALID");
  return result;
}

const ALL_JUNTAS = [1, 2, 3, 4];
const MAX_ITEMS_PER_RUN = 1000;

// The first productive pass runs bounded: a Junta subset, an item limit and a
// resume point taken from the previous run output. Defaults never widen it.
export function parseSimeOptions(config = {}) {
  const rawJuntas = config.SIME_IMPORT_JUNTAS ?? "1,2,3,4";
  const juntas = String(rawJuntas).split(",").map((value) => Number(value.trim()));
  if (!juntas.length || juntas.length > ALL_JUNTAS.length || new Set(juntas).size !== juntas.length ||
      juntas.some((id) => !ALL_JUNTAS.includes(id))) throw new Error("SIME_IMPORT_OPTIONS_INVALID");
  const limit = config.SIME_IMPORT_LIMIT === undefined ? 50 : Number(config.SIME_IMPORT_LIMIT);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ITEMS_PER_RUN) throw new Error("SIME_IMPORT_OPTIONS_INVALID");
  const resumeAfter = config.SIME_IMPORT_RESUME_AFTER || "";
  if (resumeAfter && !/^sime:\d+$/.test(resumeAfter)) throw new Error("SIME_IMPORT_OPTIONS_INVALID");
  return { juntas: juntas.sort((a, b) => a - b), limit, resumeAfter };
}

export async function runSimeImport({ endpoint, token, sourceFetch = fetch, receiverFetch = fetch, now = new Date(),
  juntas = ALL_JUNTAS, limit = Number.POSITIVE_INFINITY, resumeAfter = "", maintenance = undefined }) {
  let url;
  try { url = new URL(endpoint); } catch { throw new Error("SIME_IMPORT_CONFIGURATION_INVALID"); }
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1")) ||
      url.pathname !== "/api/internal/sime-import" || !/^[A-Za-z0-9_-]{32,}$/.test(token)) throw new Error("SIME_IMPORT_CONFIGURATION_INVALID");
  const selected = [...new Set(juntas)].sort((a, b) => a - b);
  if (!selected.length || selected.some((id) => !ALL_JUNTAS.includes(id)) ||
      !(limit === Number.POSITIVE_INFINITY || Number.isInteger(limit) && limit >= 1 && limit <= MAX_ITEMS_PER_RUN) ||
      (resumeAfter && !/^sime:\d+$/.test(resumeAfter))) throw new Error("SIME_IMPORT_CONFIGURATION_INVALID");
  if (maintenance && (selected.length !== 4 || resumeAfter || limit !== Number.POSITIVE_INFINITY)) throw Error('SIME_MAINTENANCE_FULL_READ_REQUIRED');
  const previous = new Map();
  let cursor = "";
  do {
    const page = await request(`${endpoint}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, token, receiverFetch);
    if (!Array.isArray(page.items) || page.items.length > 25 || (page.nextCursor && page.nextCursor === cursor)) throw new Error("SIME_PREVIOUS_PAGE_INVALID");
    for (const row of page.items) {
      if (!/^sime:\d+$/.test(row.id) || typeof row.metadata !== "string") throw new Error("SIME_PREVIOUS_ROW_INVALID");
      previous.set(row.id, { metadata: row.metadata });
    }
    cursor = page.nextCursor || "";
  } while (cursor);
  if (maintenance) for (const row of Object.values(maintenance.queue || {}))
    if (!previous.has(row.id)) previous.set(row.id,{metadata:row.metadata});
  await request(endpoint, token, receiverFetch, { mode: "start" });
  let created = 0, updated = 0, unchanged = 0, queries = 0, rowsRead = 0, rowsWritten = 0;
  try {
    const discovered = new Map();
    const detailCursors = {...emptyBoardCursors(),...maintenance?.detailCursors};
    const listed = new Set();
    const boards = Object.fromEntries(ALL_JUNTAS.map(board=>[board,false])),boardErrors=[];
    let complete = true;
    for (const juntaId of selected) {
      try {
        const result = await collectSimePublications(previous, sourceFetch, now, [juntaId], maintenance ? detailCursors[juntaId] : undefined);
        if (maintenance && result.detailCursor !== undefined) detailCursors[juntaId]=result.detailCursor;
        boards[juntaId]=result.complete===true;
        if (maintenance && !result.complete) {complete=false;boardErrors.push({board:juntaId,code:'SIME_DETAIL_INCOMPLETE'});continue;}
        for (const id of result.listedIds || []) listed.add(id);
        // A repeated id keeps the last Junta snapshot, as the sequential batches did.
        for (const item of result.items) {
          if (maintenance && discovered.has(item.id) && discovered.get(item.id).junta !== item.junta) throw Error('SIME_SOURCE_IDENTITY_CONFLICT');
          if (!maintenance || !maintenance.queue?.[item.id] || listed.has(item.id)) discovered.set(item.id, item);
        }
        complete &&= result.complete;
      } catch (error) { if(error?.message==='SIME_SOURCE_IDENTITY_CONFLICT')throw error;
        complete = false;boards[juntaId]=false;boardErrors.push({board:juntaId,code:sourceErrorCode(error)}); }
    }
    const deferred = maintenance ? await resolveSimeDeferred(maintenance.queue || {},listed,maintenance.deferredCursors,sourceFetch,now,boards,previous) : null;
    for (const item of deferred?.items || []) discovered.set(item.id,item);
    // A failed Junta cannot block healthy siblings. Never infer removals from a partial traversal.
    // Deterministic id order makes the limit and the resume point reproducible.
    const ordered = [...discovered.values()].sort((a, b) => Number(a.id.slice(5)) - Number(b.id.slice(5)));
    const floor = resumeAfter ? Number(resumeAfter.slice(5)) : -1;
    const pending = ordered.filter((item) => Number(item.id.slice(5)) > floor);
    const batch = pending.slice(0, limit);
    const truncated = pending.length > batch.length;
    for (const item of batch) {
      const row = await prepareSimeImport(item, now);
      const ack = await request(endpoint, token, receiverFetch, { mode: "batch", items: [row] });
      if (ack.received !== 1 || ack.created + ack.updated + ack.unchanged !== 1) throw new Error("SIME_RECEIVER_ACK_INVALID");
      created += ack.created; updated += ack.updated; unchanged += ack.unchanged;
      queries += ack.queries; rowsRead += ack.rowsRead; rowsWritten += ack.rowsWritten;
    }
    if (!complete && !maintenance) throw new Error("SIME_PARTIAL_SOURCE");
    const result = { discovered: pending.length, created, updated, unchanged, queries, rowsRead, rowsWritten,
      resumedAfter: resumeAfter || null, nextResumeAfter: truncated ? batch.at(-1).id : "", truncated,
      ...(maintenance ? {maintenance:{boards,boardErrors,detailCursors,deferredCursors:deferred?.cursors||maintenance.deferredCursors||emptyBoardCursors(),deferredErrors:deferred?.errors||[],historicalVerified:deferred?.items.length||0,historicalIds:(deferred?.items||[]).map(r=>r.id)}} : {}) };
    // Only a full scan of the four Juntas, started from the beginning and without
    // truncation, may advance sync_state to OK. Bounded runs stay PARTIAL so a
    // later run never treats an incomplete catalog as the source of truth.
    if (!complete || truncated || resumeAfter || selected.length !== ALL_JUNTAS.length) return { ...result, completed: false };
    await request(endpoint, token, receiverFetch, { mode: "finish", complete: true, count: batch.length });
    return { ...result, completed: true };
  } catch (error) {
    try { await request(endpoint, token, receiverFetch, { mode: "error", code: error?.message === "SIME_PARTIAL_SOURCE" ? "PARTIAL" : sourceErrorCode(error) }); } catch { /* The original failure remains authoritative. */ }
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runSimeImport({ endpoint: process.env.SIME_IMPORT_URL || "", token: process.env.SIME_IMPORT_SECRET || "",
      ...parseSimeOptions(process.env) });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error("SIME_IMPORT_FAILED", sourceErrorCode(error));
    process.exitCode = 1;
  }
}
