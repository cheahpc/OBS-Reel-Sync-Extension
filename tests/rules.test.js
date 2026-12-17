import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, reduce, initialState, tabVideoKey, keysForTab } from '../rules.js';

test('same-tab second video keeps recording when first ends', () => {
  const settings = { ...S(), endScope: 'SPLIT_EACH' };
  let st = { ...initialState(), phase: 'RECORDING', owned: true };
  st = reduce(st, { action: 'NONE' }, { kind: 'PLAY', tabId: 'a', videoId: 'v1' }, 0);
  st = reduce(st, { action: 'NONE' }, { kind: 'PLAY', tabId: 'a', videoId: 'v2' }, 0);
  assert.equal(decide(st, { kind: 'ENDED', tabId: 'a', videoId: 'v1' }, settings, 0).action, 'NONE');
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
  pauseMode: 'WAIT_X',
  pauseGraceSec: 30,
  endScope: 'TIMER',
  gapWindowSec: 60,
  maxFileMinutes: 0,
  oneOnlyLoops: 0,
  oneOnlyBufferSec: 0,
  adsMode: 'PAUSE_WITH_BUFFER',
  adPauseDelaySec: 2,
  resumeEarlySec: 2,
  promptTimeoutSec: 60,
  oneOnlyRearmMin: 5,
});

const PLAY = (tabId, recordingNow = false) => ({ kind: 'PLAY', tabId, videoId: 'v1', recordingNow });
const PAUSE = (tabId) => ({ kind: 'PAUSE', tabId, videoId: 'v1', recordingNow: true });
const ENDED = (tabId) => ({ kind: 'ENDED', tabId, videoId: 'v1' });

test('PLAY from idle while unarmed autostarts recording (default)', () => {
  assert.equal(decide(initialState(), PLAY('a'), S(), 0).action, 'START');
  const st = reduce(initialState(), { action: 'START' }, PLAY('a'), 0, S());
  assert.ok(st.playingTabs[tabVideoKey('a', 'v1')]);
  assert.equal(st.phase, 'RECORDING');
  assert.equal(st.sessionArmed, true);
});

test('PLAY from idle while armed starts recording', () => {
  const armed = { ...initialState(), sessionArmed: true };
  assert.equal(decide(armed, PLAY('a'), S(), 0).action, 'START');
});

test('WAIT_X boundary: resume at 29s keeps, expiry at 31s stops', () => {
  let st = { ...initialState(), phase: 'RECORDING', owned: true, sessionArmed: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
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

test('TIMER ignores ENDED entirely; recording continues across ends', () => {
  const st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
  assert.equal(decide(st, ENDED('a'), S(), 0).action, 'NONE');
  assert.equal(decide(st, ENDED('a'), { ...S(), endScope: 'CONTINUOUS' }, 0).action, 'NONE');
});

test('ONE_ONLY schedules END_CUTOFF at end, stops on due, ignores replays until re-arm', () => {
  const settings = { ...S(), endScope: 'ONE_ONLY' };
  const armed = { ...initialState(), sessionArmed: true };
  let st = reduce(armed, decide(armed, PLAY('a'), settings, 0), PLAY('a'), 0, settings);
  assert.equal(st.sessionArmed, true);
  st = { ...st, owned: true };
  const dEnd = decide(st, ENDED('a'), settings, 100_000);
  assert.equal(dEnd.action, 'SCHEDULE');
  assert.equal(dEnd.timer, 'END_CUTOFF');
  assert.equal(dEnd.delayMs, 0);
  st = reduce(st, dEnd, ENDED('a'), 100_000, settings);
  assert.equal(st.endLoops, 1);
  assert.equal(st.phase, 'RECORDING');

  const dDue = decide(st, { kind: 'END_CUTOFF_DUE' }, settings, 100_000);
  assert.equal(dDue.action, 'STOP');
  st = reduce(st, dDue, { kind: 'END_CUTOFF_DUE' }, 100_000, settings);
  assert.equal(st.oneOnlyFired, true);
  assert.equal(st.oneOnlyVideoKey, tabVideoKey('a', 'v1'));
  assert.equal(st.phase, 'IDLE');

  assert.equal(decide(st, PLAY('a'), settings, 100_000 + 60_000).action, 'NONE'); // same video still gated
  assert.equal(decide(st, { kind: 'PLAY', tabId: 'a', videoId: 'v2' }, settings, 100_000 + 60_000).action, 'START'); // next feed/new video resets gate
  assert.equal(decide(st, PLAY('a'), settings, 100_000 + 6 * 60_000).action, 'START');
});

test('ONE_ONLY allows oneOnlyLoops repeats after first end, then schedules cutoff with buffer', () => {
  const settings = { ...S(), endScope: 'ONE_ONLY', oneOnlyLoops: 2, oneOnlyBufferSec: 15 };
  let st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
  for (let i = 1; i <= 2; i += 1) {
    const d = decide(st, ENDED('a'), settings, i * 1_000);
    assert.equal(d.action, 'NONE');
    st = reduce(st, d, ENDED('a'), i * 1_000, settings);
    assert.equal(st.endLoops, i);
    assert.equal(st.phase, 'RECORDING');
    st = { ...st, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } }; // loop replayed
  }
  const dFinal = decide(st, ENDED('a'), settings, 3_000);
  assert.equal(dFinal.action, 'SCHEDULE');
  assert.equal(dFinal.timer, 'END_CUTOFF');
  assert.equal(dFinal.delayMs, 15_000);
});

test('END_CUTOFF_DUE stops even while a loop is playing', () => {
  const settings = { ...S(), endScope: 'ONE_ONLY' };
  const st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
  assert.equal(decide(st, { kind: 'END_CUTOFF_DUE' }, settings, 0).action, 'STOP');
  const idle = { ...initialState(), playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
  assert.equal(decide(idle, { kind: 'END_CUTOFF_DUE' }, settings, 0).action, 'NONE');
});

test('SPLIT_EACH stops at end and next PLAY restarts a new file', () => {
  const settings = { ...S(), endScope: 'SPLIT_EACH' };
  const armed = { ...initialState(), sessionArmed: true };
  let st = reduce(armed, decide(armed, PLAY('a'), settings, 0), PLAY('a'), 0, settings);
  st = { ...st, owned: true };
  const dEnd = decide(st, ENDED('a'), settings, 10_000);
  assert.equal(dEnd.action, 'STOP');
  st = reduce(st, dEnd, ENDED('a'), 10_000, settings);
  assert.equal(st.phase, 'IDLE');
  assert.equal(st.sessionArmed, true); // our own stop does not disarm the session
  assert.equal(st.endLoops, 0); // ENDED only counts loops in ONE_ONLY
  assert.equal(decide(st, PLAY('b'), settings, 11_000).action, 'START');
});

test('START and REARM reset endLoops', () => {
  const settings = { ...S(), endScope: 'ONE_ONLY', oneOnlyLoops: 5 };
  let st = { ...initialState(), phase: 'RECORDING', owned: true, endLoops: 3, oneOnlyFired: true, oneOnlyVideoKey: 'a|v1' };
  st = reduce(st, { action: 'NONE' }, { kind: 'REARM' }, 0, settings);
  assert.equal(st.endLoops, 0);
  assert.equal(st.oneOnlyFired, false);
  assert.equal(st.oneOnlyVideoKey, null);
  st = { ...st, endLoops: 2 };
  st = reduce(st, { action: 'START' }, PLAY('a'), 0, settings);
  assert.equal(st.endLoops, 0);
  assert.equal(st.sessionArmed, true);
  assert.equal(st.adopted, false);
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

test('rules-level: PLAY against a recording we neither own nor adopted is foreign, never stopped', () => {
  // Background adoption (adopted=true) is what hooks a manual recording;
  // without it the pure rules engine still refuses to touch it.
  const armed = { ...initialState(), sessionArmed: true };
  let st = reduce(armed, decide(armed, PLAY('a', true), S(), 0), PLAY('a', true), 0);
  assert.equal(st.foreign, true);
  assert.equal(decide(st, ENDED('a'), S(), 50_000).action, 'NONE');
  assert.equal(decide(st, PAUSE('a'), S(), 50_000).action, 'NONE');
});

test('adopted recording obeys pause/end rules like an owned one', () => {
  const st = { ...initialState(), phase: 'RECORDING', adopted: true, sessionArmed: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
  assert.equal(decide(st, PAUSE('a'), { ...S(), pauseMode: 'STOP_NOW' }, 0).action, 'STOP');
  assert.equal(decide(st, ENDED('a'), { ...S(), endScope: 'SPLIT_EACH' }, 0).action, 'STOP');
  assert.equal(decide(st, ENDED('a'), S(), 0).action, 'NONE'); // TIMER ignores ends
  assert.equal(decide({ ...st, playingTabs: {} }, { kind: 'PAUSE_TIMEOUT' }, S(), 0).action, 'STOP');
  assert.equal(decide(st, { kind: 'MAXFILE_DUE' }, S(), 0).action, 'RESTART');
  const stopped = reduce(st, { action: 'STOP' }, PAUSE('a'), 0, S());
  assert.equal(stopped.adopted, false);
  assert.equal(stopped.sessionArmed, true);
});

test('PROMPT asks, timeout auto-keeps', () => {
  const settings = { ...S(), pauseMode: 'PROMPT' };
  const st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: {} };
  const d = decide(st, PAUSE('a'), settings, 0);
  assert.equal(d.action, 'PROMPT');
  assert.equal(decide(st, { kind: 'PROMPT_TIMEOUT' }, settings, 60_000).action, 'NONE');
});

test('ENDED in one tab never stops while another tab plays', () => {
  const settings = { ...S(), endScope: 'SPLIT_EACH' };
  const st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1, [tabVideoKey('b', 'v1')]: 1 } };
  assert.equal(decide(st, ENDED('a'), settings, 0).action, 'NONE');
  assert.equal(decide(st, PAUSE('a'), S(), 0).action, 'NONE');
});

test('MAXFILE_DUE restarts an owned recording', () => {
  const st = { ...initialState(), phase: 'RECORDING', owned: true, playingTabs: { [tabVideoKey('a', 'v1')]: 1 } };
  assert.equal(decide(st, { kind: 'MAXFILE_DUE' }, S(), 0).action, 'RESTART');
});
