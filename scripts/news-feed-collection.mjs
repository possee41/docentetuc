import { createHash } from 'node:crypto';
import { NEWS_FEEDS, NEWS_HTML_FEEDS, NEWS_FEED_STALE_DAYS, fetchNewsFeedConditional } from '../lib/news-discovery.ts';
import { diagnoseNewsFeed } from './news-feed-diagnostics.mjs';
import { extractNewsHtml } from './news-html-extractor.mjs';
import { sealDailyState } from './daily-sync-state.mjs';

// Each feed is an independent snapshot. Never infer deletions from a failed feed.
// Conditional validators only travel in the request; durability is decided in
// newsFeedStateStore once the observed candidates are preserved by the ledger.
export function feedFreshness(latestPublishedAt, now = new Date()) {
  if (typeof latestPublishedAt !== 'string' || Number.isNaN(Date.parse(latestPublishedAt)))
    return { freshness: 'unknown', ageDays: null, stale: false };
  const ageDays = Math.floor((now.getTime() - Date.parse(latestPublishedAt)) / 86_400_000);
  return { freshness: ageDays > NEWS_FEED_STALE_DAYS ? 'stale' : 'current', ageDays, stale: ageDays > NEWS_FEED_STALE_DAYS };
}

const failureType = code => code === 'NEWS_SOURCE_FAILED' ? null : /^NEWS_[A-Z]+_([A-Z]+)$/.exec(code ?? '')?.[1] ?? null;

export async function collectNewsFeeds(fetcher = fetch, now = new Date(), { feedState = {} } = {}) {
  const items = [], feeds = {}, validators = {}, feedItems = {};
  const seenStories = new Set();
  const uniqueArticles = articles => articles.filter(article => {
    const key = `${article.title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}|${article.publishedAt.slice(0, 10)}`;
    if (seenStories.has(key)) return false;
    seenStories.add(key);
    return true;
  });
  for (const feed of NEWS_FEEDS) {
    const previous = feedState?.[feed.key] ?? {};
    const latestBefore = typeof previous.latestPublishedAt === 'string' ? previous.latestPublishedAt : null;
    try {
      const outcome = await diagnoseNewsFeed(feed, () => fetchNewsFeedConditional(feed, {
        etag: previous.etag ?? null, lastModified: previous.lastModified ?? null }, fetcher, now));
      const latest = [latestBefore, outcome.latestPublishedAt]
        .filter(value => typeof value === 'string' && Number.isFinite(Date.parse(value)))
        .reduce((max, value) => !max || Date.parse(value) > Date.parse(max) ? value : max, null);
      const age = feedFreshness(latest, now);
      feeds[feed.key] = { status: 'OK', notModified: outcome.notModified, noNews: outcome.notModified || outcome.articles.length === 0,
        articles: outcome.articles.length, checkedAt: now.toISOString(), error: null, errorType: null,
        latestPublishedAt: latest, freshness: age.freshness, ageDays: age.ageDays, stale: age.stale };
      validators[feed.key] = { etag: outcome.etag ?? null, lastModified: outcome.lastModified ?? null };
      const accepted = uniqueArticles(outcome.articles);
      feedItems[feed.key] = accepted.map(article => ({ id: createHash('sha256').update(article.url).digest('hex'), contentHash: article.fingerprint }));
      for (const article of accepted) items.push({ id: createHash('sha256').update(article.url).digest('hex'), contentHash: article.fingerprint, publishedAt: article.publishedAt,
        article: { feedKey: feed.key, title: article.title, url: article.url, publishedAt: article.publishedAt, updatedAt: article.updatedAt, fingerprint: article.fingerprint, ...(article.summary ? { summary: article.summary } : {}) } });
    } catch (error) {
      const code = new RegExp(`^NEWS_${feed.key.toUpperCase()}_[A-Z_]+$`).test(error?.message ?? '') ? error.message : 'NEWS_SOURCE_FAILED';
      const age = feedFreshness(latestBefore, now);
      feeds[feed.key] = { status: 'ERROR', notModified: false, noNews: false, articles: 0, checkedAt: now.toISOString(),
        error: code, errorType: failureType(code), latestPublishedAt: latestBefore,
        freshness: age.freshness, ageDays: age.ageDays, stale: age.stale };
      // A failure keeps the last known validators: they belong to the last successful body.
      validators[feed.key] = { etag: previous.etag ?? null, lastModified: previous.lastModified ?? null };
      feedItems[feed.key] = [];
    }
  }
  // HTML sources use their own extractor and never share the RSS parser. They have no
  // ETag/Last-Modified validators: each run re-reads the bounded listing.
  for (const feed of NEWS_HTML_FEEDS) {
    const previous = feedState?.[feed.key] ?? {};
    const latestBefore = typeof previous.latestPublishedAt === 'string' ? previous.latestPublishedAt : null;
    try {
      const outcome = await diagnoseNewsFeed(feed, () => extractNewsHtml(feed, fetcher, now));
      const latest = [latestBefore, outcome.latestPublishedAt]
        .filter(value => typeof value === 'string' && Number.isFinite(Date.parse(value)))
        .reduce((max, value) => !max || Date.parse(value) > Date.parse(max) ? value : max, null);
      const age = feedFreshness(latest, now);
      feeds[feed.key] = { status: 'OK', notModified: false, noNews: outcome.articles.length === 0,
        articles: outcome.articles.length, checkedAt: now.toISOString(), error: null, errorType: null,
        latestPublishedAt: latest, freshness: age.freshness, ageDays: age.ageDays, stale: age.stale };
      validators[feed.key] = { etag: null, lastModified: null };
      const accepted = uniqueArticles(outcome.articles);
      feedItems[feed.key] = accepted.map(article => ({ id: createHash('sha256').update(article.url).digest('hex'), contentHash: article.fingerprint }));
      for (const article of accepted) items.push({ id: createHash('sha256').update(article.url).digest('hex'), contentHash: article.fingerprint, publishedAt: article.publishedAt,
        article: { feedKey: feed.key, title: article.title, url: article.url, publishedAt: article.publishedAt, updatedAt: article.updatedAt, fingerprint: article.fingerprint, ...(article.summary ? { summary: article.summary } : {}) } });
    } catch (error) {
      const code = new RegExp(`^NEWS_${feed.key.toUpperCase()}_[A-Z_]+$`).test(error?.message ?? '') ? error.message : 'NEWS_SOURCE_FAILED';
      const age = feedFreshness(latestBefore, now);
      feeds[feed.key] = { status: 'ERROR', notModified: false, noNews: false, articles: 0, checkedAt: now.toISOString(),
        error: code, errorType: failureType(code), latestPublishedAt: latestBefore,
        freshness: age.freshness, ageDays: age.ageDays, stale: age.stale };
      validators[feed.key] = { etag: previous.etag ?? null, lastModified: previous.lastModified ?? null };
      feedItems[feed.key] = [];
    }
  }
  return { items, feeds, validators, feedItems, usable: Object.values(feeds).some(f => f.status === 'OK'),
    complete: Object.values(feeds).every(f => f.status === 'OK') };
}

// News-only health overlay: other daily sources and their state format stay untouched.
export function newsFeedStateStore(store, collection) {
  return { load: () => store.load(), save: (previous, next) => {
    const snapshot = collection();
    if (!snapshot) return store.save(previous, next);
    const stored = previous.state.data.newsFeeds ?? {};
    // A validator is durable only once every article observed for that feed is already
    // preserved: either acknowledged (confirmed) or queued in this same sealed state.
    // Otherwise the previous validators are kept and the feed is downloaded again.
    const preserved = key => (snapshot.feedItems?.[key] ?? []).every(row =>
      next.data.confirmed?.[row.id] === row.contentHash || next.data.queue?.[row.id]?.contentHash === row.contentHash);
    const feeds = Object.fromEntries(Object.entries(snapshot.feeds).map(([key, feed]) => {
      const prior = stored[key] ?? {};
      const validators = snapshot.validators?.[key] ?? {};
      const durable = preserved(key);
      return [key, { ...feed,
        lastSuccessAt: feed.status === 'OK' ? feed.checkedAt : prior.lastSuccessAt ?? null,
        etag: durable ? validators.etag ?? null : prior.etag ?? null,
        lastModified: durable ? validators.lastModified ?? null : prior.lastModified ?? null,
        validatorsSavedAt: durable && feed.status === 'OK' && !feed.notModified ? feed.checkedAt : prior.validatorsSavedAt ?? null }];
    }));
    return store.save(previous, sealDailyState({ ...next.data, newsFeeds: feeds, newsCollectionComplete: snapshot.complete,
      lastSuccessAt: snapshot.complete ? next.data.lastSuccessAt : previous.state.data.lastSuccessAt }));
  } };
}

export function newsCollectionResult(result, snapshot) {
  return { ...result, batchDrained: result.completed, completed: result.completed && snapshot.complete,
    status: snapshot.complete ? 'OK' : 'PARTIAL', feeds: snapshot.feeds };
}
