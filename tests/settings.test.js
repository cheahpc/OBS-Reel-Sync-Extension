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
  assert.equal(s.masterMode, 'AUTO');
  assert.equal(s.pauseMode, 'WAIT_X');
  assert.equal(s.pauseGraceSec, 30);
  assert.equal(s.endScope, 'CONTINUOUS');
  assert.equal(s.gapWindowSec, 60);
  assert.equal(s.maxFileMinutes, 0);
  assert.equal(s.adsMode, 'PAUSE_WITH_BUFFER');
  assert.equal(s.adPauseDelaySec, 2);
  assert.equal(s.resumeEarlySec, 2);
  assert.equal(s.promptTimeoutSec, 60);
  assert.equal(s.triggerStrictness, 'STRICT');
  assert.equal(s.obsUrl, 'ws://localhost:4455');
});

test('round trip persists a change and keeps other defaults', async () => {
  const store = memStore();
  await setSettings({ pauseGraceSec: 45 }, store);
  const s = await getSettings(store);
  assert.equal(s.pauseGraceSec, 45);
  assert.equal(s.gapWindowSec, DEFAULTS.gapWindowSec);
});
