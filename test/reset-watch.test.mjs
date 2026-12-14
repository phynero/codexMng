import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.mjs';
import { latestReset, createResetWatch } from '../server/reset-watch.mjs';
import { readPrivate, writePrivate } from '../server/credentials.mjs';
import { isResetExpected, noticeKey, timing } from '../public/reset-notice.mjs';
import { setLanguage } from '../public/i18n.mjs';

const announcement = {
  tier: 'primary', verificationStatus: 'primary_verified', role: 'announcement',
  publishedAt: '2026-12-02T04:44:12Z', sourceUrl: 'https://x.com/thsottiaux/status/2127987172976529572',
};
const event = {
  eventId: 'reset-2026-12-02-a529572', revision: 1, resetType: 'automatic_global', lifecycle: 'announced',
  verificationStatus: 'primary_verified', targetWindowText: 'tomorrow by EOD', evidence: [announcement],
};
const feed = (...events) => ({ schemaVersion: '1.0', dataAsOf: '2026-12-03T09:00:00Z', events });
const now = Date.parse('2026-12-03T09:00:00Z');

test('only sourced automatic resets qualify, never hints, grants, or untrusted links', () => {
  for (const change of [
    { resetType: 'banked' }, { lifecycle: 'possible' }, { verificationStatus: 'unverified' },
    { evidence: [] }, { lifecycle: 'confirmed' }, { evidence: [{ ...announcement, tier: 'secondary' }] },
    { evidence: [{ ...announcement, sourceUrl: 'https://x.com.evil.example/thsottiaux/status/123' }] },
    { evidence: [{ ...announcement, sourceUrl: 'javascript:alert(1)' }] },
    { evidence: [{ ...announcement, publishedAt: '2027-01-01T00:00:00Z' }] },
  ]) {
    assert.equal(latestReset(feed({ ...event, ...change }), now), null);
  }
  assert.equal(latestReset({ ...feed(), possibleSignals: [event] }, now), null);
  assert.throws(() => latestReset({ ...feed(event), schemaVersion: '2.0' }, now));
});

test('a post can confirm the previous reset and announce a new one simultaneously', () => {
  const previous = { ...event, eventId: 'previous', lifecycle: 'confirmed', evidence: [{ ...announcement, role: 'confirmation' }] };
  const notice = latestReset(feed(previous, event), now);
  assert.equal(notice.stage, 'announced');
  assert.equal(notice.id, event.eventId);
  assert.equal(noticeKey(notice), noticeKey(latestReset(feed({ ...event, revision: 2 }), now)));
  const confirmation = {
    ...announcement, role: 'confirmation', publishedAt: '2026-12-03T07:47:17Z',
    sourceUrl: 'https://x.com/thsottiaux/status/2128395632465576043',
  };
  const done = latestReset(feed({ ...event, lifecycle: 'confirmed', revision: 3, evidence: [confirmation, announcement] }), now);
  assert.equal(done.stage, 'confirmed');
  assert.equal(done.url, confirmation.sourceUrl);
  assert.notEqual(noticeKey(notice), noticeKey(done));
  assert.notEqual(noticeKey(notice), noticeKey({ ...notice, expected: now }));
  assert.equal(timing(done), '');
});

test('rollout, schedule changes, expiration and withdrawal have their own states', () => {
  for (const [lifecycle, role, stage] of [
    ['rolling_out', 'rollout', 'rollout'], ['announced', 'timing_update', 'update'],
    ['expired_unconfirmed', 'announcement', 'expired'], ['retracted', 'retraction', 'withdrawn'],
  ]) {
    assert.equal(latestReset(feed({ ...event, lifecycle, evidence: [{ ...announcement, role }] }), now).stage, stage);
  }
});

test('red highlighting follows active resets and stops at the deadline or a final status', () => {
  const item = latestReset(feed(event), now);
  assert.equal(isResetExpected(item, item.published), true);
  assert.equal(isResetExpected(item, Date.parse('2026-12-03T08:00:00Z')), false);
  assert.equal(isResetExpected(null, now), false);
  for (const stage of ['confirmed', 'expired', 'withdrawn']) {
    assert.equal(isResetExpected({ ...item, stage, expected: now + 60000 }, now), false);
  }
  for (const stage of ['announced', 'update', 'rollout']) {
    assert.equal(isResetExpected({ ...item, stage, expected: now + 60000 }, now), true);
    assert.equal(isResetExpected({ ...item, stage, expected: now - 1 }, now), false);
  }
  assert.equal(isResetExpected({ ...item, window: '' }, now), true);
  assert.equal(isResetExpected({ ...item, stage: 'update', window: '' }, now), false);
});

test('Pacific tomorrow by EOD is a qualified Shanghai deadline, including in summer', () => {
  setLanguage('zh-CN', { persist: false });
  const item = latestReset(feed(event), now);
  assert.match(timing(item, item.published), /美西.*北京时间 12\/03 16:00.*前/);
  assert.match(timing({ ...item, published: Date.parse('2026-07-02T04:44:12Z') }, 0), /07\/03 15:00/);
  assert.match(timing({ ...item, window: 'by 8pm PST', expected: Date.parse('2026-12-12T04:00:00Z') }, now), /北京时间 12\/12 12:00 前/);
  assert.match(timing(item, now), /尚未确认/);
  assert.equal(item.stage, 'announced');
});

const fourHours = 4 * 60 * 60_000;
async function resetFixture(t) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'deck-reset-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sample = feed({ ...event, evidence: [{ ...announcement, publishedAt: new Date(Date.now() - 60000).toISOString() }] });
  sample.dataAsOf = new Date().toISOString();
  return { dir, file: path.join(dir, 'reset-watch.json'), sample };
}

test('only the web check requests the feed, sharing one fetch across tabs and service restarts', async t => {
  const { dir, file, sample } = await resetFixture(t);
  let calls = 0;
  const loadResetFeed = async () => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 25));
    return sample;
  };
  const app = await createApp({ desktop: false, dataDir: dir, pollIntervalMs: 0, health: { codexAvailable: true },
    resetWatch: true, loadResetFeed });
  try {
    const url = await app.listen(0);
    const state = await (await fetch(url + '/api/state')).json();
    assert.equal(state.resetWatch.nextCheckAt, 0);
    assert.equal(calls, 0);
    assert.deepEqual(state.accounts, []);
    const get = async () => (await fetch(url + '/api/reset-watch')).json();
    const [first, second] = await Promise.all([get(), get()]);
    assert.deepEqual(first, second);
    assert.equal(first.latest.url, announcement.sourceUrl);
    assert.equal(first.nextCheckAt - first.attemptedAt, fourHours);
    assert.deepEqual(await get(), first);
    assert.equal(calls, 1);
    assert.deepEqual((await (await fetch(url + '/api/state')).json()).resetWatch, first);
    assert.equal((await fetch(url + '/data/reset-watch.json')).status, 404);
  } finally { await app.close(); }
  const saved = await readPrivate(file);
  const cached = await createResetWatch(dir, loadResetFeed);
  try {
    assert.deepEqual(await cached.check(), { ...saved, nextCheckAt: saved.attemptedAt + fourHours });
    assert.equal(calls, 1);
  } finally { cached.close(); }
});

test('old caches honor the four-hour interval and a failed check preserves data and retry time', async t => {
  const { dir, file, sample } = await resetFixture(t);
  const old = {
    startedAt: Date.now() - 2 * fourHours, checkedAt: Date.now() - 60 * 60_000,
    latest: latestReset(sample), dataAsOf: Date.parse(sample.dataAsOf), failed: false,
  };
  let calls = 0;
  const offline = async () => { calls++; throw new Error('offline'); };
  await writePrivate(file, old);
  const cached = await createResetWatch(dir, offline);
  assert.equal((await cached.check()).nextCheckAt, old.checkedAt + fourHours);
  assert.equal(calls, 0);
  cached.close();
  await writePrivate(file, { ...old, checkedAt: Date.now() - fourHours - 1 });
  const watch = await createResetWatch(dir, offline);
  assert.equal(calls, 0);
  const failed = await watch.check();
  assert.equal(calls, 1);
  assert.equal(failed.failed, true);
  assert.deepEqual(failed.latest, old.latest);
  assert.equal(failed.nextCheckAt, failed.attemptedAt + fourHours);
  assert.deepEqual(await watch.check(), failed);
  watch.close();
  const afterRestart = await createResetWatch(dir, offline);
  assert.deepEqual(await afterRestart.check(), failed);
  assert.equal(calls, 1);
  afterRestart.close();
});

test('disabled web checks never load an announcement feed', async t => {
  const { dir } = await resetFixture(t);
  let calls = 0;
  const app = await createApp({ desktop: false, dataDir: dir, pollIntervalMs: 0, health: { codexAvailable: true },
    resetWatch: false, loadResetFeed: async () => { calls++; } });
  try {
    const url = await app.listen(0);
    assert.equal(await (await fetch(url + '/api/reset-watch')).json(), null);
    assert.equal((await (await fetch(url + '/api/state')).json()).resetWatch, null);
    assert.equal(calls, 0);
  } finally { await app.close(); }
});
