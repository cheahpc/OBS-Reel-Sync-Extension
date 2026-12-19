import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSettings, setSettings, DEFAULTS } from '../settings.js';

function memStore(seed = {}) {
  const data = { ...seed };
  return {
    get: async () => ({ ...data }),
    set: async (patch) => Object.assign(data, patch),
  };
}

test('defaults match spec', async () => {
  const s = await getSettings(memStore());
  assert.equal('masterMode' in s, false);
  assert.equal('masterMode' in DEFAULTS, false);
  assert.equal(s.pauseMode, 'WAIT_X');
  assert.equal(s.pauseGraceSec, 30);
  assert.equal(s.endScope, 'TIMER');
  assert.equal(s.gapWindowSec, 60);
  assert.equal(s.segmentMinutes, 0);
  assert.equal(s.timedTotalMinutes, 0);
  assert.equal(s.startDelaySec, 0);
  assert.equal(s.playbackHoldSec, 0);
  assert.equal(s.startScope, 'ANY');
  assert.equal(s.recordingArmed, true);
  assert.equal(s.minDurationSec, 30);
  assert.equal(s.oneOnlyLoops, 0);
  assert.equal(s.oneOnlyBufferSec, 0);
  assert.equal(s.adsMode, 'PAUSE_WITH_BUFFER');
  assert.equal(s.adPauseDelaySec, 2);
  assert.equal(s.resumeEarlySec, 2);
  assert.equal(s.promptTimeoutSec, 60);
  assert.equal('triggerStrictness' in s, false);
  assert.equal(s.obsUrl, 'ws://127.0.0.1:4455');
});

test('legacy DRY_RUN mode migrates to dryRun toggle; masterMode stripped', async () => {
  const s = await getSettings(memStore({ masterMode: 'DRY_RUN' }));
  assert.equal('masterMode' in s, false);
  assert.equal(s.dryRun, true);
});

test('saved RECORD_FIRST/AUTO/OFF masterMode is stripped, dryRun untouched', async () => {
  for (const mm of ['RECORD_FIRST', 'AUTO', 'OFF']) {
    const s = await getSettings(memStore({ masterMode: mm }));
    assert.equal('masterMode' in s, false, mm);
    assert.equal(s.dryRun, false, mm);
  }
  const kept = await getSettings(memStore({ masterMode: 'DRY_RUN', dryRun: false }));
  assert.equal(kept.dryRun, false); // explicit saved dryRun wins over migration
});

test('legacy CONTINUOUS scope migrates to TIMER; ONE_ONLY stays', async () => {
  assert.equal((await getSettings(memStore({ endScope: 'CONTINUOUS' }))).endScope, 'TIMER');
  assert.equal((await getSettings(memStore({ endScope: 'ONE_ONLY' }))).endScope, 'ONE_ONLY');
  assert.equal((await getSettings(memStore({ endScope: 'SPLIT_EACH' }))).endScope, 'SPLIT_EACH');
});

test('legacy maxFileMinutes/minClipSec migrate to segmentMinutes/minDurationSec; old keys stripped', async () => {
  const s = await getSettings(memStore({ maxFileMinutes: 15, minClipSec: 90, triggerStrictness: 'LOOSE' }));
  assert.equal(s.segmentMinutes, 15);
  assert.equal(s.minDurationSec, 90);
  assert.equal('maxFileMinutes' in s, false);
  assert.equal('minClipSec' in s, false);
  assert.equal('triggerStrictness' in s, false);
  // Explicit new keys win over legacy ones.
  const s2 = await getSettings(memStore({ segmentMinutes: 3, maxFileMinutes: 15, minDurationSec: 5, minClipSec: 90 }));
  assert.equal(s2.segmentMinutes, 3);
  assert.equal(s2.minDurationSec, 5);
});

test('round trip persists a change and keeps other defaults', async () => {
  const store = memStore();
  await setSettings({ pauseGraceSec: 45 }, store);
  const s = await getSettings(store);
  assert.equal(s.pauseGraceSec, 45);
  assert.equal(s.gapWindowSec, DEFAULTS.gapWindowSec);
});
