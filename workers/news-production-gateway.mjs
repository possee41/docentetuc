// News production-only entry: the News-only gate retains authentication, D1
// identity, lease ownership and automatic expiry. It imports no FDCI, SIME,
// public-source, Juntas, checkpoint or web runtime. This wrapper never touches the
// shared production receiver used by SIME, INFoD or CeNET, and it is closed by
// default through NEWS_PRODUCTION_ENABLED=false.
import gateway from './news-only-gateway.mjs';
const worker = 'docentetuc-news-production-1-2';
const database = '01a2452c-0001-7f7d-b98b-1f14f978b606';
export function createNewsProductionGateway(delegate = gateway) { return { async fetch(request, env) {
  if (env.DOCENTETUC_MAINTENANCE_MODE === 'true') return Response.json({ error: 'Mantenimiento.' }, { status: 503 });
  const url = new URL(request.url);
  if (env.AUTH_DATABASE_BACKEND !== 'turso' || env.NEWS_PRODUCTION_ENABLED !== 'true' || env.DAILY_SOURCES_ENABLED !== 'true' ||
      env.DAILY_RECEIVER_NAME !== worker ||
      env.IMPORT_DATABASE_ID !== database || env.IMPORT_DATABASE_NAME !== 'docentetuc-private-prod' ||
      env.IMPORT_GATE_ENABLED !== 'false' || env.IMPORT_GATE_LEASE_REQUIRED !== 'true' ||
      env.IMPORT_GATE_ALLOWED_SOURCE !== 'news')
    return Response.json({ error: 'NEWS_DISABLED' }, { status: 503 });
  if (!['/api/internal/news-discovery', '/api/internal/import-identity', '/api/internal/import-gate'].includes(url.pathname) ||
      url.pathname.endsWith('import-identity') && url.searchParams.get('source') !== 'news')
    return new Response(null, { status: 404 });
  if (url.pathname.endsWith('import-gate')) {
    const reader = request.body?.getReader();
    if (!reader) return new Response(null, { status: 400 });
    let bytes = 0, text = '';
    const decoder = new TextDecoder();
    try {
      while (true) { const { done, value } = await reader.read(); if (done) break;
        bytes += value.byteLength; if (bytes > 1024) { await reader.cancel(); return new Response(null, { status: 413 }); }
        text += decoder.decode(value, { stream: true }); }
      text += decoder.decode(); const body = JSON.parse(text);
      if (body.source !== 'news' || body.action === 'open' &&
          (!Number.isInteger(body.ttlSeconds) || body.ttlSeconds < 60 || body.ttlSeconds > 600)) return new Response(null, { status: 400 });
      request = new Request(request.url, { method: request.method, headers: request.headers, body: text });
    } catch { return new Response(null, { status: 400 }); }
  }
  return delegate.fetch(request, env);
} }; }
const newsProductionGateway = createNewsProductionGateway();

export default newsProductionGateway;
