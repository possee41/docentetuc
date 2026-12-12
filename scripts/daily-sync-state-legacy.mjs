// Public-source progress only. No Cloudflare token, SQL, artifact expiry or implicit reset.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
export const DAILY_REPOSITORY = "possee41/docentetuc";
export const DAILY_SOURCES = ["sime", "infd", "cenet", "juntas", "news"];
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const blob = bytes => createHash("sha1").update(`blob ${Buffer.byteLength(bytes)}\0`).update(bytes).digest("hex");
const hex = /^[a-f0-9]{40}$/;
export const SIME_JUNTAS = ["Inicial y Primaria", "Secundaria", "Técnica, Agrotécnica y No Formal", "Superior, Especial y Artística"];
const emptySimeCursors = () => Object.fromEntries(SIME_JUNTAS.map((_, i) => [i+1, ""]));
const validCursors = c => c && Object.keys(c).sort().join() === '1,2,3,4' &&
  Object.values(c).every(id => typeof id === 'string' && (id === '' || /^sime:\d{1,15}$/.test(id)));
const validBoards = c => c && Object.keys(c).sort().join() === '1,2,3,4' && Object.values(c).every(v=>typeof v==='boolean');
export const sealDailyState = data => ({ data, sha256: hash(JSON.stringify(data)) });
export function initialDailyState(source, codeSha, environment = 'canary') {
  if (!DAILY_SOURCES.includes(source) || !hex.test(codeSha) || !['canary','production'].includes(environment)) throw Error("DAILY_STATE_IDENTITY_INVALID");
  return sealDailyState({ format: 1, repository: DAILY_REPOSITORY, source, codeSha, generation: 0,
    ...(environment === 'production' ? { environment } : {}),
    confirmed: {}, queue: {}, cursor: "", owner: null, expiresAt: null, inFlight: null, halted: false,
    lastAttemptAt: null, lastSuccessAt: null, pending: 0 });
}
export function validateDailyState(state, source, codeSha) {
  const d = state?.data;
  if (!d || Buffer.byteLength(JSON.stringify(state)) > 8_000_000 || state.sha256 !== hash(JSON.stringify(d)) || d.format !== 1 || d.repository !== DAILY_REPOSITORY ||
      d.source !== source || !DAILY_SOURCES.includes(source) || d.codeSha !== codeSha || !hex.test(codeSha) ||
      !Number.isSafeInteger(d.generation) || d.generation < 0 || typeof d.halted !== "boolean" ||
      !d.confirmed || Array.isArray(d.confirmed) || typeof d.confirmed !== "object" ||
      Object.entries(d.confirmed).some(([id, h]) => !id || id.length > 260 || !/^[a-f0-9]{64}$/.test(h)) ||
      !d.queue || Array.isArray(d.queue) || typeof d.queue !== "object" || Object.entries(d.queue).some(([id, row]) =>
        id !== row?.id || !id || id.length > 260 || !/^[a-f0-9]{64}$/.test(row.contentHash)) ||
      !Number.isSafeInteger(d.pending) || d.pending < 0 || typeof d.cursor !== "string" ||
      [d.lastAttemptAt, d.lastSuccessAt, d.expiresAt].some(v => v !== null && (typeof v !== "string" || !Number.isFinite(Date.parse(v)))) ||
      d.owner !== null && !/^[A-Za-z0-9_-]{1,100}$/.test(d.owner) ||
      (d.owner === null) !== (d.expiresAt === null) ||
      d.inFlight !== null && (typeof d.inFlight !== "object" || !["start", "batch", "finish", "checkpoint"].includes(d.inFlight.mode)) ||
      d.simeCursors !== undefined && (source !== "sime" || !d.simeCursors || Object.keys(d.simeCursors).sort().join() !== "1,2,3,4" ||
        Object.values(d.simeCursors).some(id => typeof id !== "string" || id !== "" && !/^sime:\d{1,15}$/.test(id))) ||
      d.recoveryRunId !== undefined && (source !== "sime" || !/^[1-9]\d*$/.test(d.recoveryRunId)))
    throw Error("DAILY_STATE_INVALID");
  if (source === 'sime' && (d.pending !== Object.keys(d.queue).length ||
      d.lastScheduledDay !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(d.lastScheduledDay) ||
      d.simeMaintenance !== undefined && (!validCursors(d.simeMaintenance.detailCursors) || !validCursors(d.simeMaintenance.deferredCursors) ||
        !Array.isArray(d.simeMaintenance.deferredErrors) || d.simeMaintenance.deferredErrors.some(e=>!/^sime:\d{1,15}$/.test(e.id)||!Number.isInteger(e.board)||e.board<1||e.board>4||!/^SIME_DEFERRED_[A-Z_]+$/.test(e.code)))))
    throw Error('DAILY_SIME_PROGRESS_INVALID');
  return state;
}

// Same Contents API CAS approach as the proven FDCI store, on a separate fixed branch.
// contents:write is repository-wide; branch restrictions here are code controls, not token scope.
export function createDailyGitStore({ source, codeSha, token, fetcher = fetch, environment = 'canary' }) {
  initialDailyState(source, codeSha, environment);
  if (!token) throw Error("DAILY_GITHUB_TOKEN_REQUIRED");
  const branch = `daily-state-${environment === 'production' ? 'production-' : ''}${source}`, path = `${source}.json`;
  const scoped = state => { validateDailyState(state, source, codeSha); if ((state.data.environment ?? 'canary') !== environment) throw Error('DAILY_STATE_ENVIRONMENT_MISMATCH'); return state; };
  const base = `https://api.github.com/repos/${DAILY_REPOSITORY}`;
  const request = (route, method = "GET", body) => fetcher(base + route, { method, redirect: "error",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github.object+json", "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000) });
  const decode = async item => {
    const revision = item.sha;
    if (!hex.test(revision) || item.path !== path || item.type !== "file" || !Number.isSafeInteger(item.size) || item.size < 0 || item.size > 8_000_000)
      throw Error("DAILY_STATE_PROVENANCE_INVALID");
    if (item.encoding === "none") {
      const response = await request(`/git/blobs/${revision}`);
      if (!response.ok) throw Error("DAILY_STATE_BLOB_UNAVAILABLE");
      item = await response.json();
    }
    if (item.encoding !== "base64" || typeof item.content !== "string") throw Error("DAILY_STATE_ENCODING_INVALID");
    const bytes = Buffer.from(item.content, "base64");
    if (bytes.length > 8_000_000 || blob(bytes) !== revision) throw Error("DAILY_STATE_CHECKSUM_INVALID");
    return { revision, state: scoped(JSON.parse(bytes.toString("utf8"))) };
  };
  const load = async () => {
    const r = await request(`/contents/${path}?ref=${branch}`);
    if (!r.ok) throw Error(r.status === 404 ? "DAILY_STATE_MISSING_NO_RESET" : `DAILY_STATE_READ_${r.status}`);
    return decode(await r.json());
  };
  const write = async (previous, state) => {
    const content = JSON.stringify(state) + "\n", proposed = blob(content);
    const confirm = async () => { const actual = await load(); if (actual.revision !== proposed) throw Error("DAILY_STATE_WRITE_UNCERTAIN"); return actual; };
    let r;
    try { r = await request(`/contents/${path}`, "PUT", { branch, sha: previous.revision,
      message: `${source} progress ${state.data.generation}`, content: Buffer.from(content).toString("base64") }); }
    catch { return confirm(); } // Read back only; never retry the write.
    if (r.status >= 500) return confirm(); // GET only: never repeat an ambiguous Git write.
    if (!r.ok) throw Error([409, 422].includes(r.status) ? "DAILY_STATE_CONFLICT" : `DAILY_STATE_WRITE_${r.status}`);
    let result; try { result = await r.json(); } catch { return confirm(); }
    if (result.content?.sha !== proposed) throw Error("DAILY_STATE_WRITE_UNCERTAIN");
    return { revision: proposed, state };
  };
  const save = async (previous, state) => {
    scoped(previous.state); scoped(state);
    if (!hex.test(previous.revision) || state.data.generation !== previous.state.data.generation + 1) throw Error("DAILY_STATE_TRANSITION_INVALID");
    return write(previous, state);
  };
  // A reviewed runtime transition or a reconciliation is the only operation
  // allowed to change codeSha. It must still be chained to the exact previous
  // revision and must validate under the new SHA; normal progress never can.
  const saveTransition = async (previous, state) => {
    scoped(previous.state);
    if (!hex.test(previous.revision) || !state?.data || state.data.codeSha === previous.state.data.codeSha ||
        state.data.generation !== previous.state.data.generation + 1) throw Error("DAILY_STATE_TRANSITION_INVALID");
    validateDailyState(state, source, state.data.codeSha);
    if ((state.data.environment ?? 'canary') !== environment) throw Error('DAILY_STATE_ENVIRONMENT_MISMATCH');
    const runtime = state.data.runtimeTransitions?.at(-1);
    const reconciliation = state.data.reconciliationReview;
    const linked = runtime?.previousCodeSha === previous.state.data.codeSha && runtime?.previousChecksum === previous.state.sha256 ||
      reconciliation?.previousCodeSha === previous.state.data.codeSha && reconciliation?.previousChecksum === previous.state.sha256;
    if (!linked) throw Error("DAILY_STATE_TRANSITION_INVALID");
    return write(previous, state);
  };
  return { load, save, saveTransition, branch, path };
}

export async function runDailyBatch({ store, source, codeSha, owner, collect, send, limit = 50, now = new Date(), recoveryRunId,
  check = () => {}, redistribute = false, scheduleDay }) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(owner) || !Number.isInteger(limit) || limit < 1 || limit > 50) throw Error("DAILY_OPTIONS_INVALID");
  let previous = await store.load();
  validateDailyState(previous.state, source, codeSha);
  let d = structuredClone(previous.state.data);
  if (d.halted || d.inFlight) throw Error("DAILY_HALTED_REVIEW_REQUIRED");
  if (d.owner && Date.parse(d.expiresAt) > now.getTime()) throw Error("DAILY_BUSY");
  if (scheduleDay !== undefined && (source !== 'sime' || !/^\d{4}-\d{2}-\d{2}$/.test(scheduleDay) || d.lastScheduledDay === scheduleDay)) throw Error('SIME_DAILY_ALREADY_ATTEMPTED_OR_INVALID');
  if (redistribute && (source !== 'sime' || limit > 48)) throw Error('SIME_MAINTENANCE_LIMIT_INVALID');
  if (recoveryRunId !== undefined && (source !== 'sime' || !/^[1-9]\d*$/.test(recoveryRunId) || d.recoveryRunId))
    throw Error('DAILY_RECOVERY_ALREADY_USED_OR_INVALID');
  const persist = async patch => {
    const next = sealDailyState({ ...d, ...patch, generation: d.generation + 1 });
    previous = await store.save(previous, next); d = structuredClone(previous.state.data);
  };
  const duration = source === 'sime' ? 600_000 : 1_800_000;
  await persist({ owner, expiresAt: new Date(now.getTime() + duration).toISOString(), lastAttemptAt: now.toISOString(),
    ...(recoveryRunId ? { recoveryRunId } : {}), ...(scheduleDay ? {lastScheduledDay:scheduleDay} : {}) });
  const deadline = performance.now() + duration;
  const write = async payload => {
    if (performance.now() >= deadline) throw Error("DAILY_LEASE_EXPIRED");
    check();
    // Persist intent BEFORE any potentially ambiguous receiver request.
    await persist({ inFlight: { mode: payload.mode, id: payload.items?.[0]?.id ?? null } });
    const ack = await send(payload);
    if (ack?.ok !== true || payload.mode === "batch" && (ack.received !== 1 ||
        ![ack.created, ack.updated, ack.unchanged].every(n => Number.isSafeInteger(n) && n >= 0) || ack.created + ack.updated + ack.unchanged !== 1))
      throw Error("DAILY_RECEIVER_ACK_INVALID");
    if (source === 'sime' && payload.mode === 'batch' && !['queries','rowsRead','rowsWritten'].every(k => Number.isSafeInteger(ack[k]) && ack[k] >= 0))
      throw Error('DAILY_RECEIVER_ACK_INVALID');
    return ack;
  };
  const totals = { created: 0, updated: 0, unchanged: 0 }, metrics = { queries: 0, rowsRead: 0, rowsWritten: 0 };
  const byJunta = Object.fromEntries(SIME_JUNTAS.map((_,i) => [i+1,{created:0,updated:0,unchanged:0}]));
  let processed = 0;
  try {
    const snapshot = await collect(structuredClone(d)); // Validate source/board completeness before any receiver write.
    const partialSime = redistribute && source === 'sime' && validBoards(snapshot.maintenance?.boards) && Object.values(snapshot.maintenance.boards).some(Boolean);
    if (redistribute && snapshot.maintenance?.boards && (!validBoards(snapshot.maintenance.boards)||snapshot.complete!==Object.values(snapshot.maintenance.boards).every(Boolean))) throw Error('SIME_SOURCE_COMPLETENESS_INVALID');
    if ((snapshot.complete !== true && !partialSime) || !Array.isArray(snapshot.items)) {
      const error=Error('DAILY_SOURCE_INCOMPLETE');
      if(source==='sime'&&snapshot.maintenance)error.diagnostics={maintenance:snapshot.maintenance};
      throw error;
    }
    const items = new Map();
    for (const row of snapshot.items) {
      if (typeof row.id !== "string" || !/^[A-Za-z0-9:_-]{1,260}$/.test(row.id) ||
          ["__proto__", "constructor", "prototype"].includes(row.id) || !/^[a-f0-9]{64}$/.test(row.contentHash) ||
          items.has(row.id) && items.get(row.id).contentHash !== row.contentHash)
        throw Error("DAILY_SOURCE_CONFLICT");
      items.set(row.id, row);
    }
    if (partialSime && snapshot.items.some(row=>snapshot.maintenance.boards[SIME_JUNTAS.indexOf(row.junta)+1]!==true)) throw Error('SIME_INCOMPLETE_BOARD_WRITE_FORBIDDEN');
    const ordered = [...items.values()].sort((a, b) => a.id.localeCompare(b.id, "en"));
    const backlog = { ...d.queue };
    for (const row of ordered) {
      if (d.confirmed[row.id] === row.contentHash) delete backlog[row.id];
      else backlog[row.id] = row; // Latest complete observation supersedes an older pending version.
    }
    const pending = Object.values(backlog).sort((a, b) => a.id.localeCompare(b.id, "en"));
    let queue = [...pending.filter(row => row.id > d.cursor), ...pending.filter(row => row.id <= d.cursor)], deferred = 0;
    if (source === 'sime') {
      if (limit < 4 || pending.some(row => !/^sime:\d{1,15}$/.test(row.id) || row.externalId !== row.id.slice(5) || !SIME_JUNTAS.includes(row.junta))) throw Error('DAILY_SIME_JUNTA_INVALID');
      const cursors = d.simeCursors || emptySimeCursors(), eligible = pending.filter(row => items.has(row.id));
      deferred = pending.length - eligible.length; // Keep absent pending rows, but never publish their old snapshot.
      const verifiedHistory = new Set(snapshot.maintenance?.historicalIds || []);
      const boards = SIME_JUNTAS.map((junta, i) => {
        const rows = eligible.filter(row => row.junta === junta).sort((a,b) => Number(a.externalId) - Number(b.externalId));
        const after = Number(cursors[i+1]?.slice(5) || -1);
        const rotated = [...rows.filter(row => Number(row.externalId) > after), ...rows.filter(row => Number(row.externalId) <= after)];
        if (!redistribute) return rotated;
        const verified = rotated.filter(r=>verifiedHistory.has(r.id));
        const historical = rotated.filter(r=>!verifiedHistory.has(r.id)&&['CLOSED','EXPIRED'].includes(r.normalizedStatus));
        const relevant = rotated.filter(r=>!verifiedHistory.has(r.id)&&!['CLOSED','EXPIRED'].includes(r.normalizedStatus));
        // One reserved history slot prevents starvation; the rest prioritizes current/upcoming offers.
        const reserved = verified.length ? 0 : 1;
        return [...verified,...historical.slice(0,reserved),...relevant,...historical.slice(reserved)];
      });
      const allocations = boards.map(rows=>rows.splice(0,Math.floor(limit/4)));
      if (redistribute) for (let slots=limit-allocations.reduce((n,r)=>n+r.length,0);slots>0 && boards.some(r=>r.length);)
        for (let i=0;i<4 && slots>0;i++) if (boards[i].length) { allocations[i].push(boards[i].shift());slots--; }
      queue = allocations.flat();
    }
    const health = snapshot.health ? { health: snapshot.health } : {};
    await persist({ queue: backlog, pending: pending.length,
      ...(source === 'sime' && snapshot.maintenance ? {simeMaintenance:{...snapshot.maintenance,attemptedAt:now.toISOString(),
        sourceCheckedAt:snapshot.complete===true?now.toISOString():d.simeMaintenance?.sourceCheckedAt||null}} : {}) });
    await write({ mode: "start", ...health }); await persist({ inFlight: null, pending: pending.length });
    for (const row of queue.slice(0, limit)) {
      const ack = await write({ mode: "batch", items: [row] });
      for (const key of Object.keys(totals)) totals[key] += ack[key];
      processed++;
      if (source === 'sime') {
        for (const key of Object.keys(metrics)) metrics[key] += ack[key];
        for (const key of Object.keys(totals)) byJunta[SIME_JUNTAS.indexOf(row.junta)+1][key] += ack[key];
      }
      const remaining = { ...d.queue }; delete remaining[row.id];
      await persist({ inFlight: null, confirmed: { ...d.confirmed, [row.id]: row.contentHash }, queue: remaining, cursor: row.id, pending: d.pending - 1,
        ...(source === 'sime' ? { simeCursors: { ...(d.simeCursors || emptySimeCursors()), [SIME_JUNTAS.indexOf(row.junta)+1]: row.id } } : {}) });
    }
    const complete = d.pending === 0 && snapshot.complete === true;
    if (complete) {
      await write({ mode: "finish", complete: true, count: ordered.length, ...health });
      await persist({ inFlight: null, lastSuccessAt: now.toISOString(), cursor: "" });
    }
    const lastRun = {owner,at:now.toISOString(),processed,pending:d.pending,completed:complete,...totals,...metrics,byJunta};
    await persist({ owner: null, expiresAt: null, ...(source === 'sime' ? {lastRun} : {}) });
    return { source, examined: ordered.length, processed: Math.min(queue.length, limit), pending: d.pending, completed: complete,
      ...totals, lastSuccessAt: d.lastSuccessAt, cursor: d.cursor,
      ...(source === 'sime' ? { ...metrics, byJunta, simeCursors: d.simeCursors || emptySimeCursors(), deferred,maintenance:d.simeMaintenance } : {}) };
  } catch (error) {
    // A source failure before writes can resume tomorrow. An uncertain receiver write cannot.
    const code = /^[A-Z0-9_]+$/.test(error?.message || '') ? error.message : 'SIME_DAILY_FAILED';
    const lastRun = {owner,at:now.toISOString(),processed,pending:d.pending,completed:false,...totals,...metrics,byJunta,code,uncertainId:d.inFlight?.id || null};
    const integrityError = source === 'sime' && ['SIME_SOURCE_IDENTITY_CONFLICT','SIME_DEFERRED_IDENTITY_MISMATCH','SIME_DEFERRED_CACHE_INVALID','SIME_DEFERRED_IDENTITY_INVALID','SIME_SOURCE_COMPLETENESS_INVALID','SIME_INCOMPLETE_BOARD_WRITE_FORBIDDEN'].includes(code);
    await persist({ owner: null, expiresAt: null, halted: Boolean(d.inFlight)||integrityError, ...(source === 'sime' ? {lastRun} : {}) });
    if (source === 'sime') error.diagnostics = {...error.diagnostics,lastRun};
    throw error;
  }
}

// Juntas retains its own D1 checkpoints; Git provides the same durable suspension gate.
export async function runDailyCheckpoint({ store, codeSha, owner, operation, now = new Date() }) {
  const previous = await store.load(); validateDailyState(previous.state, "juntas", codeSha);
  const d = previous.state.data;
  if (d.halted || d.inFlight) throw Error("DAILY_HALTED_REVIEW_REQUIRED");
  if (d.owner && Date.parse(d.expiresAt) > now.getTime()) throw Error("DAILY_BUSY");
  let claimed = await store.save(previous, sealDailyState({ ...d, generation: d.generation + 1, owner,
    expiresAt: new Date(now.getTime() + 1_800_000).toISOString(), inFlight: { mode: "checkpoint" }, lastAttemptAt: now.toISOString() }));
  try {
    const result = await operation();
    claimed = await store.save(claimed, sealDailyState({ ...claimed.state.data, generation: claimed.state.data.generation + 1,
      owner: null, expiresAt: null, inFlight: null, pending: result.completed ? 0 : 1,
      lastSuccessAt: result.completed ? now.toISOString() : d.lastSuccessAt }));
    return { ...result, lastSuccessAt: claimed.state.data.lastSuccessAt };
  } catch (error) {
    await store.save(claimed, sealDailyState({ ...claimed.state.data, generation: claimed.state.data.generation + 1,
      owner: null, expiresAt: null, halted: true }));
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "seed-local") throw Error("DAILY_STATE_OPERATION_INVALID");
  const [, , , source, codeSha, output, environment = 'canary'] = process.argv;
  if (!output) throw Error("DAILY_STATE_OUTPUT_REQUIRED");
  writeFileSync(output, JSON.stringify(initialDailyState(source, codeSha, environment)) + "\n", { flag: "wx" });
}
