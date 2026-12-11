// Single source of truth for the only two approved News import targets.
// The runner never writes to the public app origin: it always goes through the
// dedicated News gateway that verifies D1 identity, lease ownership and TTL.
export const NEWS_CANARY_ORIGIN = 'https://docentetuc-news-canary-1-2.possee41.workers.dev';
export const NEWS_PRODUCTION_ORIGIN = 'https://docentetuc.com.ar';
export const NEWS_PRODUCTION_GATEWAY_ORIGIN = 'https://docentetuc-news-production-1-2.possee41.workers.dev';

export const NEWS_CANARY_DATABASE = Object.freeze({
  name: 'docentetuc-web-canary-1-2',
  id: '853e2f5d-89b1-46a3-9c1c-5cbd46784756',
});
export const NEWS_PRODUCTION_DATABASE = Object.freeze({
  name: 'docentetuc-private-prod',
  id: '01a2452c-0001-7f7d-b98b-1f14f978b606',
});

export const NEWS_CANARY_ENVIRONMENT = 'canary';
export const NEWS_PRODUCTION_ENVIRONMENT = 'production';

// Reject paths, queries, fragments and embedded credentials. Only a bare origin
// is accepted so a typo cannot silently change the receiver or gateway route.
export function approvedOrigin(value) {
  try {
    const url = new URL(value);
    return url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password ? url.origin : '';
  } catch {
    return '';
  }
}
