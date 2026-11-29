import test from 'node:test';
import assert from 'node:assert/strict';
import { NEWS_HTML_FEEDS } from '../lib/news-discovery.ts';
import { extractComTucumanArticles, extractNewsHtml, parseListingDate, NEWS_HTML_MAX_ARTICLES } from './news-html-extractor.mjs';

const feed = NEWS_HTML_FEEDS.find(source => source.key === 'comtucuman');
const now = new Date('2026-11-29T12:00:00Z');
const item = (id, slug, title, date) => `<div class="post-content">
  <h2 class="post-title"><a href="https://www.comunicaciontucuman.gob.ar/noticia/educacion/${id}/${slug}">${title}</a></h2>
  <div class="post-meta mb-7 p-0"><span class="post-date"><i class="fa fa-clock-o"></i> ${date} </span></div>
</div>`;
const listing = items => `<html><body><h1 class="titulo-sec">Educación</h1><div class="grid-box">${items.join('')}</div></body></html>`;
const transport = html => {
  const calls = [];
  const fetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } }); };
  return { fetch, calls };
};

test('extrae título, fecha y enlace original solo de la sección de educación', () => {
  const html = listing([
    item(244512, 'celebraron-dia', 'Celebraron el Día de la Educación', '27 Nov 2026'),
    item(244473, 'nuevos-materiales', 'Escuelas con nuevos materiales', '25 Nov 2026'),
  ]);
  const result = extractComTucumanArticles(html, feed, now);
  assert.equal(result.articles.length, 2);
  assert.deepEqual(result.articles[0], {
    feed,
    title: 'Celebraron el Día de la Educación',
    url: 'https://www.comunicaciontucuman.gob.ar/noticia/educacion/244512/celebraron-dia',
    publishedAt: '2026-11-27T12:00:00.000Z',
    updatedAt: '2026-11-27T12:00:00.000Z',
    fingerprint: result.articles[0].fingerprint,
  });
  assert.match(result.articles[0].fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(result.latestPublishedAt, '2026-11-27T12:00:00.000Z');
});

test('deduplica enlaces repetidos y descarta otro host, otra sección o sin fecha', () => {
  const html = listing([
    item(1, 'valida', 'Nota válida', '27 Nov 2026'),
    item(1, 'valida', 'Nota válida duplicada', '27 Nov 2026'),
    `<div class="post-content"><h2 class="post-title"><a href="https://attacker.example/noticia/educacion/2/falsa">Otra host</a></h2><span class="post-date">27 Nov 2026</span></div>`,
    `<div class="post-content"><h2 class="post-title"><a href="https://www.comunicaciontucuman.gob.ar/noticia/salud/3/falsa">Otra sección</a></h2><span class="post-date">27 Nov 2026</span></div>`,
    `<div class="post-content"><h2 class="post-title"><a href="https://www.comunicaciontucuman.gob.ar/noticia/educacion/4/sin-fecha">Sin fecha</a></h2><span class="post-date">próximamente</span></div>`,
    `<div class="post-content"><h2 class="post-title"><a href="https://www.comunicaciontucuman.gob.ar/noticia/educacion/5/con-query?x=1">Con query</a></h2><span class="post-date">27 Nov 2026</span></div>`,
  ]);
  const result = extractComTucumanArticles(html, feed, now);
  assert.deepEqual(result.articles.map(article => article.url), ['https://www.comunicaciontucuman.gob.ar/noticia/educacion/1/valida']);
});

test('ventana de 45 días: excluye archivo viejo pero informa la última publicación', () => {
  const html = listing([
    item(10, 'reciente', 'Reciente', '27 Nov 2026'),
    item(11, 'vieja', 'Vieja', '01 Ene 2025'),
  ]);
  const result = extractComTucumanArticles(html, feed, now);
  assert.equal(result.articles.length, 1);
  assert.equal(result.articles[0].title, 'Reciente');
  assert.equal(result.latestPublishedAt, '2026-11-27T12:00:00.000Z');
});

test('un cambio de estructura es un fallo de formato, nunca un éxito vacío', () => {
  assert.throws(() => extractComTucumanArticles('<html><body><div class="nuevo-layout">Sin notas</div></body></html>', feed, now), /NEWS_HTML_FORMAT/);
  assert.throws(() => extractComTucumanArticles(listing([`<div><h2><a href="https://www.comunicaciontucuman.gob.ar/noticia/educacion/9/x">Cambió el título</a></h2></div>`]), feed, now), /NEWS_HTML_FORMAT/);
});

test('límites de extracción: 20 artículos y 300 KB', () => {
  const many = Array.from({ length: 25 }, (_, index) => item(1000 + index, `nota-${index}`, `Nota ${index}`, '27 Nov 2026'));
  assert.equal(extractComTucumanArticles(listing(many), feed, now).articles.length, NEWS_HTML_MAX_ARTICLES);
  const huge = listing([item(1, 'valida', 'Válida', '27 Nov 2026')]) + 'x'.repeat(300_001);
  assert.throws(() => extractComTucumanArticles(huge, feed, now), /NEWS_HTML_TOO_LARGE/);
});

test('fechas argentinas válidas e inválidas', () => {
  assert.equal(parseListingDate('27 Nov 2026'), '2026-11-27T12:00:00.000Z');
  assert.equal(parseListingDate('1 Set 2026'), '2026-09-01T12:00:00.000Z');
  assert.equal(parseListingDate('31 Feb 2026'), null);
  assert.equal(parseListingDate('próximamente'), null);
});

test('transporte simulado: una sola descarga del listado, sin imágenes ni navegador', async () => {
  const source = transport(listing([item(1, 'unica', 'Única', '27 Nov 2026')]));
  const result = await extractNewsHtml(feed, source.fetch, now);
  assert.equal(result.articles.length, 1);
  assert.equal(source.calls.length, 1);
  assert.equal(source.calls[0].url, feed.url);
  assert.equal(source.calls[0].init.redirect, 'error');
  assert.ok(source.calls[0].init.signal, 'debe usar la señal de timeout');
  assert.ok(!source.calls.some(call => /\.(?:jpe?g|png|webp|gif)$/i.test(call.url)), 'nunca descarga imágenes');
});

test('respuestas inválidas fallan con códigos estables', async () => {
  const response = (body, init) => async () => new Response(body, init);
  await assert.rejects(extractNewsHtml(feed, response(null, { status: 503 }), now), /NEWS_HTML_HTTP_503/);
  await assert.rejects(extractNewsHtml(feed, response('{}', { status: 200, headers: { 'content-type': 'application/json' } }), now), /NEWS_HTML_CONTENT_TYPE_INVALID/);
  await assert.rejects(extractNewsHtml(feed, async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); }, now), /NEWS_HTML_TIMEOUT/);
  await assert.rejects(extractNewsHtml(feed, async () => { throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } }); }, now), /NEWS_HTML_NETWORK/);
  await assert.rejects(extractNewsHtml({ ...feed, url: 'https://attacker.example/secciones/6/educacion' }, async () => new Response(''), now), /NEWS_HTML_SOURCE_INVALID/);
  await assert.rejects(extractNewsHtml({ ...feed, url: 'https://www.comunicaciontucuman.gob.ar/secciones/6/educacion/pagina/2' }, async () => new Response(''), now), /NEWS_HTML_SOURCE_INVALID/);
});
