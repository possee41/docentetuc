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
  let expectedCursor = null, totalCount = null;
  for (const [index, page] of record.pages.entries()) {
    const url = new URL(page.requestUrl);
    assert.equal(url.origin + url.pathname, ENDPOINT);
    assert.equal(url.searchParams.get('limit'), '1000');
    assert.equal(url.searchParams.get('cursor'), expectedCursor);
    assert.equal(page.http.status, 200);
    assert.equal(page.response?.success, true);
    assert.deepEqual(page.response.errors, []);
    assert.ok(Array.isArray(page.response.result));
    const info = page.response.result_info;
    assert.equal(info?.count, page.response.result.length);
    assert.ok(Number.isInteger(info.total_count));
    if (totalCount === null) totalCount = info.total_count;
    else assert.equal(info.total_count, totalCount);
    assert.deepEqual(JSON.parse(page.rawBody), page.response, 'Stored original response body differs from parsed response');
    objects.push(...page.response.result);
    expectedCursor = info.cursor || null;
    if (index < record.pages.length - 1) assert.ok(expectedCursor, 'Pagination stopped before all cursors were followed');
  }
  assert.equal(expectedCursor, null, 'Evidence stopped before the final page');
  const matches = objects.filter(object => object.id === evidence.objectId);
  assert.equal(matches.length, 1, 'Pinned object must appear exactly once across all API pages');
  assert.equal(matches[0].hasStoredData, false, 'Cloudflare reports stored Durable Object data');
  assert.equal(totalCount, objects.length, 'API pagination is incomplete');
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
      let cursor = null, totalCount = null;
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
        if (!body || body.success !== true || !Array.isArray(body.errors) || body.errors.length !== 0 ||
            !Array.isArray(body.result) || !body.result_info || body.result_info.count !== body.result.length ||
            !Number.isInteger(body.result_info.total_count) ||
            (body.result_info.cursor !== undefined && body.result_info.cursor !== null && typeof body.result_info.cursor !== 'string'))
          throw new Error('Cloudflare DO API response is incomplete or unsuccessful.');
        if (totalCount === null) totalCount = body.result_info.total_count;
        else if (totalCount !== body.result_info.total_count) throw new Error('Cloudflare DO inventory changed during pagination.');
        if (body.result.some(item => !item || typeof item.id !== 'string' || typeof item.hasStoredData !== 'boolean'))
          throw new Error('Cloudflare DO API omitted object identity or storage state.');
        page.response = body;
        page.rawBody = rawBody;
        pages.push(page);
        cursor = body.result_info.cursor || null;
        if (pages.reduce((n, item) => n + item.response.result.length, 0) > totalCount)
          throw new Error('Cloudflare DO pagination returned more objects than total_count.');
      } while (cursor);

      const objects = pages.flatMap(page => page.response.result);
      if (objects.length !== totalCount) throw new Error('Cloudflare DO inventory pagination is incomplete.');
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
