import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../background.js';

const DEFAULTS = {
  masterMode: 'AUTO', pauseMode: 'WAIT_X', pauseGraceSec: 30,
  endScope: 'CONTINUOUS', gapWindowSec: 60, maxFileMinutes: 0,
  adsMode: 'PAUSE_WITH_BUFFER', adPauseDelaySec: 2, resumeEarlySec: 2,
  promptTimeoutSec: 60, triggerStrictness: 'STRICT', obsUrl: 'ws://localhost:4455',
};

function fakes(settingsOverrides = {}, statusSeed = { connected: true, recording: false, paused: false }) {
  const settings = { ...DEFAULTS, ...settingsOverrides };
  const client = {
    calls: [],
    status: { ...statusSeed },
    connected: true,
    async connect() { this.connected = true; },
    disconnect() { this.connected = false; },
    async getStatus() { return { ...this.status }; },
    async startRecord() { this.calls.push('StartRecord'); this.status.recording = true; return { ok: true, queued: false }; },
    async stopRecord() { this.calls.push('StopRecord'); this.status.recording = false; return { ok: true, queued: false }; },
    async pauseRecord() { this.calls.push('PauseRecord'); this.status.paused = true; return { ok: true, queued: false }; },
    async resumeRecord() { this.calls.push('ResumeRecord'); this.status.paused = false; return { ok: true, queued: false }; },
  };
  let created = 0;
  const alarms = {
    setCalls: [],
    set(name, delayMs) { this.setCalls.push([name, delayMs]); },
    clear() {},
  };
  const notify = { shown: [], closed: [], show(opts) { this.shown.push(opts); return `n${this.shown.length}`; }, close(id) { this.closed.push(id); } };
  const log = [];
  const ctl = createController({
    loadSettings: async () => ({ ...settings }),
    createClient: () => { created += 1; return client; },
    alarms, notify,
    log: (e) => log.push(e),
    badge: () => {},
    now: () => 1_000_000,
  });
  return { ctl, client, alarms, notify, log, created: () => created };
}

test('pre-existing recording is foreign and never stopped', async () => {
  const { ctl, client } = fakes({}, { connected: true, recording: true, paused: false });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(!client.calls.includes('StartRecord'));
  assert.equal(ctl.state.foreign, true);
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'ENDED', videoId: 'v1' }, { tabId: 7 });
  assert.ok(!client.calls.includes('StopRecord'));
});

test('dry-run opens zero sockets and logs decisions', async () => {
  const fx = fakes({ masterMode: 'DRY_RUN' });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.equal(fx.created(), 0);
  assert.equal(fx.log.length, 1);
  assert.match(fx.log[0].decision, /WOULD-START/);
  assert.equal(fx.ctl.state.phase, 'RECORDING');
});

test('owned recording stops after true end and gap expiry', async () => {
  const { ctl, client, alarms } = fakes();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(client.calls.includes('StartRecord'));
  assert.equal(ctl.state.owned, true);

  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'ENDED', videoId: 'v1' }, { tabId: 7 });
  assert.ok(!client.calls.includes('StopRecord'));
  assert.deepEqual(alarms.setCalls, [['GAP', 60_000]]);

  await ctl.handleAlarm('GAP');
  assert.ok(client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'IDLE');
});

test('PROMPT notifies, Keep keeps, Stop stops', async () => {
  const { ctl, client, notify } = fakes({ pauseMode: 'PROMPT' });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  assert.equal(notify.shown.length, 1);
  assert.ok(!client.calls.includes('StopRecord'));

  await ctl.handleNotificationButton(notify.shown[0].id ?? 'n1', 0); // Keep
  assert.ok(!client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'RECORDING');

  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  const id = `n${notify.shown.length}`;
  await ctl.handleNotificationButton(id, 1); // Stop
  assert.ok(client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'IDLE');
});
