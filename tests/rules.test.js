import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, reduce, initialState, tabVideoKey, keysForTab } from '../rules.js';

test('same-tab second video keeps recording when first ends', () => {
  let st = { ...initialState(), phase: 'RECORDING', owned: true };
  st = reduce(st, { action: 'NONE' }, { kind: 'PLAY', tabId: 'a', videoId: 'v1' }, 0);
  st = reduce(st, { action: 'NONE' }, { kind: 'PLAY', tabId: 'a', videoId: 'v2' }, 0);
  assert.equal(decide(st, { kind: 'ENDED', tabId: 'a', videoId: 'v1' }, S(), 0).action, 'NONE');
  st = reduce(st, { action: 'NONE' }, { kind: 'ENDED', tabId: 'a', videoId: 'v1' }, 0);
  assert.deepEqual(st.playingTabs, { [tabVideoKey('a', 'v2')]: 1 });
  assert.deepEqual(keysForTab(st.playingTabs, 'a'), [tabVideoKey('a', 'v2')]);
});

test('abandoned tab clears all its videos and follows WAIT_X', () => {
  let st = { ...initialState(), phase: 'RECORDING', owned: true };
  st = reduce(st, { action: 'NONE' }, { kind: 'PLAY', tabId: 'a', videoId: 'v1' }, 0);
  st = reduce(st, { action: 'NONE' }, { kind: 'PLAY', tabId: 'a', videoId: 'v2' }, 0);
  const ev = { kind: 'PAUSE', tabId: 'a', abandoned: true };
  const d = decide(st, ev, S(), 0);
  assert.equal(d.action, 'SCHEDULE');
  assert.equal(d.timer, 'PAUSE');
  st = reduce(st, d, ev, 0);
  assert.deepEqual(st.playingTabs, {});
});

const S = () => ({
  masterMode: 'AUTO',
  pauseMode: 'WAIT_X',
  pauseGraceSec: 30,
  endScope: 'CONTINUOUS',
  gapWindowSec: 60,
  maxFileMinutes: 0,
  adsMode: 'PAUSE_WITH_BUFFER',
  adPauseDelaySec: 2,
  resumeEarlySec: 2,
  promptTimeoutSec: 60,
  oneOnlyRearmMin: 5,
});

const PLAY = (tabId, recordingNow = false) => ({ kind: 'PLAY', tabId, videoId: 'v1', recordingNow });
const PAUSE = (tabId) => ({ kind: 'PAUSE', tabId, videoId: 'v1', recordingNow: true });
const ENDED = (tabId) => ({ kind: 'ENDED', tabId, videoId: 'v1' });

test('PLAY from idle starts recording', () => {
  const d = decide(initialState(), PLAY('a'), S(), 0);
  assert.equal(d.action, 'START');
});

test('PLAY while OFF does nothing', () => {
  const d = decide(initialState(), PLAY('a'), { ...S(), masterMode: 'OFF' }, 0);
  assert.equal(d.action, 'NONE');
});

test('WAIT_X boundary: resume at 29s keeps, expiry at 31s stops', () => {
  let st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
  const dPause = decide(st, PAUSE('a'), S(), 0);
  assert.equal(dPause.action, 'SCHEDULE');
  assert.equal(dPause.timer, 'PAUSE');
  assert.equal(dPause.delayMs, 30_000);

  st = reduce(st, { action: 'NONE' }, PAUSE('a'), 0);
  assert.deepEqual(st.playingTabs, {});

  // resume before grace ends: already recording -> keep going
  st = { ...st, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
  assert.equal(decide(st, PLAY('a', true), S(), 29_000).action, 'NONE');

  // grace expires with nothing playing -> stop
  st = { ...st, playingTabs: {} };
  assert.equal(decide(st, { kind: 'PAUSE_TIMEOUT' }, S(), 31_000).action, 'STOP');
});

test('gap boundary: next play at 59s continues file, at 61s stops', () => {
  const st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: {} };
  const dEnd = decide(st, ENDED('a'), S(), 0);
  assert.equal(dEnd.action, 'SCHEDULE');
  assert.equal(dEnd.timer, 'GAP');
  assert.equal(dEnd.delayMs, 60_000);

  assert.equal(decide(st, PLAY('b', true), S(), 59_000).action, 'NONE');
  assert.equal(decide(st, { kind: 'GAP_TIMEOUT' }, S(), 61_000).action, 'STOP');
});

test('ONE_ONLY stops at true end and ignores replays until re-arm', () => {
  const settings = { ...S(), endScope: 'ONE_ONLY' };
  let st = reduce(initialState(), decide(initialState(), PLAY('a'), settings, 0), PLAY('a'), 0);
  st = { ...st, owned: true };
  const dEnd = decide(st, ENDED('a'), settings, 100_000);
  assert.equal(dEnd.action, 'STOP');
  st = reduce(st, dEnd, ENDED('a'), 100_000, settings);
  assert.equal(st.oneOnlyFired, true);

  assert.equal(decide(st, PLAY('a'), settings, 100_000 + 60_000).action, 'NONE');
  assert.equal(decide(st, PLAY('a'), settings, 100_000 + 6 * 60_000).action, 'START');
});

test('ad pause delayed 2s, resume when remaining <= 2s', () => {
  const st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
  const dAd = decide(st, { kind: 'AD_START' }, S(), 0);
  assert.equal(dAd.action, 'SCHEDULE');
  assert.equal(dAd.timer, 'AD_PAUSE');
  assert.equal(dAd.delayMs, 2_000);

  const dDue = decide(st, { kind: 'AD_PAUSE_DUE' }, S(), 2_000);
  assert.equal(dDue.action, 'PAUSE');
  const paused = reduce(st, dDue, { kind: 'AD_PAUSE_DUE' }, 2_000);
  assert.equal(paused.phase, 'RECORD_PAUSED');

  assert.equal(decide(paused, { kind: 'AD_TICK', remainingSec: 5 }, S(), 3_000).action, 'NONE');
  assert.equal(decide(paused, { kind: 'AD_TICK', remainingSec: 2 }, S(), 8_000).action, 'RESUME');
  assert.equal(decide(paused, { kind: 'AD_END' }, S(), 10_000).action, 'RESUME');
});

test('pre-existing recording is foreign and never stopped', () => {
  let st = reduce(initialState(), decide(initialState(), PLAY('a', true), S(), 0), PLAY('a', true), 0);
  assert.equal(st.foreign, true);
  assert.equal(decide(st, ENDED('a'), S(), 50_000).action, 'NONE');
  assert.equal(decide(st, PAUSE('a'), S(), 50_000).action, 'NONE');
});

test('PROMPT asks, timeout auto-keeps', () => {
  const settings = { ...S(), pauseMode: 'PROMPT' };
  const st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: {} };
  const d = decide(st, PAUSE('a'), settings, 0);
  assert.equal(d.action, 'PROMPT');
  assert.equal(decide(st, { kind: 'PROMPT_TIMEOUT' }, settings, 60_000).action, 'NONE');
});

test('ENDED in one tab never stops while another tab plays', () => {
  const st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1, [tabVideoKey('b', 'v1')]: 1 } };
  assert.equal(decide(st, ENDED('a'), S(), 0).action, 'NONE');
  assert.equal(decide(st, PAUSE('a'), S(), 0).action, 'NONE');
});

test('MAXFILE_DUE restarts an owned recording', () => {
  const st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
  assert.equal(decide(st, { kind: 'MAXFILE_DUE' }, S(), 0).action, 'RESTART');
});
