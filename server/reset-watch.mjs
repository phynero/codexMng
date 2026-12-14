import path from 'node:path';
import { readPrivate, writePrivate } from './credentials.mjs';

const FEED = 'https://nextreset.org/api/v1/events.json';
const INTERVAL = 4 * 60 * 60_000;
const timestamp = value => typeof value === 'string' ? Date.parse(value) : NaN;
const source = /^https:\/\/(?:x|twitter)\.com\/(?:thsottiaux|OpenAI|OpenAIDevs|OpenAICodex)\/status\/\d+$/i;

function stageFor(lifecycle, role) {
  if (['retracted', 'cancelled', 'canceled'].includes(lifecycle)) return 'withdrawn';
  if (lifecycle === 'expired_unconfirmed') return 'expired';
  if (lifecycle === 'corrected') return 'update';
  if (lifecycle === 'confirmed') return role === 'confirmation' ? 'confirmed' : null;
  if (!['announced', 'scheduled', 'rollout', 'rolling_out', 'in_progress', 'pending_confirmation'].includes(lifecycle)) return null;
  if (role === 'timing_update') return 'update';
  if (role === 'rollout') return 'rollout';
  if (role === 'announcement') return 'announced';
  return null;
}

// Match the phase to the actual post. One post can both confirm yesterday's
// reset and announce tomorrow's. In that case show the upcoming one first.
export function latestReset(feed, now = Date.now()) {
  if (feed?.schemaVersion !== '1.0' || !Array.isArray(feed.events) || !(timestamp(feed.dataAsOf) <= now + 60_000)) {
    throw new Error('Invalid reset feed');
  }
  const notices = [];
  for (const event of feed.events) {
    if (event?.resetType !== 'automatic_global' || event.verificationStatus !== 'primary_verified' ||
        !Array.isArray(event.evidence) || !Number.isSafeInteger(event.revision) ||
        !/^[a-z0-9-]{1,100}$/i.test(event.eventId ?? '')) continue;
    for (const post of event.evidence) {
      const stage = stageFor(event.lifecycle, post?.role);
      const published = timestamp(post?.publishedAt);
      if (!stage || post?.tier !== 'primary' || post.verificationStatus !== 'primary_verified' ||
          !source.test(post.sourceUrl) || !(published <= now + 60_000)) continue;
      notices.push({
        id: event.eventId, revision: event.revision, stage, published, url: post.sourceUrl,
        expected: timestamp(event.expectedAt) || null,
        window: typeof event.targetWindowText === 'string' ? event.targetWindowText.slice(0, 100) : '',
        plans: Array.isArray(event.affectedPlans) ? event.affectedPlans.filter(p => typeof p === 'string' && p.length <= 40).slice(0, 10) : [],
      });
    }
  }
  const priority = ['expired', 'confirmed', 'rollout', 'announced', 'update', 'withdrawn'];
  notices.sort((a, b) => b.published - a.published || priority.indexOf(b.stage) - priority.indexOf(a.stage) || b.revision - a.revision);
  return notices[0] ?? null;
}

async function fetchFeed(signal) {
  const response = await fetch(FEED, {
    signal, redirect: 'error', credentials: 'omit',
    headers: { Accept: 'application/json', 'User-Agent': 'CodexDeck/1.0 (local reset watch)' },
  });
  if (!response.ok) throw new Error('Reset feed unavailable');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Reset feed too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export async function createResetWatch(dataDir, load = fetchFeed) {
  const file = path.join(dataDir, 'reset-watch.json');
  const cached = await readPrivate(file, { optional: true }).catch(() => null);
  let state = { startedAt: Date.now(), checkedAt: null, dataAsOf: null, latest: null, failed: false };
  const saved = cached?.latest;
  if (Number.isFinite(cached?.startedAt) && Number.isFinite(cached.attemptedAt ?? cached.checkedAt) &&
      (!saved || (source.test(saved.url) && Array.isArray(saved.plans) && Number.isFinite(saved.published)))) {
    const { startedAt, checkedAt, dataAsOf, latest, attemptedAt = checkedAt, failed = false } = cached;
    state = { startedAt, checkedAt, dataAsOf, latest, attemptedAt, failed };
  }
  // The browser requests a check. The server only caches and coalesces requests.
  const nextCheckAt = () => state.attemptedAt ? state.attemptedAt + INTERVAL : 0;
  const snapshot = () => ({ ...state, nextCheckAt: nextCheckAt() });
  let pending, request, closed = false;
  async function refresh() {
    request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 10_000);
    const attemptedAt = Date.now();
    try {
      const feed = await load(request.signal);
      const latest = latestReset(feed);
      const dataAsOf = timestamp(feed.dataAsOf);
      if (dataAsOf < state.dataAsOf || (!latest && state.latest)) throw new Error('Incomplete reset feed');
      state = { startedAt: state.startedAt, attemptedAt, checkedAt: Date.now(), dataAsOf, latest, failed: false };
    } catch {
      if (request.signal.aborted && closed) return snapshot();
      state = { ...state, attemptedAt, failed: true };
    } finally {
      clearTimeout(timeout);
    }
    await writePrivate(file, state).catch(() => console.warn('无法写入重置公告缓存，将继续使用内存缓存。'));
    return snapshot();
  }
  return {
    state: snapshot,
    check() {
      if (pending) return pending;
      if (closed || Date.now() < nextCheckAt()) return snapshot();
      pending = refresh().finally(() => { pending = null; });
      return pending;
    },
    close() { closed = true; request?.abort(); },
  };
}
