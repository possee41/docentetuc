import assert from 'node:assert/strict';
import test from 'node:test';
import { initialDailyState, sealDailyState } from './daily-sync-state.mjs';
import { newsFeedStateStore } from './news-feed-collection.mjs';
import { runDailyNews } from './news-via-receiver.mjs';
import { NEWS_FEEDS, NEWS_HTML_FEEDS } from '../lib/news-discovery.ts';
import { feedFreshness } from './news-feed-collection.mjs';

const sha = 'c'.repeat(40);
const now = new Date('2026-11-08T12:00:00Z');
const config = {
  DAILY_SOURCES_ENABLED: 'true',
  NEWS_DISCOVERY_ORIGIN: 'https://docentetuc-news-canary-1-2.possee41.workers.dev',
  NEWS_DISCOVERY_SECRET: 'local_conditional_secret_12345678901234567890',
  GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1',
  IMPORT_GATEWAY_TARGET: 'canary',
  IMPORT_GATEWAY_ORIGIN: 'https://docentetuc-news-canary-1-2.possee41.workers.dev',
  IMPORT_GATEWAY_DATABASE_NAME: 'docentetuc-web-canary-1-2',
  IMPORT_GATEWAY_DATABASE_ID: '853e2f5d-89b1-46a3-9c1c-5cbd46784756',
};
const keys = { 'red.infd.edu.ar': 'infod', 'ctera.org.ar': 'ctera' };

function memory(state = initialDailyState('news', sha)) {
  return { state: () => state, load: async () => ({ state }), save: async (previous, next) => {
    assert.equal(previous.state.sha256, state.sha256); state = next; return { state }; } };
}

function rss(host, articles) {
  const items = articles.map(a => `<item><title>${a.title}</title><link>https://${host}/${a.slug}</link><pubDate>${a.date}</pubDate><description>local</description></item>`).join('');
  return `<rss version="2.0"><channel>${items}</channel></rss>`;
}

// Deterministic stand-in for every registry feed. Conditional requests are honoured
// exactly as the real servers do: matching validator -> 304 without a body.
function feeds(state = {}) {
  const requests = [];
  const seen = { ...state };
  const fetch = async (input, init = {}) => {
    const host = new URL(String(input)).hostname;
    const headers = (init.headers ?? {});
    requests.push({ host, key: keys[host], ifNoneMatch: headers['If-None-Match'] ?? null });
    if (host === 'www.comunicaciontucuman.gob.ar') {
      // Bound HTML listing fixture. By default only one archived note, so it adds no
      // in-window candidate unless a test opts in through source.set().
      const pathname = new URL(String(input)).pathname;
      const section = pathname.includes('/gobernacion/') ? 'gobernacion' : pathname.includes('/economia-produccion/') ? 'economia-produccion' : 'educacion';
      const htmlItems = seen[host]?.htmlByPath?.[section] ?? (section === 'educacion' ? seen[host]?.html : null) ??
        [{ id: 100000, slug: 'archivo-local', title: 'Archivo local', date: '01 Ene 2020' }];
      const html = '<html><body><h1 class="titulo-sec">Noticias oficiales</h1>' + htmlItems.map(entry =>
        `<div class="post-content"><h2 class="post-title"><a href="https://${host}/noticia/${section}/${entry.id}/${entry.slug}">${entry.title}</a></h2>` +
        `<span class="post-date">${entry.date}</span></div>`).join('') + '</body></html>';
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
    }
    const current = seen[host] ?? { etag: null, articles: [{ slug: 'archivo', date: 'Wed, 01 Jan 2020 00:00:00 GMT', title: 'Archivo local' }] };
    if (current.etag && headers['If-None-Match'] === current.etag) return new Response(null, { status: 304, headers: { etag: current.etag } });
    return new Response(rss(host, current.articles), { status: 200,
      headers: { 'content-type': 'application/rss+xml', ...(current.etag ? { etag: current.etag } : {}) } });
  };
  return { fetch, requests, set: (host, value) => { seen[host] = value; }, get: host => seen[host] };
}

function receiver() {
  const bodies = [], statuses = [];
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path.endsWith('import-identity')) return Response.json({ name: config.IMPORT_GATEWAY_DATABASE_NAME, id: config.IMPORT_GATEWAY_DATABASE_ID });
    if (path.endsWith('import-gate')) { const gate = JSON.parse(init.body);
      return Response.json({ ok: true, source: 'news', owner: gate.owner, closed: true, expiresAt: new Date(Date.now() + 600000).toISOString() }); }
    const body = JSON.parse(init.body);
    if (body.mode === 'status') { statuses.push(body); return Response.json({ status: 'OK' }); }
    bodies.push(body);
    return Response.json({ status: 'OK', autoPublish: false, notifications: false, totalReceived: 1,
      result: { created: 1, updated: 0, unchanged: 0, skipped: 0 } });
  };
  return { fetch, bodies, statuses };
}

const article = (slug, date = 'Sun, 08 Nov 2026 10:00:00 GMT', title = `Nota ${slug}`) => ({ slug, date, title });

test('un 200 guarda validadores y la siguiente corrida usa If-None-Match y acepta 304', async () => {
  const store = memory();
  const source = feeds({ 'red.infd.edu.ar': { etag: 'W/"infod-1"', articles: [article('nota-1')] },
    'ctera.org.ar': { etag: 'W/"ctera-1"', articles: [article('gremial-1')] } });
  const sink = receiver();
  const first = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  assert.equal(first.processed, 2);
  const stored = store.state().data.newsFeeds;
  assert.equal(stored.infod.etag, 'W/"infod-1"');
  assert.equal(stored.ctera.etag, 'W/"ctera-1"');
  assert.equal(Object.keys(stored).length, NEWS_FEEDS.length + NEWS_HTML_FEEDS.length);

  const second = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  assert.equal(second.processed, 0);
  assert.equal(sink.bodies.length, 2, 'un 304 no reenvía ni duplica candidatos');
  assert.equal(sink.statuses.at(-1).status, 'success', 'un 304 se informa como sincronización exitosa sin novedades');
  assert.equal(second.feeds.infod.notModified, true);
  assert.equal(second.feeds.ctera.notModified, true);
  assert.equal(source.requests.filter(r => r.key === 'infod' && r.ifNoneMatch === 'W/"infod-1"').length, 1);
  assert.equal(store.state().data.newsFeeds.infod.latestPublishedAt, '2026-11-08T10:00:00.000Z');
});

test('un cambio de ETag produce un 200 con la noticia nueva sin perder la anterior', async () => {
  const store = memory();
  const source = feeds({ 'ctera.org.ar': { etag: 'W/"v1"', articles: [article('uno')] } });
  const sink = receiver();
  await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  source.set('ctera.org.ar', { etag: 'W/"v2"', articles: [article('uno'), article('dos')] });
  const second = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  assert.equal(second.created, 1, 'solo la novedad se procesa');
  assert.equal(sink.bodies.length, 2);
  assert.equal(store.state().data.newsFeeds.ctera.etag, 'W/"v2"');
  assert.equal(store.state().data.newsFeeds.ctera.latestPublishedAt, '2026-11-08T10:00:00.000Z');
});

test('el límite de cinco candidatas deja cola durable y un 304 posterior no la descarta', async () => {
  const store = memory();
  const many = Array.from({ length: 8 }, (_, i) => article(`local-${i}`, `Sun, 08 Nov 2026 ${String(10 - i).padStart(2, '0')}:00:00 GMT`));
  const source = feeds({ 'red.infd.edu.ar': { etag: 'W/"infod-many"', articles: many } });
  const sink = receiver();
  const first = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  assert.equal(first.processed, 5);
  assert.equal(first.pending, 3);
  assert.deepEqual(sink.bodies.slice(0, 5).map(body => body.articles[0].url),
    Array.from({ length: 5 }, (_, i) => `https://red.infd.edu.ar/local-${i}`), 'procesa primero las publicaciones más recientes');
  assert.equal(first.completed, false);
  assert.equal(Object.keys(store.state().data.queue).length, 3, 'las tres restantes quedan en el ledger');
  assert.equal(store.state().data.newsFeeds.infod.etag, 'W/"infod-many"', 'el candidato está preservado en la cola');

  const second = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  assert.equal(second.processed, 3);
  assert.equal(second.pending, 0);
  assert.equal(second.completed, true);
  assert.equal(sink.bodies.length, 8);
  assert.equal(sink.statuses.length, 2);
  assert.equal(new Set(sink.bodies.map(body => body.articles[0].url)).size, 8, 'ocho URLs distintas, ninguna perdida ni repetida');
});

test('un 304 con candidatos pendientes conserva la cola y el cursor', async () => {
  const store = memory();
  const source = feeds({ 'red.infd.edu.ar': { etag: 'W/"q"', articles: Array.from({ length: 7 }, (_, i) => article(`cola-${i}`)) } });
  const sink = receiver();
  await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  const before = store.state().data;
  assert.equal(before.pending, 2);
  assert.ok(before.cursor);
  const second = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  assert.equal(second.processed, 2);
  const after = store.state().data;
  assert.equal(after.pending, 0);
  assert.equal(Object.keys(after.queue).length, 0);
  assert.equal(after.halted, false, 'un 304 no suspende ni marca retiros');
});

test('los validadores no se persisten antes de conservar los candidatos observados', () => {
  const base = initialDailyState('news', sha);
  let stored = base;
  const store = { load: async () => ({ state: stored }), save: async (_previous, next) => { stored = next; return { state: next }; } };
  const snapshot = { complete: true,
    feeds: { infod: { status: 'OK', notModified: false, articles: 1, checkedAt: '2026-11-08T12:00:00.000Z', error: null, latestPublishedAt: '2026-11-08T10:00:00.000Z' } },
    validators: { infod: { etag: 'W/"nuevo"', lastModified: null } },
    feedItems: { infod: [{ id: 'a'.repeat(64), contentHash: 'b'.repeat(64) }] } };
  const wrapped = newsFeedStateStore(store, () => snapshot);
  // Primer guardado (toma de lease): el candidato todavía no está en cola ni confirmado.
  wrapped.save({ state: base }, sealDailyState({ ...base.data, generation: 1, queue: {}, confirmed: {} }));
  assert.equal(stored.data.newsFeeds.infod.etag, null, 'sin candidato preservado no hay validador durable');
  // Segundo guardado: la cola ya contiene el candidato.
  wrapped.save({ state: stored }, sealDailyState({ ...stored.data, generation: 2, queue: { ['a'.repeat(64)]: { id: 'a'.repeat(64), contentHash: 'b'.repeat(64) } } }));
  assert.equal(stored.data.newsFeeds.infod.etag, 'W/"nuevo"');
  assert.equal(stored.data.newsFeeds.infod.validatorsSavedAt, '2026-11-08T12:00:00.000Z');
});

test('las fuentes obsoletas e inaccesibles se retiran sin relajar TLS', async () => {
  const store = memory(), source = feeds(), sink = receiver();
  await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  assert.equal(feedFreshness('2026-07-11T10:00:00Z', new Date('2026-11-08T12:00:00Z')).stale, true);
  assert.deepEqual(NEWS_FEEDS.map(feed => feed.key), ['infod', 'ctera']);
  assert.ok(!NEWS_FEEDS.some(feed => /educaciontuc\.gov\.ar|blogspot\.com/.test(feed.host)));
  const failing = async (input, init) => {
    if (String(input).includes('red.infd.edu.ar')) throw new TypeError('fetch failed', { cause: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' } });
    return source.fetch(input, init);
  };
  const mixed = await runDailyNews(config, sha, { store: memory(), sourceFetch: failing, receiverFetch: sink.fetch, now });
  assert.equal(mixed.feeds.infod.status, 'ERROR');
  assert.equal(mixed.feeds.infod.errorType, 'TLS');
  assert.equal(mixed.feeds.ctera.status, 'OK');
});

test('un fallo TLS aislado no bloquea otras fuentes ni pierde validadores', async () => {
  const store = memory();
  const source = feeds({ 'ctera.org.ar': { etag: 'W/"ctera"', articles: [article('gremial')] } });
  const sink = receiver();
  const tlsDown = async (input, init) => {
    if (String(input).includes('red.infd.edu.ar')) throw new TypeError('fetch failed', { cause: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' } });
    return source.fetch(input, init);
  };
  const first = await runDailyNews(config, sha, { store, sourceFetch: tlsDown, receiverFetch: sink.fetch, now });
  assert.equal(first.created, 1);
  assert.equal(first.completed, false);
  assert.equal(first.status, 'PARTIAL');
  assert.equal(store.state().data.newsFeeds.infod.etag, null);

  const recovered = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  assert.equal(recovered.feeds.infod.status, 'OK');
  assert.equal(recovered.feeds.infod.error, null);
  assert.ok(store.state().data.newsFeeds.infod.lastSuccessAt);
  assert.equal(store.state().data.newsFeeds.ctera.etag, 'W/"ctera"');

  // Con INFoD recuperado y una nota nueva, sus validadores recién ahora avanzan.
  source.set('red.infd.edu.ar', { etag: 'W/"infd-1"', articles: [article('infd-1')] });
  const third = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  assert.equal(third.created, 1);
  assert.equal(store.state().data.newsFeeds.infod.etag, 'W/"infd-1"');
  assert.equal(store.state().data.newsFeeds.ctera.etag, 'W/"ctera"', 'un feed sano nunca pierde sus validadores por el fallo de otro');
});

test('el receptor acepta una publicación automática coherente y rechaza un ACK incoherente', async () => {
  const store = memory();
  const source = feeds({ 'red.infd.edu.ar': { etag: null, articles: [article('uno')] } });
  const receiver = (autoPublish, published) => async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path.endsWith('import-identity')) return Response.json({ name: config.IMPORT_GATEWAY_DATABASE_NAME, id: config.IMPORT_GATEWAY_DATABASE_ID });
    if (path.endsWith('import-gate')) { const gate = JSON.parse(init.body);
      return Response.json({ ok: true, source: 'news', owner: gate.owner, closed: true, expiresAt: new Date(Date.now() + 600000).toISOString() }); }
    return Response.json({ status: 'OK', autoPublish, notifications: false, totalReceived: 1,
      result: { created: 1, updated: 0, unchanged: 0, skipped: 0, published } });
  };
  const published = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: receiver(true, 1), now });
  assert.equal(published.published, 1);
  assert.equal(store.state().data.halted, false);

  const mismatchedStore = memory();
  await assert.rejects(runDailyNews(config, sha, { store: mismatchedStore, sourceFetch: source.fetch, receiverFetch: receiver(false, 1), now }), /NEWS_RECEIVER_ACK_INVALID/);
  assert.equal(mismatchedStore.state().data.halted, true, 'un ACK incierto suspende en lugar de publicar');
});

// Store whose second CAS insert fails, exactly like a concurrent Git write.
function casFailingStore() {
  let state = initialDailyState('news', sha), failed = false;
  return { state: () => state, failed: () => failed, load: async () => ({ state }),
    save: async (_previous, next) => {
      if (!failed && Object.keys(next.data.queue ?? {}).length && !next.data.inFlight) {
        failed = true; throw Error('DAILY_STATE_CONFLICT');
      }
      state = next; return { state };
    } };
}

test('un fallo de CAS no publica validadores: la próxima corrida descarga completa y recupera las candidatas', async () => {
  const store = casFailingStore();
  const source = feeds({ 'red.infd.edu.ar': { etag: 'W/"cas"', articles: [article('cas-1'), article('cas-2')] } });
  const sink = receiver();
  await assert.rejects(runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now }), /DAILY_STATE_CONFLICT/);
  assert.equal(store.failed(), true);
  assert.equal(store.state().data.newsFeeds.infod?.etag ?? null, null, 'el CAS fallido no deja un validador durable');
  assert.equal(Object.keys(store.state().data.queue).length, 0);

  const retry = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now });
  assert.equal(retry.created, 2, 'las dos candidatas se recuperan al volver a descargar');
  assert.equal(source.requests.filter(r => r.key === 'infod' && r.ifNoneMatch === null).length, 2,
    'la primera corrida y el reintento usan GET completo; nunca un 304 sobre una cola no persistida');
  assert.equal(store.state().data.newsFeeds.infod.etag, 'W/"cas"');
});

test('una interrupción durante el envío conserva la cola y suspende sin perder candidatas', async () => {
  const store = memory();
  const source = feeds({ 'ctera.org.ar': { etag: 'W/"cut"', articles: [article('corte')] } });
  const interrupted = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path.endsWith('import-identity')) return Response.json({ name: config.IMPORT_GATEWAY_DATABASE_NAME, id: config.IMPORT_GATEWAY_DATABASE_ID });
    if (path.endsWith('import-gate')) { const gate = JSON.parse(init.body);
      return Response.json({ ok: true, source: 'news', owner: gate.owner, closed: true, expiresAt: new Date(Date.now() + 600000).toISOString() }); }
    throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
  };
  await assert.rejects(runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: interrupted, now }), /ECONNRESET|fetch failed/);
  const data = store.state().data;
  assert.equal(data.halted, true, 'la escritura ambigua suspende');
  assert.equal(Object.keys(data.queue).length, 1, 'la candidata sigue en la cola durable');
  assert.equal(data.inFlight?.mode, 'batch');

  let sent = 0;
  const counting = async () => { sent++; throw Error('MUST_NOT_SEND'); };
  await assert.rejects(runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: counting, now }), /DAILY_HALTED_REVIEW_REQUIRED/);
  assert.equal(sent, 0, 'una corrida suspendida no reenvía ni descarta la candidata');
});

test('un ACK ambiguo conserva la intención y no avanza los validadores sobre una confirmación incierta', async () => {
  const store = memory();
  const source = feeds({ 'red.infd.edu.ar': { etag: 'W/"amb"', articles: [article('amb-1')] } });
  const ambiguous = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path.endsWith('import-identity')) return Response.json({ name: config.IMPORT_GATEWAY_DATABASE_NAME, id: config.IMPORT_GATEWAY_DATABASE_ID });
    if (path.endsWith('import-gate')) { const gate = JSON.parse(init.body);
      return Response.json({ ok: true, source: 'news', owner: gate.owner, closed: true, expiresAt: new Date(Date.now() + 600000).toISOString() }); }
    return new Response('ACK truncado', { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  await assert.rejects(runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: ambiguous, now }));
  const data = store.state().data;
  assert.equal(data.halted, true);
  assert.equal(data.inFlight?.mode, 'batch', 'la intención queda registrada antes del ACK incierto');
  assert.equal(Object.keys(data.queue).length, 1);
  assert.equal(data.confirmed[Object.keys(data.queue)[0]], undefined, 'nada se confirma con un ACK inválido');
  // El validador es durable solo porque la candidata ya está en la cola, no por el ACK.
  assert.equal(data.newsFeeds.infod.etag, 'W/"amb"');
  await assert.rejects(runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: receiver().fetch, now }),
    /DAILY_HALTED_REVIEW_REQUIRED/);
});

test('Comunicación Tucumán entra como candidata oficial por su extractor HTML y se deduplica', async () => {
  const store = memory();
  const source = feeds({ 'www.comunicaciontucuman.gob.ar': { html: [
    { id: 244512, slug: 'celebraron-dia', title: 'Celebraron el Día de la Educación', date: '27 Nov 2026' },
    { id: 244473, slug: 'nuevos-materiales', title: 'Escuelas con nuevos materiales', date: '25 Nov 2026' },
  ] } });
  const sink = receiver();
  const later = new Date('2026-11-29T12:00:00Z');
  const first = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now: later });
  assert.equal(first.created, 2);
  assert.deepEqual(sink.bodies.map(body => body.articles[0].feedKey), ['comtucuman', 'comtucuman']);
  assert.ok(sink.bodies.every(body => body.articles[0].url.startsWith('https://www.comunicaciontucuman.gob.ar/noticia/educacion/')));
  assert.equal(store.state().data.newsFeeds.comtucuman.status, 'OK');
  assert.equal(store.state().data.newsFeeds.comtucuman.notModified, false);

  const second = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now: later });
  assert.equal(second.created, 0);
  assert.equal(sink.bodies.length, 2, 'la misma nota no se reenvía en la corrida siguiente');
});

test('las secciones Gobernación y Economía aportan noticias pertinentes y se deduplican por título y fecha', async () => {
  const store = memory();
  const source = feeds({
    'red.infd.edu.ar': { articles: [article('salario', 'Fri, 27 Nov 2026 12:00:00 GMT', 'Gobierno anunció cronograma de pago de salarios docentes')] },
    'www.comunicaciontucuman.gob.ar': { htmlByPath: {
      gobernacion: [
        { id: 1, slug: 'pago-docentes', title: 'Gobierno anunció cronograma de pago de salarios docentes', date: '27 Nov 2026' },
        { id: 2, slug: 'salud', title: 'Inauguran nuevo centro de salud', date: '27 Nov 2026' },
      ],
      'economia-produccion': [
        { id: 3, slug: 'paritaria', title: 'Provincia y gremios docentes acordaron paritaria salarial', date: '26 Nov 2026' },
        { id: 4, slug: 'turismo', title: 'Turismo registró crecimiento provincial', date: '25 Nov 2026' },
      ],
    } },
  });
  const sink = receiver();
  const result = await runDailyNews(config, sha, { store, sourceFetch: source.fetch, receiverFetch: sink.fetch, now: new Date('2026-11-29T12:00:00Z') });
  assert.equal(result.created, 2);
  assert.deepEqual(sink.bodies.map(body => body.articles[0].title), [
    'Gobierno anunció cronograma de pago de salarios docentes',
    'Provincia y gremios docentes acordaron paritaria salarial',
  ]);
  assert.equal(new Set(sink.bodies.map(body => `${body.articles[0].title}|${body.articles[0].publishedAt.slice(0, 10)}`)).size, 2);
  assert.equal(result.feeds.govtucuman.articles, 1);
  assert.equal(result.feeds.economia.articles, 1);
});

test('CTERA está autorizada en el registro y el receptor acepta su feed/host exactos', async () => {
  const { NEWS_FEEDS } = await import('../lib/news-discovery.ts');
  const ctera = NEWS_FEEDS.find(feed => feed.key === 'ctera');
  assert.ok(ctera, 'el runner debe incluir CTERA en NEWS_FEEDS');
  assert.equal(ctera.host, 'ctera.org.ar');
  assert.equal(ctera.type, 'union');
  const { importNewsCandidates } = await import('../lib/news-discovery.ts');
  const articleRow = { feed: ctera, title: 'Nota gremial local', url: 'https://ctera.org.ar/local-ctera/',
    publishedAt: '2026-11-06T12:00:00.000Z', updatedAt: '2026-11-06T12:00:00.000Z', fingerprint: 'd'.repeat(64) };
  const database = { prepare: () => ({ bind: () => ({ first: async () => null }) }), batch: async () => {} };
  const result = await importNewsCandidates(database, [articleRow], now, 5);
  assert.equal(result.created, 1, 'el receptor acepta la fuente CTERA por su registro, no por una lista aparte');
  const spoofed = { ...articleRow, url: 'https://attacker.example/local-ctera/' };
  await assert.rejects(importNewsCandidates(database, [spoofed], now, 5), /NEWS_ARTICLE_INVALID/);
});
