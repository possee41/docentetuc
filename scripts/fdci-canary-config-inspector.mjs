import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const FDCI_CANARY_CONFIG = Object.freeze({
  accountId: '6bbc3dae7e111660f0c835677ceffb69',
  worker: 'docentetuc-web-juntas-canary-1-2',
  d1Id: '0979f2c2-0e96-4b5c-811b-adcccc2dbd6d',
  doNamespaceId: 'fd5a575222df418ca357f59e87ab3183',
  rollbackVersionId: '7930c830-d3ff-463c-b62d-e422ee659c65',
  // Verified from the rollback version binding; this source predates Canary measurement instrumentation.
  rollbackCodeSha: '932f8445053cd25b1fd07856bfd8e16a4151ccc4',
});
const API = 'https://api.cloudflare.com/client/v4';
const evidenceDefault = resolve('.wrangler/fdci-config-evidence');
const sensitive = /secret|token|password|credential|private.?key|api.?key|authorization/i;

function scrub(value, parentName = '', parentType = '') {
  if (Array.isArray(value)) return value.map(item => scrub(item, parentName, parentType));
  if (!value || typeof value !== 'object') return value;
  const childName = typeof value.name === 'string' ? value.name : parentName;
  const childType = typeof value.type === 'string' ? value.type : parentType;
  const secretBinding = sensitive.test(childName) || childType === 'secret_text';
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
    ((secretBinding && ['text', 'value', 'secret'].includes(key.toLowerCase())) || sensitive.test(key))
      ? '[REDACTED]' : scrub(child, childName, childType)]));
}

function redactRawBody(rawBody, response) {
  let safe = rawBody;
  const visit = (value, name = '', type = '') => {
    if (Array.isArray(value)) return value.forEach(item => visit(item, name, type));
    if (!value || typeof value !== 'object') return;
    const bindingName = typeof value.name === 'string' ? value.name : name;
    const bindingType = typeof value.type === 'string' ? value.type : type;
    for (const [key, child] of Object.entries(value)) {
      if ((sensitive.test(bindingName) || bindingType === 'secret_text') &&
          ['text', 'value', 'secret'].includes(key.toLowerCase()) && typeof child === 'string' && child.length)
        safe = safe.replaceAll(child, '[REDACTED]');
      visit(child, bindingName, bindingType);
    }
  };
  visit(response);
  return safe;
}

export function createFdciCanaryConfigInspector({ token, fetchImpl = globalThis.fetch, evidenceDir = evidenceDefault,
  requireRollbackActive = false, allowedMeasurementVersionId = null, identifyActiveMeasurementVersion = false,
  allowVerifiedRollbackCode = false, expectedCleanupVersionId = null, cleanupVersionActive = false }) {
  assert.equal(typeof token, 'string');
  assert.ok(token.length > 0 && !/[\r\n]/.test(token), 'A Cloudflare API token is required');
  if (allowedMeasurementVersionId !== null) {
    assert.match(allowedMeasurementVersionId, /^[a-f\d-]{36}$/i, 'A pinned Canary measurement version is required');
    assert.notEqual(allowedMeasurementVersionId, FDCI_CANARY_CONFIG.rollbackVersionId,
      'The historical rollback cannot be designated as a measurement version');
  }
  if (expectedCleanupVersionId !== null) {
    assert.match(expectedCleanupVersionId, /^[a-f\d-]{36}$/i, 'A pinned cleanup version is required');
    assert.notEqual(expectedCleanupVersionId, FDCI_CANARY_CONFIG.rollbackVersionId,
      'The historical rollback cannot be designated as a cleanup version');
    assert.notEqual(expectedCleanupVersionId, allowedMeasurementVersionId,
      'A measurement version cannot be designated as a cleanup version');
  }
  assert.equal(typeof cleanupVersionActive, 'boolean');
  assert.equal(typeof fetchImpl, 'function');
  let sequence = 0;
  const base = `/accounts/${FDCI_CANARY_CONFIG.accountId}`;

  async function get(path, query = {}) {
    const url = new URL(API + path);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
    let response;
    try { response = await fetchImpl(url, { method: 'GET', redirect: 'manual', headers: { authorization: `Bearer ${token}` } }); }
    catch { throw new Error('Cloudflare configuration read failed; no absence or effective state can be inferred.'); }
    if (!response || !Number.isInteger(response.status)) throw new Error('Cloudflare returned no usable HTTP response.');
    let rawBody;
    try { rawBody = await response.text(); } catch { throw new Error('Cloudflare response could not be read.'); }
    let original;
    try { original = JSON.parse(rawBody); } catch { /* Archive the response before failing closed. */ }
    const safe = scrub({ rawBody: redactRawBody(rawBody, original), response: original ?? null });
    const record = { timestamp: new Date().toISOString(), requestUrl: url.toString(), method: 'GET',
      http: { status: response.status, statusText: response.statusText, url: response.url || url.toString() },
      rawBody: safe.rawBody, response: safe.response };
    try {
      await mkdir(evidenceDir, { recursive: true });
      await writeFile(join(evidenceDir, `response-${String(++sequence).padStart(3, '0')}-${randomUUID()}.json`),
        JSON.stringify(record), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    } catch { throw new Error('Cloudflare configuration evidence could not be recorded; stopping inspection.'); }
    if (response.status !== 200 || response.redirected || (response.url && response.url !== url.toString()))
      throw new Error(`Cloudflare configuration API returned HTTP ${response.status}; state is indeterminate.`);
    // This account's domains endpoint was captured returning `errors: null`
    // on HTTP 200/success:true. Normalize that observed endpoint quirk only.
    const domainsNoErrors = url.pathname.endsWith(`${base}/workers/domains`) && original?.errors === null;
    const noErrors = domainsNoErrors || (Array.isArray(original?.errors) && original.errors.length === 0);
    if (!original || original.success !== true || !noErrors)
      throw new Error(`Cloudflare configuration response is incomplete or unsuccessful (${url.pathname}).`);
    return original;
  }

  async function paged(path, query, select) {
    const rows = [];
    let page = 1, pageCount = null, totalCount = null;
    do {
      const body = await get(path, { ...query, page, per_page: 100 });
      const list = select(body.result);
      const info = body.result_info;
      if (!Array.isArray(list) || !info || info.page !== page || info.per_page !== 100 ||
          !Number.isInteger(info.count) || info.count !== list.length ||
          !Number.isInteger(info.total_count) || info.total_count < 0 || info.count > info.total_count ||
          (info.total_pages !== undefined && (!Number.isInteger(info.total_pages) || info.total_pages < 1)))
        throw new Error(`Cloudflare pagination for ${path} is incomplete; cannot infer absence.`);
      const derivedPages = Math.max(1, Math.ceil(info.total_count / info.per_page));
      const reportedPages = info.total_pages ?? derivedPages;
      if (reportedPages !== derivedPages)
        throw new Error(`Cloudflare pagination for ${path} is inconsistent; cannot infer absence.`);
      if (pageCount === null) {
        pageCount = reportedPages;
        totalCount = info.total_count;
      } else if (pageCount !== reportedPages || totalCount !== info.total_count) {
        throw new Error(`Cloudflare pagination for ${path} changed during inspection.`);
      }
      rows.push(...list);
      page++;
    } while (page <= pageCount);
    if (rows.length !== totalCount)
      throw new Error(`Cloudflare pagination for ${path} returned ${rows.length} of ${totalCount} rows; cannot infer absence.`);
    return rows;
  }

  return Object.freeze({
    async inspect() {
      const workerPath = `/workers/scripts/${FDCI_CANARY_CONFIG.worker}`;
      const deployments = await paged(`${base}${workerPath}/deployments`, {}, result => result?.deployments);
      assert.ok(deployments.length > 0, 'No active Worker deployment was returned');
      const active = deployments[0];
      assert.ok(typeof active.id === 'string' && Array.isArray(active.versions) && active.versions.length > 0,
        'Active deployment or version allocation is incomplete');
      assert.equal(active.strategy, 'percentage');
      assert.ok(active.versions.every(item => typeof item.version_id === 'string' && Number.isFinite(item.percentage)));
      assert.equal(active.versions.reduce((sum, item) => sum + item.percentage, 0), 100, 'Active deployment percentages are incomplete');
      if (identifyActiveMeasurementVersion) {
        assert.equal(active.versions.length, 1, 'Ambiguous measurement deployment: exactly one active version is required');
        assert.equal(active.versions[0].percentage, 100, 'Ambiguous measurement deployment: active version must be at 100%');
      }
      if (requireRollbackActive) assert.deepEqual(active.versions, [{ version_id: FDCI_CANARY_CONFIG.rollbackVersionId, percentage: 100 }],
        'Predeploy requires the authorized rollback version at 100%');
      if (expectedCleanupVersionId) assert.deepEqual(active.versions, [{
        version_id: cleanupVersionActive ? expectedCleanupVersionId : FDCI_CANARY_CONFIG.rollbackVersionId,
        percentage: 100,
      }], cleanupVersionActive ? 'Only the pinned cleanup version may be active at 100%' :
        'Cleanup candidate verification requires the historical rollback to remain active at 100%');

      const getVersion = async id => {
        const body = await get(`${base}${workerPath}/versions/${encodeURIComponent(id)}`);
        const version = body.result;
        assert.equal(version?.id, id, 'Cloudflare returned a different Worker version');
        const bindings = version.resources?.bindings ?? version.bindings;
        assert.ok(Array.isArray(bindings), `Worker version ${id} omitted effective bindings`);
        return { version, bindings };
      };
      const versionIds = [...new Set([...active.versions.map(item => item.version_id), FDCI_CANARY_CONFIG.rollbackVersionId,
        ...(expectedCleanupVersionId ? [expectedCleanupVersionId] : [])])];
      const versions = new Map();
      for (const id of versionIds) versions.set(id, await getVersion(id));
      const activeBindings = active.versions.map(item => ({ ...item, bindings: versions.get(item.version_id).bindings }));
      const verifyBindings = ({ version_id, bindings }) => {
        const d1 = bindings.filter(binding => binding.type === 'd1' && binding.name === 'DB');
        const durable = bindings.filter(binding => binding.type === 'durable_object_namespace' && binding.name === 'PUBLIC_SNAPSHOT');
        assert.equal(d1.length, 1, `Version ${version_id} must have exactly one DB binding`);
        assert.equal(d1[0].database_id ?? d1[0].id, FDCI_CANARY_CONFIG.d1Id, `Version ${version_id} has the wrong D1 binding`);
        assert.equal(durable.length, 1, `Version ${version_id} must have exactly one PUBLIC_SNAPSHOT binding`);
        assert.equal(durable[0].namespace_id, FDCI_CANARY_CONFIG.doNamespaceId, `Version ${version_id} has the wrong Durable Object namespace`);
        const vars = new Map(bindings.filter(binding => ['plain_text', 'text'].includes(binding.type)).map(binding => [binding.name, binding.text]));
        assert.equal(vars.get('JUNTAS_CANARY_DATABASE_ID'), FDCI_CANARY_CONFIG.d1Id,
          `Version ${version_id} must pin JUNTAS_CANARY_DATABASE_ID to the Canary D1`);
        for (const key of ['FDCI_AUTOMATION_ENABLED','FDCI_CANARY_TEST_ENABLED','FDCI_EXTERNAL_ENABLED',
          'FDCI_PERSONAL_ACTIONS_ENABLED'])
          assert.equal(vars.get(key), 'false', `${key} must remain disabled`);
        const canaryFlag = vars.get('PUBLIC_SNAPSHOT_CANARY_ENABLED');
        const verifiedRollbackCode = version_id === FDCI_CANARY_CONFIG.rollbackVersionId ||
          (allowVerifiedRollbackCode && (version_id === expectedCleanupVersionId || !expectedCleanupVersionId) &&
            vars.get('JUNTAS_CANARY_CODE_SHA') === FDCI_CANARY_CONFIG.rollbackCodeSha);
        if (verifiedRollbackCode) {
          assert.equal(vars.get('JUNTAS_CANARY_CODE_SHA'), FDCI_CANARY_CONFIG.rollbackCodeSha,
            'A version treated as rollback code must match the verified historical code');
          assert.ok(canaryFlag === undefined || canaryFlag === 'false',
            'Verified rollback code must have the Canary flag absent or explicitly false');
        } else if (version_id === allowedMeasurementVersionId) {
          assert.equal(canaryFlag, 'true', 'The pinned measurement version must be the only explicitly armed version');
        } else if (identifyActiveMeasurementVersion && active.versions.some(item =>
            item.version_id === version_id && item.percentage === 100)) {
          assert.ok(canaryFlag === 'true' || canaryFlag === 'false',
            'Active Canary version must have an explicit measurement flag');
        } else assert.equal(canaryFlag, 'false', 'New Canary candidate must explicitly keep measurements disabled');
        assert.equal(vars.get('LEGACY_SYNC_PAUSED'), 'true', 'Legacy sync must remain paused');
        assert.equal(vars.get('PUSH_DISPATCH_MODE'), 'disabled', 'Push dispatch must remain disabled');
        return { d1: d1[0], durable: durable[0], fdciFlags: Object.fromEntries(
          ['FDCI_AUTOMATION_ENABLED','FDCI_CANARY_TEST_ENABLED','FDCI_EXTERNAL_ENABLED',
            'FDCI_PERSONAL_ACTIONS_ENABLED'].map(key => [key, vars.get(key)]).concat([
              ['PUBLIC_SNAPSHOT_CANARY_ENABLED', canaryFlag === undefined && verifiedRollbackCode
                ? 'absent-in-verified-historical-code' : canaryFlag],
            ])),
          juntasCanaryDatabaseId: vars.get('JUNTAS_CANARY_DATABASE_ID'),
          legacySyncPaused: vars.get('LEGACY_SYNC_PAUSED'), pushDispatchMode: vars.get('PUSH_DISPATCH_MODE') };
      };
      const activeBindingsVerified = activeBindings.map(item => ({ versionId: item.version_id, percentage: item.percentage,
        settings: verifyBindings(item) }));
      const rollbackVersion = versions.get(FDCI_CANARY_CONFIG.rollbackVersionId).version;
      const rollbackSettings = verifyBindings({ version_id: rollbackVersion.id,
        bindings: versions.get(FDCI_CANARY_CONFIG.rollbackVersionId).bindings });
      let cleanupVersion = null;
      if (expectedCleanupVersionId) {
        const cleanupBindings = versions.get(expectedCleanupVersionId).bindings;
        const cleanupSettings = verifyBindings({ version_id: expectedCleanupVersionId, bindings: cleanupBindings });
        const rollbackResources = rollbackVersion.resources;
        const cleanupResources = versions.get(expectedCleanupVersionId).version.resources;
        assert.equal(typeof rollbackResources?.script?.etag, 'string', 'Pinned rollback code etag is missing');
        assert.equal(cleanupResources?.script?.etag, rollbackResources.script.etag,
          'Cleanup artifact does not match the rollback script etag');
        assert.deepEqual(cleanupResources.script.handlers, rollbackResources.script.handlers,
          'Cleanup artifact changed Worker handlers');
        assert.deepEqual(cleanupResources.script.named_handlers ?? [], rollbackResources.script.named_handlers ?? [],
          'Cleanup artifact changed named handlers');
        assert.ok(rollbackResources.script_runtime && cleanupResources.script_runtime,
          'Rollback or cleanup runtime configuration is incomplete');
        assert.deepEqual(cleanupResources.script_runtime, rollbackResources.script_runtime,
          'Cleanup artifact changed runtime configuration or Durable Object migration tag');
        assert.ok(!cleanupBindings.some(binding => binding.name === 'PUBLIC_SNAPSHOT_CANARY_SECRET'),
          'Pinned cleanup version still contains PUBLIC_SNAPSHOT_CANARY_SECRET');
        const normalize = bindings => bindings.filter(binding => binding.name !== 'PUBLIC_SNAPSHOT_CANARY_SECRET')
          .map(binding => binding.type === 'secret_text' ? { name: binding.name, type: binding.type } : binding)
          .sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type));
        assert.deepEqual(normalize(cleanupBindings), normalize(versions.get(FDCI_CANARY_CONFIG.rollbackVersionId).bindings),
          'Cleanup version changed bindings other than the authorized temporary secret');
        cleanupVersion = { id: expectedCleanupVersionId, codeSha: FDCI_CANARY_CONFIG.rollbackCodeSha,
          scriptEtag: cleanupResources.script.etag,
          settings: cleanupSettings, secretAbsent: true,
          bindingNames: cleanupBindings.map(binding => binding.name).sort() };
      }

      const subdomainBody = await get(`${base}${workerPath}/subdomain`);
      assert.equal(typeof subdomainBody.result?.enabled, 'boolean');
      assert.equal(typeof subdomainBody.result?.previews_enabled, 'boolean');
      assert.equal(subdomainBody.result.enabled, true, 'Canary workers.dev must remain enabled for the private diagnostic');
      assert.equal(subdomainBody.result.previews_enabled, false, 'Version/preview URLs must remain disabled');
      const accountSubdomainBody = await get(`${base}/workers/subdomain`);
      assert.equal(typeof accountSubdomainBody.result?.subdomain, 'string');
      const host = `${FDCI_CANARY_CONFIG.worker}.${accountSubdomainBody.result.subdomain}.workers.dev`;
      const schedulesBody = await get(`${base}${workerPath}/schedules`);
      assert.ok(Array.isArray(schedulesBody.result?.schedules), 'Cron response is incomplete');
      const schedules = schedulesBody.result.schedules;

      const domains = await paged(`${base}/workers/domains`, {}, result => result);
      assert.ok(domains.every(domain => typeof domain.service === 'string' && typeof domain.hostname === 'string'),
        'Worker domain inventory omitted service/hostname; cannot infer absence');
      const workerDomains = domains.filter(domain => domain.service === FDCI_CANARY_CONFIG.worker);

      const zones = await paged('/zones', { 'account.id': FDCI_CANARY_CONFIG.accountId }, result => result);
      assert.ok(zones.every(zone => typeof zone.id === 'string'), 'Zone inventory omitted IDs; cannot infer route absence');
      const workerRoutes = [];
      for (const zone of zones) {
        const routesBody = await get(`/zones/${encodeURIComponent(zone.id)}/workers/routes`);
        const routes = routesBody.result;
        assert.ok(Array.isArray(routes), 'Worker routes response omitted its result array');
        assert.ok(routes.every(route => typeof route.pattern === 'string'), 'Worker route inventory omitted patterns');
        workerRoutes.push(...routes.filter(route => route.script === FDCI_CANARY_CONFIG.worker).map(route => ({ zoneId: zone.id, ...route })));
      }
      assert.equal(schedules.length, 0, 'Canary Cron must remain disabled');
      assert.equal(workerDomains.length, 0, 'Canary must not have custom Worker domains');
      assert.equal(workerRoutes.length, 0, 'Canary must not have zone routes');

      return Object.freeze({ worker: FDCI_CANARY_CONFIG.worker,
        activeDeployment: { id: active.id, strategy: active.strategy, versions: activeBindingsVerified },
        rollbackVersion: { id: rollbackVersion.id, available: true, settings: rollbackSettings }, cleanupVersion,
        workersDev: { ...subdomainBody.result, host }, domains: workerDomains, routes: workerRoutes, crons: schedules });
    },
  });
}
