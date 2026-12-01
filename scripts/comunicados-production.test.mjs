import test from 'node:test';
import assert from 'node:assert/strict';
import { runComunicadosProduction, COMUNICADOS_RECEIVER, boundedLeaseDeadline, comunicadosConfig } from './comunicados-production.mjs';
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
    assert.equal(options.maxRowsRead, 100000);
    assert.equal(options.comunicadosOnlyFair, true);
    return { sourceRequests: 0, publicationAttempts: 0, created: 0, updated: 0, unchanged: 0, coverage: [], failures: [] };
  } });
  assert.deepEqual(actions, ['open', 'close']);
  assert.equal(result.closed, true);
});

test('agotamiento del presupuesto D1 falla la corrida y cierra la concesión', async () => {
  const actions = [];
  await assert.rejects(runComunicadosProduction(env, sha, { fetcher: transport(actions), maintenance: async () => ({
    sourceRequests: 0, publicationAttempts: 0, created: 0, updated: 0, unchanged: 0,
    coverage: [], failures: [], budgetExceeded: true,
  }) }), /COMUNICADOS_D1_BUDGET_EXCEEDED/);
  assert.deepEqual(actions, ['open', 'close']);
});

test('un presupuesto D1 ya agotado impide contactar fuentes', async () => {
  const result = await runJuntasMaintenance({
    db: { metrics: () => ({ rowsRead: 100000 }) },
    maxRowsRead: 100000,
    maxRequests: 25,
    maxPublicationWrites: 20,
    now: new Date('2026-12-01T12:00:00Z'),
    sourceFetch: async () => { throw Error('SOURCE_FETCH_MUST_NOT_RUN'); },
  });
  assert.equal(result.completed, false);
  assert.equal(result.budgetExceeded, true);
  assert.equal(result.sourceRequests, 0);
  assert.equal(result.publicationAttempts, 0);
});

test('vencimiento ISO tolera desfase pequeño y limita siempre la ventana local a 600 s', () => {
  const requestedAt = Date.parse('2026-11-27T12:00:00.000Z');
  const elapsed = 1_500;
  const now = requestedAt + elapsed;
  const serverExpires = new Date(requestedAt + 600_000 + 2_000).toISOString();
  assert.equal(boundedLeaseDeadline(serverExpires, requestedAt, now), requestedAt + 600_000);
  assert.equal(boundedLeaseDeadline(new Date(requestedAt + 590_000).toISOString(), requestedAt, now), requestedAt + 590_000);
  assert.throws(() => boundedLeaseDeadline('invalid', requestedAt, now), /COMUNICADOS_EXPIRATION_INVALID/);
  assert.throws(() => boundedLeaseDeadline(new Date(now - 1).toISOString(), requestedAt, now), /COMUNICADOS_EXPIRATION_EXPIRED/);
  assert.throws(() => boundedLeaseDeadline(new Date(requestedAt + 611_000).toISOString(), requestedAt, now), /COMUNICADOS_EXPIRATION_INVALID/);
});

test('rechazo de identidad impide abrir concesión; error de importación la cierra', async () => {
  const actions = [];
  await assert.rejects(runComunicadosProduction(env, sha, { fetcher: async () => new Response('', { status: 401 }) }), /COMUNICADOS_IDENTITY_HTTP_401/);
  await assert.rejects(runComunicadosProduction(env, sha, { fetcher: transport(actions), maintenance: async () => { throw Error('SOURCE_FAILED'); } }), /SOURCE_FAILED/);
  assert.deepEqual(actions, ['open', 'close']);
  await assert.rejects(runComunicadosProduction({ ...env, COMUNICADOS_APPROVED_SHA: 'b'.repeat(40) }, sha, { fetcher: transport([]) }), /COMUNICADOS_IDENTITY_INVALID/);
});

test('ejecución manual requiere evento explícito, rama y SHA correctos, sin depender del daily flag', () => {
  const manual = { ...env, COMUNICADOS_DAILY_ENABLED: 'false', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/release/comunicados-automaticos-20261127', COMUNICADOS_MANUAL_RUN: 'true' };
  assert.equal(comunicadosConfig(manual, sha).owner, 'juntas-123');
  assert.equal(comunicadosConfig({ ...manual, COMUNICADOS_DAILY_ENABLED: 'true' }, sha).owner, 'juntas-123');
  assert.throws(() => comunicadosConfig({ ...manual, GITHUB_REF: 'refs/heads/main' }, sha), /COMUNICADOS_DISABLED/);
  assert.throws(() => comunicadosConfig({ ...manual, COMUNICADOS_MANUAL_RUN: 'false' }, sha), /COMUNICADOS_DISABLED/);
  assert.throws(() => comunicadosConfig({ ...manual, COMUNICADOS_APPROVED_SHA: 'b'.repeat(40) }, sha), /COMUNICADOS_IDENTITY_INVALID/);
});

test('checkpoint reutiliza una sola cabecera Authorization y conserva dueño de concesión', async () => {
  const actions = [];
  const fetcher = async (input, init) => {
    if (new URL(input).pathname === '/api/internal/juntas-checkpoint') {
      assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${env.JUNTAS_IMPORT_SECRET}`);
      assert.equal(new Headers(init.headers).get('x-import-gate-owner'), 'juntas-123');
      return Response.json({ ok: true, result: null });
    }
    return transport(actions)(input, init);
  };
  await runComunicadosProduction(env, sha, { fetcher, maintenance: async ({ db }) => {
    await db.prepare('SELECT status,last_success_at FROM juntas_import_checkpoint WHERE root_id=?').bind('com-primaria').first();
    return { sourceRequests: 0, publicationAttempts: 0, created: 0, updated: 0, unchanged: 0, coverage: [], failures: [] };
  } });
  assert.deepEqual(actions, ['open', 'close']);
});

test('el fallo posterior a una solicitud oficial conserva contador, etapa y cierre sin filtrar credenciales', async () => {
  const actions = [], events = [];
  const secret = env.JUNTAS_IMPORT_SECRET;
  const fetcher = async (input, init) => new URL(input).hostname === 'docs.google.com'
    ? new Response('', { status: 503 }) : transport(actions)(input, init);
  await assert.rejects(runComunicadosProduction(env, sha, { fetcher, report: event => events.push(event),
    maintenance: async options => {
      options.onRoot('com-secundaria');
      assert.equal((await options.sourceFetch('https://docs.google.com/document/d/example')).status, 503);
      throw Error('JUNTAS_SOURCE_HTTP_503');
    } }), /JUNTAS_SOURCE_HTTP_503/);
  assert.deepEqual(actions, ['open', 'close']);
  const failed = events.find(event => event.event === 'failure');
  assert.equal(failed.rootId, 'com-secundaria');
  assert.equal(failed.officialRequests, 1);
  assert.equal(failed.publicationAttempts, 0);
  assert.equal(failed.errorCode, 'JUNTAS_SOURCE_HTTP_503');
  assert.equal(events.at(-1).lease, 'closed');
  assert.ok(events.some(event => event.event === 'official_response_error' && event.httpStatus === 503));
  assert.doesNotMatch(JSON.stringify(events), new RegExp(secret));
  assert.doesNotMatch(JSON.stringify(events), /Authorization|docs\.google\.com/);
});

test('un rechazo del receptor cuenta el intento de publicación antes del HTTP y registra operación', async () => {
  const actions = [], events = [];
  const fetcher = async (input, init) => new URL(input).pathname === '/api/internal/public-source-import/juntas'
    ? new Response('', { status: 503 }) : transport(actions)(input, init);
  await assert.rejects(runComunicadosProduction(env, sha, { fetcher, report: event => events.push(event),
    maintenance: async options => {
      options.onRoot('com-tecnica');
      const response = await options.receiverOverride.receiverFetch(COMUNICADOS_RECEIVER + '/api/internal/public-source-import/juntas',
        { method: 'POST', body: '{}' });
      assert.equal(response.status, 503);
      throw Error('JUNTAS_RECEIVER_HTTP_503');
    } }), /JUNTAS_RECEIVER_HTTP_503/);
  assert.equal(events.find(event => event.event === 'failure').publicationAttempts, 1);
  assert.ok(events.some(event => event.event === 'receiver_response_error' && event.httpStatus === 503));
  assert.deepEqual(actions, ['open', 'close']);
});

test('la identidad rechazada registra HTTP sin abrir concesión ni consumir presupuesto', async () => {
  const events = [];
  await assert.rejects(runComunicadosProduction(env, sha, { fetcher: async () => new Response('', { status: 401 }),
    report: event => events.push(event) }), /COMUNICADOS_IDENTITY_HTTP_401/);
  assert.equal(events.at(-1).errorCode, 'COMUNICADOS_IDENTITY_HTTP_401');
  assert.equal(events.at(-1).officialRequests, 0);
  assert.equal(events.at(-1).publicationAttempts, 0);
  assert.equal(events.at(-1).lease, 'closed');
});

test('los límites se aplican antes del HTTP aun cuando el coordinador intente excederlos', async () => {
  const actions = [], events = [];
  let officialCalls = 0, publicationCalls = 0;
  const fetcher = async (input, init) => {
    const url = new URL(input);
    if (url.hostname === 'docs.google.com') { officialCalls++; return new Response('ok'); }
    if (url.pathname === '/api/internal/public-source-import/juntas') { publicationCalls++; return Response.json({ ok: true }); }
    return transport(actions)(input, init);
  };
  await assert.rejects(runComunicadosProduction(env, sha, { fetcher, report: event => events.push(event),
    maintenance: async options => {
      options.onRoot('com-superior');
      for (let n = 0; n < 25; n++) await options.sourceFetch('https://docs.google.com/document/d/example');
      await options.sourceFetch('https://docs.google.com/document/d/example');
    } }), /COMUNICADOS_REQUEST_BUDGET_EXHAUSTED/);
  assert.equal(officialCalls, 25);
  assert.equal(events.find(event => event.event === 'failure').officialRequests, 25);

  await assert.rejects(runComunicadosProduction(env, sha, { fetcher, report: event => events.push(event),
    maintenance: async options => {
      options.onRoot('com-primaria');
      for (let n = 0; n < 21; n++) await options.receiverOverride.receiverFetch(
        COMUNICADOS_RECEIVER + '/api/internal/public-source-import/juntas', { method: 'POST', body: '{}' });
    } }), /COMUNICADOS_PUBLICATION_BUDGET_EXHAUSTED/);
  assert.equal(publicationCalls, 20);
  assert.equal(events.filter(event => event.event === 'publication_attempt').length, 20);
  assert.deepEqual(actions, ['open', 'close', 'open', 'close']);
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
    assert.ok(Object.values(result.boardRequests).every(count => count <= 7));
    assert.ok(Object.values(result.boardWrites).every(count => count <= 5));
    assert.equal(sql.prepare("SELECT count(*) AS n FROM juntas_import_checkpoint WHERE category='Comunicados'").get().n, 7);
    assert.equal(imported[0].sourcePublishedAt, '2026-11-27');
  } finally { sql.close(); }
});

test('preflightOnly valida identidad sin abrir concesión ni escribir', async () => {
  const manual = { ...env, COMUNICADOS_DAILY_ENABLED: 'false', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/release/comunicados-automaticos-20261127', COMUNICADOS_MANUAL_RUN: 'true' };
  const paths = [];
  const result = await runComunicadosProduction(manual, sha, { preflightOnly: true, fetcher: async input => {
    paths.push(new URL(String(input)).pathname);
    return Response.json({ id: manual.JUNTAS_DATABASE_ID, name: manual.JUNTAS_DATABASE_NAME });
  } });
  assert.deepEqual(paths, ['/api/internal/import-identity']);
  assert.equal(result.preflight, true);
});

test('una redirección de Google no agota el presupuesto del primer chequeo', async () => {
  const sql = new DatabaseSync(':memory:');
  try {
    sql.exec(readFileSync(new URL('../lib/fixtures/juntas-production-schema-20261121.sql', import.meta.url), 'utf8'));
    const wrap = (query, args = []) => ({ bind: (...values) => wrap(query, values),
      all: async () => ({ results: sql.prepare(query).all(...args) }),
      first: async () => sql.prepare(query).get(...args) || null,
      run: async () => { const result = sql.prepare(query).run(...args); return { meta: { changes: Number(result.changes), rows_written: Number(result.changes) } }; } });
    let redirected = 0;
    const sourceFetch = async input => {
      const url = String(input);
      if (url.startsWith('https://docs.google.com/')) { redirected++; return new Response(null, { status: 307, headers: { location: 'https://doc-test.googleusercontent.com/export' } }); }
      return new Response('COMUNICADO\n27/11/2026\nAviso con redirección\nInscripción docente.', { status: 200 });
    };
    const result = await runJuntasMaintenance({ db: { prepare: wrap },
      sources: [['com-redirect', 'Comunicados', 'Inicial y Primaria', 'https://docs.google.com/document/d/redirect-test/edit']], comunicadosOnlyFair: true,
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
    const options = { db: { prepare: wrap }, sources: [['com-test', 'Comunicados', 'Inicial y Primaria', 'https://docs.google.com/document/d/synthetic123/edit']], comunicadosOnlyFair: true,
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

test('runJuntasMaintenance corta antes de consultar si el presupuesto D1 ya está agotado', async () => {
  const db = { metrics: () => ({ rowsRead: 100001, rowsWritten: 0, queries: 1 }),
    prepare: () => { throw Error('MUST_NOT_QUERY'); } };
  const result = await runJuntasMaintenance({ db, sources: [JUNTA_EXTERNAL_SOURCES.find(source => source[1] === 'Comunicados')],
    maxRequests: 25, maxPublicationWrites: 20, maxRowsRead: 100000,
    sourceFetch: async () => { throw Error('MUST_NOT_FETCH'); } });
  assert.equal(result.budgetExceeded, true);
  assert.equal(result.sourceRequests, 0);
  assert.equal(result.publicationAttempts, 0);
});

test('workflow diario preparado a las 08:07 permanece inactivo y cierra siempre', () => {
  const workflow = readFileSync(new URL('../.github/workflows/comunicados-daily-production.yml', import.meta.url), 'utf8');
  assert.match(workflow, /# schedule: \[\{ cron: '7 11 \* \* \*' \}\]/);
  assert.match(workflow, /github\.event_name == 'schedule'/);
  assert.match(workflow, /COMUNICADOS_DAILY_ENABLED == 'true'/);
  assert.match(workflow, /always\(\)/);
  assert.match(workflow, /scripts\/comunicados-production\.mjs --close/);
  assert.match(workflow, /environment: juntas-production/);
  assert.doesNotMatch(workflow, /vars\.COMUNICADOS_DAILY_ENABLED != 'true'/);
  assert.match(workflow, /COMUNICADOS_MANUAL_RUN:.*inputs\.approved_sha == vars\.COMUNICADOS_APPROVED_SHA.*'true'/);
  assert.match(workflow, /Preflight identity \(no writes\)/);
  assert.match(workflow, /preflight_only/);
  assert.match(workflow, /!inputs\.preflight_only/);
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
