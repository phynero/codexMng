import path from 'node:path';
import { readPrivate, writePrivate } from './credentials.mjs';

const FEED = 'https://nextreset.org/api/v1/events.json';
const INTERVAL = 10 * 60_000;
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

export async function startResetWatch(dataDir, load = fetchFeed) {
  const file = path.join(dataDir, 'reset-watch.json');
  const cached = await readPrivate(file, { optional: true }).catch(() => null);
  let state = { startedAt: Date.now(), checkedAt: null, dataAsOf: null, latest: null };
  const saved = cached?.latest;
  if (Number.isFinite(cached?.startedAt) && Number.isFinite(cached.checkedAt) && Number.isFinite(cached.dataAsOf) &&
      (!saved || (source.test(saved.url) && Array.isArray(saved.plans) && Number.isFinite(saved.published)))) {
    const { startedAt, checkedAt, dataAsOf, latest } = cached;
    state = { startedAt, checkedAt, dataAsOf, latest, failed: false };
  }
  let timer, request, stopped = false;
  async function poll() {
    request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 12_000);
    try {
      const feed = await load(request.signal);
      if (stopped) return;
      const latest = latestReset(feed);
      const dataAsOf = timestamp(feed.dataAsOf);
      if (dataAsOf < state.dataAsOf || (!latest && state.latest)) throw new Error('Incomplete reset feed');
      const next = { startedAt: state.startedAt, checkedAt: Date.now(), dataAsOf, latest, failed: false };
      await writePrivate(file, next);
      state = next;
    } catch {
      state = { ...state, failed: true };
    } finally {
      clearTimeout(timeout);
      if (!stopped) timer = setTimeout(poll, INTERVAL);
    }
  }
  // A quick service restart should reuse the previous successful response.
  const delay = Math.min(INTERVAL, (state.checkedAt ?? 0) + INTERVAL - Date.now());
  if (delay > 0) timer = setTimeout(poll, delay);
  else void poll();
  return {
    state: () => state,
    close() { stopped = true; clearTimeout(timer); request?.abort(); },
  };
}
