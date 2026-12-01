import test from 'node:test';
import assert from 'node:assert/strict';
import { runComunicadosProduction, comunicadosConfig, COMUNICADOS_RECEIVER } from './comunicados-production.mjs';
import { runJuntasMaintenance } from './juntas-maintenance.mjs';
import { JUNTA_EXTERNAL_SOURCES } from '../lib/junta-external-sources.ts';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const sha = 'a'.repeat(40);
const env = { COMUNICADOS_APPROVED_SHA: sha, COMUNICADOS_DAILY_ENABLED: 'true',
  JUNTAS_DATABASE_ID: 'baaf5886-0123-4948-96da-aa7106424549', JUNTAS_DATABASE_NAME: 'docentetuc-db',
  JUNTAS_RECEIVER_ORIGIN: COMUNICADOS_RECEIVER, JUNTAS_IMPORT_SECRET: 'synthetic_test_only_'.padEnd(40, 'x'),
  GITHUB_EVENT_NAME: 'schedule', GITHUB_REPOSITORY: 'possee41/docentetuc', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '123' };

function transport(actions) {
  return async (input, init) => {
    const url = new URL(input);
    if (url.pathname.endsWith('/import-identity')) {
      assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${env.JUNTAS_IMPORT_SECRET}`);
      return Response.json({ id: env.JUNTAS_DATABASE_ID, name: env.JUNTAS_DATABASE_NAME });
    }
    assert.equal(url.pathname, '/api/internal/import-gate');
    const body = JSON.parse(init.body);
    actions.push(body.action);
    return Response.json({ ok: true, source: 'juntas', owner: 'juntas-123', closed: body.action === 'close', expiresAt: new Date(Date.now() + 600000).toISOString() });
  };
}

test('siete raíces oficiales, cuatro Juntas, cupos y cierre ante éxito', async () => {
  const actions = [];
  const result = await runComunicadosProduction(env, sha, { fetcher: transport(actions), maintenance: async options => {
    assert.equal(options.sources.length, 7);
    assert.equal(new Set(options.sources.map(source => source[2])).size, 4);
    assert.ok(options.sources.every(source => source[1] === 'Comunicados'));
    assert.equal(options.maxRequests, 25);
    assert.equal(options.maxPublicationWrites, 20);
    assert.equal(options.comunicadosOnlyFair, true);
    return { sourceRequests: 7, publicationAttempts: 2, created: 1, updated: 1, unchanged: 0, coverage: [], failures: [] };
  } });
  assert.deepEqual(actions, ['open', 'close']);
  assert.equal(result.closed, true);
});

test('rechazo de identidad impide abrir concesión; error de importación la cierra', async () => {
  const actions = [];
  await assert.rejects(runComunicadosProduction(env, sha, { fetcher: async () => new Response('', { status: 401 }) }), /COMUNICADOS_IDENTITY_HTTP_401/);
  await assert.rejects(runComunicadosProduction(env, sha, { fetcher: transport(actions), maintenance: async () => { throw Error('SOURCE_FAILED'); } }), /SOURCE_FAILED/);
  assert.deepEqual(actions, ['open', 'close']);
  await assert.rejects(runComunicadosProduction({ ...env, COMUNICADOS_APPROVED_SHA: 'b'.repeat(40) }, sha, { fetcher: transport([]) }), /COMUNICADOS_IDENTITY_INVALID/);
});

test('el receptor recibe una sola cabecera Authorization', async () => {  let received = null;
  const fetcher = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/import-identity')) return Response.json({ id: env.JUNTAS_DATABASE_ID, name: env.JUNTAS_DATABASE_NAME });
    if (url.pathname === '/api/internal/import-gate') return Response.json({ ok: true, source: 'juntas', owner: 'juntas-123',
      closed: JSON.parse(init.body).action === 'close', expiresAt: new Date(Date.now() + 600000).toISOString() });
    if (url.pathname === '/api/internal/public-source-import/juntas') {
      received = new Headers(init.headers).get('authorization');
      return Response.json({ ok: true, received: 1, created: 1, updated: 0, unchanged: 0, queries: 1, rowsRead: 0, rowsWritten: 1 });
    }
    throw Error('UNEXPECTED_FETCH');
  };
  const result = await runComunicadosProduction(env, sha, { fetcher, maintenance: async options => {
    await options.receiverOverride.receiverFetch(options.receiverOverride.endpoint('/api/internal/public-source-import/juntas'),
      { method: 'POST', headers: { Authorization: `Bearer ${env.JUNTAS_IMPORT_SECRET}`, 'Content-Type': 'application/json' }, body: '{}' });
    return { sourceRequests: 1, publicationAttempts: 1, created: 1, updated: 0, unchanged: 0, coverage: [], failures: [] };
  } });
  assert.equal(received, `Bearer ${env.JUNTAS_IMPORT_SECRET}`);
  assert.equal(result.closed, true);
});

test('coordinador real reparte solicitudes y escrituras entre cuatro Juntas y guarda checkpoints', async () => {
  const sql = new DatabaseSync(':memory:');
  try {
    sql.exec(readFileSync(new URL('../lib/fixtures/juntas-production-schema-20261121.sql', import.meta.url), 'utf8'));
    const wrap = (query, args = []) => ({ bind: (...values) => wrap(query, values),
      all: async () => ({ results: sql.prepare(query).all(...args) }),
      first: async () => sql.prepare(query).get(...args) || null,
      run: async () => { const result = sql.prepare(query).run(...args); return { meta: { changes: Number(result.changes), rows_written: Number(result.changes) } }; } });
    const roots = JUNTA_EXTERNAL_SOURCES.filter(source => source[1] === 'Comunicados');
    const imported = [];
    const result = await runJuntasMaintenance({ db: { prepare: wrap }, sources: roots, comunicadosOnlyFair: true,
      now: new Date('2026-11-27T11:07:00Z'), maxRequests: 25, maxPublicationWrites: 20,
      sourceFetch: async () => new Response('COMUNICADO\n24/11/2026\nAviso anterior de prueba\nInscripción docente.\nCOMUNICADO\n27/11/2026\nAviso reciente de prueba\nInscripción docente.'),
      receiverOverride: { token: 'synthetic', endpoint: path => 'https://local.invalid' + path,
        receiverFetch: async (_, init) => { imported.push(JSON.parse(init.body).items[0]); return Response.json({ ok: true, received: 1, created: 1, updated: 0, unchanged: 0, queries: 1, rowsRead: 0, rowsWritten: 1 }); } } });
    assert.equal(result.coverage.length, 7);
    assert.ok(result.sourceRequests <= 25);
    assert.ok(result.publicationAttempts <= 20);
    assert.equal(Object.keys(result.boardRequests).length, 4);
    assert.ok(Object.values(result.boardRequests).every(count => count <= 9));
    assert.ok(Object.values(result.boardWrites).every(count => count <= 5));
    assert.equal(sql.prepare("SELECT count(*) AS n FROM juntas_import_checkpoint WHERE category='Comunicados'").get().n, 7);
    assert.equal(imported[0].sourcePublishedAt, '2026-11-27');
  } finally { sql.close(); }
});

test('la ejecución manual autorizada no depende de la variable diaria y el preflight no abre concesión', async () => {
  const manual = { ...env, COMUNICADOS_DAILY_ENABLED: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch',
    COMUNICADOS_MANUAL_RUN: 'true', GITHUB_REF: 'refs/heads/release/comunicados-automaticos-20261127' };
  assert.doesNotThrow(() => comunicadosConfig(manual, sha));
  assert.doesNotThrow(() => comunicadosConfig({ ...manual, COMUNICADOS_DAILY_ENABLED: 'false' }, sha));
  assert.throws(() => comunicadosConfig({ ...manual, GITHUB_REF: 'refs/heads/main' }, sha), /COMUNICADOS_DISABLED/);
  assert.throws(() => comunicadosConfig({ ...manual, COMUNICADOS_MANUAL_RUN: 'false' }, sha), /COMUNICADOS_DISABLED/);
  assert.throws(() => comunicadosConfig({ ...env, COMUNICADOS_DAILY_ENABLED: 'false' }, sha), /COMUNICADOS_DISABLED/);
  const paths = [];
  const result = await runComunicadosProduction(manual, sha, { preflight: true, fetcher: async input => {
    paths.push(new URL(String(input)).pathname);
    return Response.json({ id: manual.JUNTAS_DATABASE_ID, name: manual.JUNTAS_DATABASE_NAME });
  } });
  assert.deepEqual(paths, ['/api/internal/import-identity']);
  assert.equal(result.preflight, true);
});

test('workflow diario preparado a las 08:07 permanece inactivo y cierra siempre', () => {
  const workflow = readFileSync(new URL('../.github/workflows/comunicados-daily-production.yml', import.meta.url), 'utf8');
  assert.match(workflow, /# schedule: \[\{ cron: '7 11 \* \* \*' \}\]/);
  assert.match(workflow, /github\.event_name == 'schedule'/);
  assert.match(workflow, /COMUNICADOS_DAILY_ENABLED == 'true'/);
  assert.match(workflow, /if: always\(\)/);
  assert.match(workflow, /scripts\/comunicados-production\.mjs --close/);
  assert.match(workflow, /environment: juntas-production/);
  assert.doesNotMatch(workflow, /vars\.COMUNICADOS_DAILY_ENABLED != 'true'/);
  assert.match(workflow, /COMUNICADOS_MANUAL_RUN:.*inputs\.approved_sha == vars\.COMUNICADOS_APPROVED_SHA.*'true'/);
  assert.match(workflow, /scripts\/comunicados-production\.mjs --preflight-only/);
});

test('una redirección de Google no agota el presupuesto del primer chequeo', async () => {
  const sql = new DatabaseSync(':memory:');
  try {
    sql.exec(readFileSync(new URL('../lib/fixtures/juntas-production-schema-20261121.sql', import.meta.url), 'utf8'));
    const wrap = (query, args = []) => ({ bind: (...values) => wrap(query, values),
      all: async () => ({ results: sql.prepare(query).all(...args) }),
      first: async () => sql.prepare(query).get(...args) || null,
      run: async () => { const result = sql.prepare(query).run(...args); return { meta: { changes: Number(result.changes), rows_written: Number(result.changes) } }; } });
    const docUrl = 'https://docs.google.com/document/d/redirect-test/edit';
    let redirected = 0;
    const sourceFetch = async input => {
      const url = String(input);
      if (url.startsWith('https://docs.google.com/')) { redirected++; return new Response(null, { status: 307, headers: { location: 'https://doc-test.googleusercontent.com/export' } }); }
      return new Response('COMUNICADO\n27/11/2026\nAviso con redirección\nInscripción docente.', { status: 200 });
    };
    const result = await runJuntasMaintenance({ db: { prepare: wrap },
      sources: [['com-redirect', 'Comunicados', 'Inicial y Primaria', docUrl]], comunicadosOnlyFair: true,
      now: new Date('2026-11-27T11:07:00Z'), maxRequests: 25, maxPublicationWrites: 20, sourceFetch,
      receiverOverride: { token: 'synthetic', endpoint: path => 'https://local.invalid' + path,
        receiverFetch: async () => Response.json({ ok: true, received: 1, created: 1, updated: 0, unchanged: 0, queries: 1, rowsRead: 0, rowsWritten: 1 }) } });
    assert.ok(redirected >= 1);
    assert.equal(result.failures.length, 0);
    assert.ok(result.created >= 1);
    assert.ok(result.sourceRequests >= 2);
  } finally { sql.close(); }
});

test('dos ciclos locales de Comunicados conservan IDs y no duplican registros', async () => {
  const sql = new DatabaseSync(':memory:');
  try {
    sql.exec(readFileSync(new URL('../lib/fixtures/juntas-production-schema-20261121.sql', import.meta.url), 'utf8'));
    const wrap = (query, args = []) => ({ bind: (...values) => wrap(query, values),
      all: async () => ({ results: sql.prepare(query).all(...args) }),
      first: async () => sql.prepare(query).get(...args) || null,
      run: async () => { const result = sql.prepare(query).run(...args); return { meta: { changes: Number(result.changes), rows_written: Number(result.changes) } }; } });
    const insert = item => sql.prepare(`INSERT INTO publications
      (id,source,external_id,kind,category,title,summary,level,area,junta,location,shift,character,starts_at,ends_at,status,official_url,metadata,content_hash,source_updated_at,source_published_at,registration_open_at,registration_close_at,expires_at,normalized_status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(item.id,item.source,item.externalId,item.kind,item.category,item.title,item.summary,item.level,item.area,item.junta,item.location,item.shift,item.character,item.startsAt,item.endsAt,item.status,item.officialUrl,item.metadata,item.contentHash,item.sourceUpdatedAt,item.sourcePublishedAt,item.registrationOpenAt,item.registrationCloseAt,item.expiresAt,item.normalizedStatus);
    const update = item => sql.prepare(`UPDATE publications SET title=?,summary=?,metadata=?,content_hash=?,source_published_at=?,normalized_status=? WHERE id=?`).run(item.title,item.summary,item.metadata,item.contentHash,item.sourcePublishedAt,item.normalizedStatus,item.id);
    const receiverFetch = async (_, init) => {
      const item = JSON.parse(init.body).items[0];
      const prior = sql.prepare('SELECT content_hash,summary,metadata FROM publications WHERE id=?').get(item.id);
      if (!prior) { insert(item); return Response.json({ ok: true, received: 1, created: 1, updated: 0, unchanged: 0, queries: 1, rowsRead: 0, rowsWritten: 1 }); }
      if (prior.content_hash === item.contentHash && prior.summary === item.summary && prior.metadata === item.metadata)
        return Response.json({ ok: true, received: 1, created: 0, updated: 0, unchanged: 1, queries: 1, rowsRead: 0, rowsWritten: 0 });
      update(item); return Response.json({ ok: true, received: 1, created: 0, updated: 1, unchanged: 0, queries: 1, rowsRead: 0, rowsWritten: 1 });
    };
    const raw = Array.from({ length: 25 }, (_, index) => `COMUNICADO\n${String(index + 1).padStart(2, '0')}/11/2026\nAviso sintético ${index}\nTexto de prueba ${index}.`).join('\n');
    const source = ['com-test', 'Comunicados', 'Inicial y Primaria', 'https://docs.google.com/document/d/synthetic123/edit'];
    const options = { db: { prepare: wrap }, sources: [source], comunicadosOnlyFair: true,
      now: new Date('2026-11-27T11:07:00Z'), maxRequests: 25, maxPublicationWrites: 20,
      sourceFetch: async () => new Response(raw, { status: 200 }),
      receiverOverride: { token: 'synthetic', endpoint: path => 'https://local.invalid' + path, receiverFetch } };
    const runCycle = async () => { let result, totals = { created: 0, updated: 0, unchanged: 0 };
      for (let i = 0; i < 12; i++) { result = await runJuntasMaintenance(options);
        totals.created += result.created; totals.updated += result.updated; totals.unchanged += result.unchanged;
        if (result.coverage.every(entry => entry.status === 'OK')) break; }
      return { ...result, ...totals }; };
    const first = await runCycle();
    assert.equal(first.created + first.updated, 26);
    assert.equal(sql.prepare("SELECT count(*) n FROM publications WHERE id LIKE 'notice:%'").get().n, 25);
    assert.equal(sql.prepare("SELECT count(*) n FROM publications WHERE id LIKE 'notice:%' AND json_extract(metadata,'$.official.textFingerprint') IS NOT NULL").get().n, 25);
    const ids = sql.prepare("SELECT id FROM publications ORDER BY id").all().map(row => row.id);
    sql.prepare("UPDATE juntas_import_checkpoint SET status='PARTIAL',last_success_at=NULL").run();
    for (const row of sql.prepare("SELECT root_id,state_json FROM juntas_import_checkpoint").all()) {
      const state = JSON.parse(row.state_json); state.lastDocHash = null; state.docProcessingHash = null; state.docIndex = 0;
      sql.prepare("UPDATE juntas_import_checkpoint SET state_json=? WHERE root_id=?").run(JSON.stringify(state), row.root_id);
    }
    const second = await runCycle();
    assert.equal(second.created, 0);
    assert.equal(second.updated, 0);
    assert.equal(second.unchanged, 26);
    assert.equal(sql.prepare("SELECT count(*) n FROM publications").get().n, 26);
    assert.deepEqual(sql.prepare("SELECT id FROM publications ORDER BY id").all().map(row => row.id), ids);
  } finally { sql.close(); }
});
