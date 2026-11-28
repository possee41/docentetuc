import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const ACCOUNT_ID = '6bbc3dae7e111660f0c835677ceffb69';
export const CANARY_DO_TARGET = Object.freeze({
  worker: 'docentetuc-web-juntas-canary-1-2',
  namespaceId: 'fd5a575222df418ca357f59e87ab3183',
  logicalName: 'public-app-v1',
  identityPath: '/__fdci_public_snapshot_canary_identity',
});
const IDENTITY_URL = `https://${CANARY_DO_TARGET.worker}.possee41.workers.dev${CANARY_DO_TARGET.identityPath}`;
const ENDPOINT = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/workers/durable_objects/namespaces/${CANARY_DO_TARGET.namespaceId}/objects`;
const evidencePath = resolve('.wrangler/fdci-do-evidence');
const noApiErrors = body => body.errors === null || (Array.isArray(body.errors) && body.errors.length === 0);
const pageCursor = info => info.cursor || null;

function validateListPage(body, expectedCursor) {
  const requireField = (condition, field) => {
    if (!condition) throw new Error(field);
  };
  requireField(body?.success === true, 'success');
  requireField(noApiErrors(body), 'errors');
  requireField(Array.isArray(body.result), 'result');
  const info = body.result_info;
  requireField(info && Number.isInteger(info.count) && info.count === body.result.length, 'result_info.count');
  if (info.total_count !== undefined && info.total_count !== null)
    requireField(Number.isSafeInteger(info.total_count) && info.total_count >= 0, 'result_info.total_count');
  if (info.total_pages !== undefined && info.total_pages !== null)
    requireField(Number.isSafeInteger(info.total_pages) && info.total_pages >= 1, 'result_info.total_pages');
  if (info.cursor !== undefined && info.cursor !== null)
    requireField(typeof info.cursor === 'string', 'result_info.cursor');
  requireField(new URL(expectedCursor.url).searchParams.get('cursor') === expectedCursor.cursor, 'request.cursor');
  return info;
}

function validateIdentity(identity) {
  assert.equal(identity?.kind, 'fdci-canary-do-identity-v1');
  assert.equal(identity.worker, CANARY_DO_TARGET.worker);
  assert.equal(identity.namespaceId, CANARY_DO_TARGET.namespaceId);
  assert.equal(identity.bindingName, 'PUBLIC_SNAPSHOT');
  assert.equal(identity.logicalName, CANARY_DO_TARGET.logicalName);
  assert.match(identity.objectId || '', /^[a-f\d]{64}$/i);
  assert.equal(identity.runtimeName, CANARY_DO_TARGET.logicalName);
  assert.equal(identity.nameMatches, true);
  assert.equal(identity.derivedBy, 'env.PUBLIC_SNAPSHOT.idFromName');
  assert.deepEqual(identity.database, { name: 'docentetuc-sources-canary-1-2', id: '0979f2c2-0e96-4b5c-811b-adcccc2dbd6d', verified: true });
  assert.deepEqual(identity.effects, { doGet: false, doFetch: false, rpc: false, d1Writes: 0, doStorageWrites: 0 });
  return identity.objectId;
}

export async function verifyCanaryDoStorageEvidence(evidence) {
  assert.ok(evidence && evidence.kind === 'cloudflare-do-namespace-list-v1', 'Cloudflare DO API evidence is required');
  assert.equal(evidence.worker, CANARY_DO_TARGET.worker);
  assert.equal(evidence.namespaceId, CANARY_DO_TARGET.namespaceId);
  assert.equal(evidence.logicalName, CANARY_DO_TARGET.logicalName);
  assert.match(evidence.objectId || '', /^[a-f\d]{64}$/i, 'A pinned real Durable Object ID is required');
  assert.equal(evidence.hasStoredData, false, 'Durable Object storage is not confirmed empty');
  assert.ok(typeof evidence.evidenceFile === 'string' && typeof evidence.sha256 === 'string', 'Persisted inspector evidence is required');
  const payload = await readFile(evidence.evidenceFile);
  assert.equal(createHash('sha256').update(payload).digest('hex'), evidence.sha256, 'Inspector evidence checksum mismatch');
  const record = JSON.parse(payload);
  assert.equal(record.kind, evidence.kind);
  assert.equal(record.namespaceId, CANARY_DO_TARGET.namespaceId);
  assert.equal(record.logicalName, CANARY_DO_TARGET.logicalName);
  assert.equal(record.objectId, evidence.objectId);
  assert.deepEqual(record.identityEvidence, evidence.identityEvidence);
  const identityBytes = await readFile(record.identityEvidence.file);
  assert.equal(createHash('sha256').update(identityBytes).digest('hex'), record.identityEvidence.sha256, 'Runtime identity evidence checksum mismatch');
  const identityRecord = JSON.parse(identityBytes);
  assert.equal(identityRecord.requestUrl, IDENTITY_URL);
  assert.equal(identityRecord.http.status, 200);
  assert.deepEqual(JSON.parse(identityRecord.rawBody), identityRecord.response);
  assert.equal(validateIdentity(identityRecord.response), evidence.objectId);
  assert.equal(evidence.logicalIdMappingVerified, true);
  assert.equal(record.logicalIdMappingVerified, true);
  assert.equal(record.hasStoredData, false);
  assert.ok(Array.isArray(record.pages) && record.pages.length > 0, 'Complete API page evidence is required');
  const objects = [];
  let expectedCursor = null, totalCount = null, totalPages = null;
  for (const [index, page] of record.pages.entries()) {
    const url = new URL(page.requestUrl);
    assert.equal(url.origin + url.pathname, ENDPOINT);
    assert.equal(url.searchParams.get('limit'), '1000');
    assert.equal(url.searchParams.get('cursor'), expectedCursor);
    assert.equal(page.http.status, 200);
    let info;
    try { info = validateListPage(page.response, { url: page.requestUrl, cursor: expectedCursor }); }
    catch (error) { throw new Error(`DO evidence page ${index + 1} rejected field ${error.message}.`); }
    if (info.total_count !== undefined && info.total_count !== null) {
      if (totalCount === null) totalCount = info.total_count;
      else assert.equal(info.total_count, totalCount);
    }
    if (info.total_pages !== undefined && info.total_pages !== null) {
      if (totalPages === null) totalPages = info.total_pages;
      else assert.equal(info.total_pages, totalPages);
    }
    assert.deepEqual(JSON.parse(page.rawBody), page.response, 'Stored original response body differs from parsed response');
    objects.push(...page.response.result);
    expectedCursor = pageCursor(info);
    if (index < record.pages.length - 1) assert.ok(expectedCursor, 'Pagination stopped before all cursors were followed');
  }
  assert.equal(expectedCursor, null, 'Evidence stopped before the final page');
  if (totalCount !== null) assert.equal(totalCount, objects.length, 'API total_count does not match the complete inventory');
  if (totalPages !== null) assert.equal(totalPages, record.pages.length, 'API total_pages does not match the complete inventory');
  const matches = objects.filter(object => object.id === evidence.objectId);
  assert.equal(matches.length, 1, 'Pinned object must appear exactly once across all API pages');
  assert.equal(matches[0].hasStoredData, false, 'Cloudflare reports stored Durable Object data');
  return true;
}

export function createCanaryDoInspector({ token, canarySecret, namespaceId = CANARY_DO_TARGET.namespaceId,
  fetchImpl = globalThis.fetch, evidenceDir = evidencePath }) {
  assert.equal(namespaceId, CANARY_DO_TARGET.namespaceId, 'Only the authorized Canary namespace is allowed');
  assert.equal(typeof token, 'string');
  assert.ok(token.length > 0 && !/[\r\n]/.test(token), 'A valid Cloudflare API token is required');
  assert.equal(typeof canarySecret, 'string');
  assert.ok(canarySecret.length > 0 && !/[\r\n]/.test(canarySecret), 'The temporary Canary secret is required');
  assert.equal(typeof fetchImpl, 'function');

  return Object.freeze({
    async inspect() {
      let identityResponse;
      try {
        identityResponse = await fetchImpl(IDENTITY_URL, { method: 'POST', redirect: 'manual',
          headers: { 'X-DT-Canary-Secret': canarySecret } });
      } catch { throw new Error('Canary runtime identity request failed; DO identity is indeterminate.'); }
      if (!identityResponse || !Number.isInteger(identityResponse.status)) throw new Error('Canary runtime returned no usable HTTP response.');
      let identityRaw;
      try { identityRaw = await identityResponse.text(); } catch { throw new Error('Canary runtime identity response could not be read.'); }
      let identityBody;
      try { identityBody = JSON.parse(identityRaw); } catch { /* Archive the response before rejecting it. */ }
      const safeIdentity = JSON.parse(JSON.stringify({ rawBody: identityRaw, response: identityBody }).replaceAll(canarySecret, '[REDACTED]'));
      identityRaw = safeIdentity.rawBody;
      identityBody = safeIdentity.response;
      const identityRecord = { timestamp: new Date().toISOString(), requestUrl: IDENTITY_URL,
        http: { status: identityResponse.status, statusText: identityResponse.statusText, url: identityResponse.url || IDENTITY_URL },
        rawBody: identityRaw, response: identityBody ?? null };
      const identityLine = JSON.stringify(identityRecord).replaceAll(token, '[REDACTED]');
      const identityFile = join(evidenceDir, `runtime-identity-${randomUUID()}.json`);
      try {
        await mkdir(evidenceDir, { recursive: true });
        await writeFile(identityFile, identityLine, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      } catch { throw new Error('Canary runtime identity evidence could not be recorded.'); }
      if (identityResponse.status !== 200 || identityResponse.redirected || (identityResponse.url && identityResponse.url !== IDENTITY_URL))
        throw new Error(`Canary runtime identity returned HTTP ${identityResponse.status}; DO identity is indeterminate.`);
      const objectId = validateIdentity(identityBody);
      const identityBytes = Buffer.from(identityLine);
      const identityEvidence = { file: identityFile, sha256: createHash('sha256').update(identityBytes).digest('hex') };
      const pages = [], cursors = new Set();
      let cursor = null, totalCount = null, totalPages = null;
      do {
        if (pages.length >= 1000) throw new Error('Cloudflare DO pagination exceeded the safety cap; inventory is incomplete.');
        if (cursor && cursors.has(cursor)) throw new Error('Cloudflare DO pagination cursor repeated; inventory is incomplete.');
        if (cursor) cursors.add(cursor);
        const url = new URL(ENDPOINT);
        url.searchParams.set('limit', '1000');
        if (cursor) url.searchParams.set('cursor', cursor);
        let response;
        try {
          response = await fetchImpl(url, { method: 'GET', redirect: 'manual', headers: { authorization: `Bearer ${token}` } });
        } catch { throw new Error('Cloudflare DO inspector transport failed; inventory is indeterminate.'); }
        if (!response || !Number.isInteger(response.status)) throw new Error('Cloudflare DO inspector returned no usable HTTP response.');
        let rawBody;
        try { rawBody = await response.text(); } catch { throw new Error('Cloudflare DO response could not be read.'); }
        let body;
        try { body = JSON.parse(rawBody); } catch { /* Preserve the original body before rejecting it. */ }
        const safeBody = JSON.parse(JSON.stringify({ rawBody, body }).replaceAll(token, '[REDACTED]').replaceAll(canarySecret, '[REDACTED]'));
        rawBody = safeBody.rawBody;
        body = safeBody.body;
        const page = { timestamp: new Date().toISOString(), requestUrl: url.toString(), http: {
          status: response.status, statusText: response.statusText, url: response.url || url.toString(),
        }, rawBody, response: body ?? null };
        let line = JSON.stringify(page).replaceAll(token, '[REDACTED]').replaceAll(canarySecret, '[REDACTED]');
        try {
          await mkdir(evidenceDir, { recursive: true });
          await writeFile(join(evidenceDir, `page-${randomUUID()}.json`), line, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        } catch { throw new Error('Cloudflare DO evidence could not be recorded; stopping inspection.'); }
        if (response.status !== 200 || response.redirected || (response.url && response.url !== url.toString()))
          throw new Error(`Cloudflare DO API returned HTTP ${response.status}; inventory is indeterminate.`);
        let info;
        try { info = validateListPage(body, { url: url.toString(), cursor }); }
        catch (error) { throw new Error(`Cloudflare DO page ${pages.length + 1} rejected field ${error.message}.`); }
        if (info.total_count !== undefined && info.total_count !== null) {
          if (totalCount === null) totalCount = info.total_count;
          else if (totalCount !== info.total_count) throw new Error('Cloudflare DO inventory changed during pagination.');
        }
        if (info.total_pages !== undefined && info.total_pages !== null) {
          if (totalPages === null) totalPages = info.total_pages;
          else if (totalPages !== info.total_pages) throw new Error('Cloudflare DO inventory changed during pagination.');
        }
        if (body.result.some(item => !item || typeof item.id !== 'string' || typeof item.hasStoredData !== 'boolean'))
          throw new Error('Cloudflare DO API omitted object identity or storage state.');
        page.response = body;
        page.rawBody = rawBody;
        pages.push(page);
        cursor = pageCursor(info);
        if (totalCount !== null && pages.reduce((n, item) => n + item.response.result.length, 0) > totalCount)
          throw new Error('Cloudflare DO pagination returned more objects than total_count.');
      } while (cursor);

      const objects = pages.flatMap(page => page.response.result);
      if (totalCount !== null && objects.length !== totalCount) throw new Error('Cloudflare DO inventory pagination is incomplete.');
      if (totalPages !== null && pages.length !== totalPages) throw new Error('Cloudflare DO inventory pagination is incomplete.');
      if (new Set(objects.map(object => object.id)).size !== objects.length) throw new Error('Cloudflare DO inventory contains duplicate IDs.');
      const matches = objects.filter(object => object.id === objectId);
      if (matches.length !== 1) throw new Error('Pinned public-app-v1 object ID is unknown or ambiguous in this namespace.');
      const [object] = matches;
      const record = { kind: 'cloudflare-do-namespace-list-v1', worker: CANARY_DO_TARGET.worker,
        namespaceId: CANARY_DO_TARGET.namespaceId, logicalName: CANARY_DO_TARGET.logicalName,
        objectId, logicalIdMappingVerified: true, identityEvidence,
        hasStoredData: object.hasStoredData, totalCount, pages };
      const payload = Buffer.from(JSON.stringify(record).replaceAll(token, '[REDACTED]').replaceAll(canarySecret, '[REDACTED]'));
      const file = join(evidenceDir, `inventory-${randomUUID()}.json`);
      try {
        await mkdir(evidenceDir, { recursive: true });
        await writeFile(file, payload, { flag: 'wx', mode: 0o600 });
      } catch { throw new Error('Cloudflare DO inventory evidence could not be recorded.'); }
      const evidence = { kind: record.kind, worker: record.worker, namespaceId: record.namespaceId,
        logicalName: record.logicalName, objectId, logicalIdMappingVerified: true, hasStoredData: object.hasStoredData,
        identityEvidence,
        evidenceFile: file, sha256: createHash('sha256').update(payload).digest('hex') };
      if (object.hasStoredData) throw new Error('Cloudflare reports that the pinned Durable Object contains stored data.');
      return Object.freeze(evidence);
    },
  });
}
