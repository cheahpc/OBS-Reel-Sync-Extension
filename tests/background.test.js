import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../background.js';

const DEFAULTS = {
  enabled: true,
  pauseMode: 'WAIT_X', pauseGraceSec: 30,
  endScope: 'TIMER', gapWindowSec: 60, segmentMinutes: 0,
  oneOnlyLoops: 0, oneOnlyBufferSec: 0, oneOnlyRearmMin: 5,
  adsMode: 'PAUSE_WITH_BUFFER', adPauseDelaySec: 2, resumeEarlySec: 2,
  promptTimeoutSec: 60, timedTotalMinutes: 0,
  startDelaySec: 0, playbackHoldSec: 0, startScope: 'ANY', minDurationSec: 30, recordingArmed: true,
  obsUrl: 'ws://localhost:4455',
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
  let rescans = 0;
  const alarms = {
    setCalls: [],
    cleared: [],
    set(name, delayMs) { this.setCalls.push([name, delayMs]); },
    clear(name) { this.cleared.push(name); },
  };
  const notify = { shown: [], closed: [], show(opts) { this.shown.push(opts); return `n${this.shown.length}`; }, close(id) { this.closed.push(id); } };
  const tabMsgs = [];
  const log = [];
  const badgeCalls = [];
  const ctl = createController({
    loadSettings: async () => ({ ...settings }),
    createClient: () => { created += 1; return client; },
    alarms, notify,
    sendTab: (tabId, frameId, msg) => tabMsgs.push({ tabId, frameId, msg }),
    broadcastRescan: () => { rescans += 1; },
    log: (e) => log.push(e),
    badge: (text, state) => badgeCalls.push([text, state]),
    now: () => 1_000_000,
  });
  // Simulate the user hitting Record in OBS: status flips, poll adopts it.
  const arm = async () => { client.status.recording = true; await ctl.handleAlarm('POLL'); };
  return { ctl, client, alarms, notify, log, tabMsgs, badgeCalls, arm, created: () => created, rescans: () => rescans };
}

test('poll adopts a manually-started OBS recording (armed, RECORDING, not foreign)', async () => {
  const { ctl, client } = fakes({}, { connected: true, recording: true, paused: false });
  await ctl.handleAlarm('POLL');
  assert.equal(ctl.state.adopted, true);
  assert.equal(ctl.state.sessionArmed, true);
  assert.equal(ctl.state.phase, 'RECORDING');
  assert.equal(ctl.state.foreign, false);
  assert.ok(!client.calls.includes('StartRecord'));
});

test('cold PLAY (OBS not recording) autostarts recording by default', async () => {
  const { ctl, client } = fakes();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(client.calls.includes('StartRecord'));
  assert.equal(ctl.state.phase, 'RECORDING');
  assert.equal(ctl.state.owned, true);
  assert.equal(ctl.state.adopted, false);
  assert.equal(ctl.state.sessionArmed, true);
  assert.ok(Object.keys(ctl.state.playingTabs).length > 0);
});

test('BUG: manually-started OBS recording is adopted; STOP_NOW pause stops it', async () => {
  const { ctl, client } = fakes({ pauseMode: 'STOP_NOW' }, { connected: true, recording: true, paused: false });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(!client.calls.includes('StartRecord'));
  assert.equal(ctl.state.adopted, true);
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  assert.ok(client.calls.includes('StopRecord'), 'STOP_NOW must stop the adopted recording');
  assert.equal(ctl.state.phase, 'IDLE');
  assert.equal(ctl.state.adopted, false);
  assert.equal(ctl.state.sessionArmed, true); // our stop keeps the session armed
});

test('cold client: PLAY waits for handshake, adopts manual recording, STOP_NOW pause stops it', async () => {
  const settings = { ...DEFAULTS, pauseMode: 'STOP_NOW' };
  const client = {
    connected: false,
    calls: [],
    status: { connected: true, recording: true, paused: false },
    async connect() { await new Promise((r) => setImmediate(r)); this.connected = true; },
    disconnect() { this.connected = false; },
    async getStatus() { if (!this.connected) throw new Error('OBS not connected'); return { ...this.status }; },
    async startRecord() {
      this.calls.push('StartRecord');
      if (!this.connected) return { ok: true, queued: true };
      if (this.status.recording) throw new Error('already recording');
      this.status.recording = true;
      return { ok: true, queued: false };
    },
    async stopRecord() { this.calls.push('StopRecord'); this.status.recording = false; return { ok: true, queued: false }; },
    async pauseRecord() { return { ok: true, queued: false }; },
    async resumeRecord() { return { ok: true, queued: false }; },
  };
  const ctl = createController({
    loadSettings: async () => ({ ...settings }),
    createClient: () => client,
    alarms: { set() {}, clear() {} },
    notify: { show: () => 'n1', close() {} },
    log: () => {},
    badge: () => {},
    now: () => 1_000_000,
  });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.equal(ctl.state.adopted, true);
  assert.ok(!client.calls.includes('StartRecord'));
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  assert.ok(client.calls.includes('StopRecord'), 'STOP_NOW must stop the adopted recording');
});

test('StartRecord already-recording error adopts instead of wiping state', async () => {
  let statusCalls = 0;
  const settings = { ...DEFAULTS, pauseMode: 'STOP_NOW' };
  const client = {
    connected: true,
    calls: [],
    async connect() {},
    disconnect() {},
    async getStatus() {
      statusCalls += 1;
      return { connected: true, recording: statusCalls > 1, paused: false };
    },
    async startRecord() { this.calls.push('StartRecord'); throw new Error('already recording'); },
    async stopRecord() { this.calls.push('StopRecord'); return { ok: true, queued: false }; },
    async pauseRecord() { return { ok: true, queued: false }; },
    async resumeRecord() { return { ok: true, queued: false }; },
  };
  const ctl = createController({
    loadSettings: async () => ({ ...settings }),
    createClient: () => client,
    alarms: { set() {}, clear() {} },
    notify: { show: () => 'n1', close() {} },
    log: () => {},
    badge: () => {},
    now: () => 1_000_000,
  });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.equal(ctl.state.adopted, true);
  assert.equal(ctl.state.phase, 'RECORDING');
  assert.ok(Object.keys(ctl.state.playingTabs).length > 0, 'playingTabs preserved (no freshState wipe)');
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  assert.ok(client.calls.includes('StopRecord'));
});

test('dry-run opens zero sockets; cold PLAY logs WOULD-START, no fake recording', async () => {
  const fx = fakes({ dryRun: true });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.equal(fx.created(), 0);
  assert.equal(fx.log.length, 1);
  assert.match(fx.log[0].decision, /WOULD-START/);
  assert.equal(fx.ctl.state.phase, 'RECORDING');
  assert.equal(fx.ctl.state.sessionArmed, true);
});

test('TIMER ignores ENDED: no stop, no gap/cutoff alarm', async () => {
  const { ctl, client, alarms, arm } = fakes();
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(!client.calls.includes('StartRecord')); // adopted, not started by us

  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'ENDED', videoId: 'v1' }, { tabId: 7 });
  assert.ok(!client.calls.includes('StopRecord'));
  assert.deepEqual(alarms.setCalls, []);
  assert.equal(ctl.state.phase, 'RECORDING');
});

test('SPLIT_EACH armed: ENDED stops adopted file, next PLAY starts a new owned file', async () => {
  const { ctl, client, arm } = fakes({ endScope: 'SPLIT_EACH' });
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'ENDED', videoId: 'v1' }, { tabId: 7 });
  assert.ok(client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'IDLE');
  assert.equal(ctl.state.sessionArmed, true);

  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v2' }, { tabId: 7 });
  assert.equal(client.calls.filter((c) => c === 'StartRecord').length, 1);
  assert.equal(ctl.state.phase, 'RECORDING');
  assert.equal(ctl.state.owned, true);
  assert.equal(ctl.state.adopted, false);
});

test('ONE_ONLY loops allowed, final end schedules END_CUTOFF which stops while playing', async () => {
  const { ctl, client, alarms, arm } = fakes({ endScope: 'ONE_ONLY', oneOnlyLoops: 1, oneOnlyBufferSec: 30 });
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.equal(ctl.state.adopted, true);

  // First end: repeat allowed, recording continues.
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'ENDED', videoId: 'v1' }, { tabId: 7 });
  assert.ok(!client.calls.includes('StopRecord'));
  assert.equal(ctl.state.endLoops, 1);
  assert.ok(!alarms.setCalls.some(([n]) => n === 'END_CUTOFF'));

  // Loop replay; final end schedules the imminent cutoff.
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'ENDED', videoId: 'v1' }, { tabId: 7 });
  assert.ok(alarms.setCalls.some(([n, d]) => n === 'END_CUTOFF' && d === 30_000));
  assert.ok(!client.calls.includes('StopRecord'));

  // Replay before cutoff fires: PLAY must NOT clear the imminent END_CUTOFF.
  alarms.cleared.length = 0;
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(!alarms.cleared.includes('END_CUTOFF'));
  assert.ok(Object.keys(ctl.state.playingTabs).length > 0);

  // Cutoff fires and stops even though the loop is playing.
  await ctl.handleAlarm('END_CUTOFF');
  assert.ok(client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'IDLE');
  assert.equal(ctl.state.oneOnlyFired, true);
  assert.ok(alarms.cleared.includes('END_CUTOFF'));
});

test('MAXFILE split timer only scheduled in TIMER scope, on a within-session START', async () => {
  const split = fakes({ endScope: 'SPLIT_EACH', segmentMinutes: 10, pauseMode: 'STOP_NOW' });
  await split.arm();
  await split.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await split.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  await split.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(split.client.calls.includes('StartRecord')); // within-session restart happened
  assert.ok(!split.alarms.setCalls.some(([n]) => n === 'MAXFILE'));

  const timer = fakes({ endScope: 'TIMER', segmentMinutes: 10, pauseMode: 'STOP_NOW' });
  await timer.arm();
  await timer.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await timer.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  await timer.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(timer.alarms.setCalls.some(([n, d]) => n === 'MAXFILE' && d === 600_000));
});

test('closed tab follows abandoned pause rule then stops', async () => {
  const { ctl, client, alarms, arm } = fakes();
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.equal(ctl.state.adopted, true);

  await ctl.handleTabRemoved(7); // no pagehide received
  assert.ok(alarms.setCalls.some(([n]) => n === 'PAUSE'));
  assert.equal(ctl.state.phase, 'RECORDING');

  await ctl.handleAlarm('PAUSE');
  assert.ok(client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'IDLE');
});

test('manual pause in OBS disarms, own ad-pause does not', async () => {
  const { ctl, notify, client, arm } = fakes();
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  client.status.paused = true; // human pressed pause in OBS
  await ctl.handleAlarm('POLL');
  assert.equal(ctl.state.phase, 'IDLE');
  assert.equal(notify.shown.length, 1);

  const fx2 = fakes();
  await fx2.arm();
  await fx2.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await fx2.ctl.handleMessage({ type: 'OBS-AUTO', event: 'AD_START' }, { tabId: 7 });
  await fx2.ctl.handleAlarm('AD_PAUSE'); // own pause
  fx2.client.status.paused = true;
  await fx2.ctl.handleAlarm('POLL');
  assert.equal(fx2.ctl.state.phase, 'RECORD_PAUSED');
  assert.equal(fx2.notify.shown.length, 0);
});

test('resume PLAY clears pending pause alarm; ENDED (TIMER) clears pause, schedules nothing', async () => {
  const { ctl, alarms, arm } = fakes();
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  alarms.cleared.length = 0; // ignore START-time clears; resume PLAY must clear again
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  assert.ok(alarms.setCalls.some(([n]) => n === 'PAUSE'));

  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(alarms.cleared.includes('PAUSE'));

  alarms.cleared.length = 0;
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'ENDED', videoId: 'v1' }, { tabId: 7 });
  assert.ok(alarms.cleared.includes('PAUSE'));
  assert.ok(!alarms.setCalls.some(([n]) => n === 'GAP' || n === 'END_CUTOFF'));
});

test('changed OBS credentials retire the cached client', async () => {
  const settings = { ...DEFAULTS, obsPassword: 'old-pw' };
  const createdWith = [];
  const clients = [];
  const ctl = createController({
    loadSettings: async () => ({ ...settings }),
    createClient: (creds) => {
      createdWith.push({ ...creds });
      const client = {
        disconnected: false,
        async connect() {},
        disconnect() { this.disconnected = true; },
        async getStatus() { return { connected: true, recording: false, paused: false }; },
        async startRecord() { return { ok: true, queued: false }; },
        async stopRecord() { return { ok: true, queued: false }; },
        async pauseRecord() { return { ok: true, queued: false }; },
        async resumeRecord() { return { ok: true, queued: false }; },
      };
      clients.push(client);
      return client;
    },
    alarms: { set() {}, clear() {} },
    notify: { show: () => 'n1', close() {} },
    log: () => {},
    badge: () => {},
    now: () => 1_000_000,
  });

  assert.equal((await ctl.testConnection()).ok, true);
  assert.equal((await ctl.testConnection()).ok, true); // same creds: reuse
  assert.equal(createdWith.length, 1);

  settings.obsPassword = 'new-pw'; // user re-enters password in settings
  assert.equal((await ctl.testConnection()).ok, true);
  assert.equal(createdWith.length, 2);
  assert.equal(createdWith[1].password, 'new-pw');
  assert.equal(clients[0].disconnected, true);
  assert.equal(clients[1].disconnected, false);
});

test('manual OBS stop mid-recording disarms the session via poll', async () => {
  const { ctl, client, notify, arm } = fakes();
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  client.status.recording = false; // user stopped OBS by hand
  await ctl.handleAlarm('POLL');
  assert.equal(ctl.state.phase, 'IDLE');
  assert.equal(ctl.state.adopted, false);
  assert.equal(ctl.state.sessionArmed, false);
  assert.equal(notify.shown.length, 1);

  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(client.calls.includes('StartRecord')); // disarmed, but play autostarts again by default
  assert.equal(ctl.state.sessionArmed, true);
});

test('popup manual Stop ends the session (next play autostarts again)', async () => {
  const { ctl, client, arm } = fakes();
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO-STOP' });
  assert.ok(client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'IDLE');
  assert.equal(ctl.state.sessionArmed, false);

  client.calls.length = 0;
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.ok(client.calls.includes('StartRecord')); // play autostarts a fresh session by default
});

test('PROMPT notifies, Keep keeps, Stop stops', async () => {
  const { ctl, client, notify, tabMsgs, arm } = fakes({ pauseMode: 'PROMPT' });
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  assert.equal(notify.shown.length, 1);
  assert.ok(!client.calls.includes('StopRecord'));
  // In-page prompt is primary surface; OS notification secondary.
  assert.ok(tabMsgs.some(({ tabId, msg }) => tabId === 7 && msg.type === 'OBS-AUTO-OVERLAY'
    && msg.action === 'show' && msg.kind === 'prompt' && msg.totalSec === 60));

  await ctl.handleNotificationButton(notify.shown[0].id ?? 'n1', 0); // Keep
  assert.ok(!client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'RECORDING');
  // Notification answer dismisses in-page dialog too.
  assert.ok(tabMsgs.some(({ msg }) => msg.type === 'OBS-AUTO-OVERLAY' && msg.action === 'hide'));

  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  const id = `n${notify.shown.length}`;
  await ctl.handleNotificationButton(id, 1); // Stop
  assert.ok(client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'IDLE');
});

test('PROMPT in-page answer: Keep dismisses notification+timers, Stop stops', async () => {
  const { ctl, client, notify, alarms, tabMsgs, arm } = fakes({ pauseMode: 'PROMPT', promptTimeoutSec: 45 });
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  assert.ok(tabMsgs.some(({ msg }) => msg.action === 'show' && msg.kind === 'prompt' && msg.totalSec === 45));

  await ctl.handleMessage({ type: 'OBS-AUTO-PROMPT-ANSWER', answer: 'keep' }, { tabId: 7 });
  assert.ok(!client.calls.includes('StopRecord'));
  assert.ok(notify.closed.includes('n1'));
  assert.ok(alarms.cleared.includes('PROMPT_TIMEOUT'));
  assert.equal(ctl.state.promptOpen, false);

  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO-PROMPT-ANSWER', answer: 'stop' }, { tabId: 7 });
  assert.ok(client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'IDLE');
});

test('PROMPT_TIMEOUT auto-keeps: closes notification and hides in-page dialog', async () => {
  const { ctl, client, notify, tabMsgs, arm } = fakes({ pauseMode: 'PROMPT' });
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  tabMsgs.length = 0;
  await ctl.handleAlarm('PROMPT_TIMEOUT');
  assert.ok(!client.calls.includes('StopRecord'));
  assert.equal(ctl.state.phase, 'RECORDING');
  assert.equal(ctl.state.promptOpen, false);
  assert.ok(notify.closed.includes('n1'));
  assert.ok(tabMsgs.some(({ tabId, msg }) => tabId === 7 && msg.type === 'OBS-AUTO-OVERLAY' && msg.action === 'hide'));
});

test('poll with OBS unreachable (getStatus throws) flips no state', async () => {
  const { ctl, client, notify, arm } = fakes();
  await arm();
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.equal(ctl.state.adopted, true);

  client.getStatus = async () => { throw new Error('OBS not connected'); };
  await ctl.handleAlarm('POLL');
  assert.equal(ctl.state.phase, 'RECORDING'); // no reset / foreign flip on failure
  assert.equal(ctl.state.adopted, true);
  assert.equal(ctl.state.foreign, false);
  assert.equal(notify.shown.length, 0);
});

test('expired queued start: poll resets startExpect only after intent window', async () => {
  let t = 1_000_000;
  const settings = { ...DEFAULTS, pauseMode: 'STOP_NOW' };
  const client = {
    calls: [],
    status: { connected: true, recording: true, paused: false },
    async connect() {},
    disconnect() {},
    async getStatus() { return { ...this.status }; },
    async startRecord() { this.calls.push('StartRecord'); return { ok: true, queued: true }; },
    async stopRecord() { this.calls.push('StopRecord'); this.status.recording = false; return { ok: true, queued: false }; },
    async pauseRecord() { return { ok: true, queued: false }; },
    async resumeRecord() { return { ok: true, queued: false }; },
  };
  const ctl = createController({
    loadSettings: async () => ({ ...settings }),
    createClient: () => client,
    alarms: { set() {}, clear() {} },
    notify: { show: () => 'n1', close() {} },
    log: () => {},
    badge: () => {},
    now: () => t,
  });

  await ctl.handleAlarm('POLL'); // adopt the manual recording
  assert.equal(ctl.state.adopted, true);
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 }); // STOP_NOW
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 }); // within-session START, queued
  assert.equal(ctl.state.phase, 'RECORDING');
  assert.equal(ctl.state.startExpect, true); // queued while offline

  t += 10000; // within intent window: a just-reconnecting replay may still land
  await ctl.handleAlarm('POLL');
  assert.equal(ctl.state.startExpect, true);
  assert.equal(ctl.state.phase, 'RECORDING');

  t += 21000; // >30s after queue time, status still not recording: intent expired
  await ctl.handleAlarm('POLL');
  assert.equal(ctl.state.startExpect, false);
  assert.equal(ctl.state.phase, 'IDLE');
});

test('PROMPT answers survive service-worker restart (fresh controller)', async () => {
  // Fresh controller = SW restarted: _promptId/state lost. In-page Stop must still stop.
  const fx = fakes({ pauseMode: 'PROMPT' });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO-PROMPT-ANSWER', answer: 'stop' }, { tabId: 7 });
  assert.ok(fx.client.calls.includes('StopRecord'));
  assert.ok(fx.alarms.cleared.includes('PROMPT_TIMEOUT'));

  const fxKeep = fakes({ pauseMode: 'PROMPT' });
  await fxKeep.ctl.handleMessage({ type: 'OBS-AUTO-PROMPT-ANSWER', answer: 'keep' }, { tabId: 7 });
  assert.ok(!fxKeep.client.calls.includes('StopRecord'));

  // Notification click after restart: stored _promptId is null, still resolves.
  const fxBtn = fakes({ pauseMode: 'PROMPT' });
  await fxBtn.ctl.handleNotificationButton('n1', 1);
  assert.ok(fxBtn.client.calls.includes('StopRecord'));
});

test('POLL after SW restart creates client, refreshes lastStatus, adopts recording', async () => {
  const fx = fakes({}, { connected: true, recording: true, paused: false });
  assert.equal(fx.created(), 0);
  assert.equal(fx.ctl.lastStatus.connected, false); // stale initial snapshot
  await fx.ctl.handleAlarm('POLL');
  assert.equal(fx.created(), 1);
  assert.deepEqual(fx.ctl.lastStatus, { connected: true, recording: true, paused: false });
  assert.equal(fx.ctl.state.adopted, true);
  await fx.ctl.handleAlarm('POLL');
  assert.equal(fx.created(), 1); // reused, not recreated
});

test('STATUS after SW restart kicks client creation but returns snapshot; exposes adopted/sessionArmed', async () => {
  const fx = fakes();
  const res = await fx.ctl.handleMessage({ type: 'OBS-AUTO-STATUS' });
  assert.equal(fx.created(), 1);
  assert.equal(res.status.connected, false); // snapshot; next POLL refreshes
  assert.equal(res.adopted, false);
  assert.equal(res.sessionArmed, false);

  await fx.arm();
  const res2 = await fx.ctl.handleMessage({ type: 'OBS-AUTO-STATUS' });
  assert.equal(res2.adopted, true);
  assert.equal(res2.sessionArmed, true);

  const dry = fakes({ dryRun: true });
  await dry.ctl.handleMessage({ type: 'OBS-AUTO-STATUS' });
  assert.equal(dry.created(), 0);
});

test('RESCAN broadcasts to tabs, kicks client, returns ok; dry no-op', async () => {
  const fx = fakes();
  assert.deepEqual(await fx.ctl.handleMessage({ type: 'OBS-AUTO-RESCAN' }), { ok: true });
  assert.equal(fx.rescans(), 1);
  assert.equal(fx.created(), 1);

  const dry = fakes({ dryRun: true });
  assert.deepEqual(await dry.ctl.handleMessage({ type: 'OBS-AUTO-RESCAN' }), { ok: true });
  assert.equal(dry.rescans(), 0);
  assert.equal(dry.created(), 0);
});

test('duplicate alarm delivery: second fire is a no-op (END_CUTOFF, PAUSE, AD_PAUSE, MAXFILE)', async () => {
  // Timers are dual-scheduled (setTimeout + chrome.alarms backstop) in real
  // wiring; whichever path loses the race may still deliver. Second no-ops.
  const eco = fakes({ endScope: 'ONE_ONLY', oneOnlyLoops: 0, oneOnlyBufferSec: 0 });
  await eco.arm();
  await eco.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await eco.ctl.handleMessage({ type: 'OBS-AUTO', event: 'ENDED', videoId: 'v1' }, { tabId: 7 });
  await eco.ctl.handleAlarm('END_CUTOFF');
  await eco.ctl.handleAlarm('END_CUTOFF');
  assert.equal(eco.client.calls.filter((c) => c === 'StopRecord').length, 1);
  assert.equal(eco.ctl.state.phase, 'IDLE');

  const pz = fakes();
  await pz.arm();
  await pz.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await pz.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  await pz.ctl.handleAlarm('PAUSE');
  await pz.ctl.handleAlarm('PAUSE');
  assert.equal(pz.client.calls.filter((c) => c === 'StopRecord').length, 1);

  const ad = fakes();
  await ad.arm();
  await ad.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await ad.ctl.handleMessage({ type: 'OBS-AUTO', event: 'AD_START' }, { tabId: 7 });
  await ad.ctl.handleAlarm('AD_PAUSE');
  await ad.ctl.handleAlarm('AD_PAUSE');
  assert.equal(ad.client.calls.filter((c) => c === 'PauseRecord').length, 1);
  assert.equal(ad.ctl.state.phase, 'RECORD_PAUSED');

  // MAXFILE: RESTART restores RECORDING+owned, so decide() alone would
  // restart twice; the age guard in handleAlarm must block the duplicate.
  let t = 1_000_000;
  const settings = { ...DEFAULTS, endScope: 'TIMER', segmentMinutes: 10, pauseMode: 'STOP_NOW' };
  const client = {
    calls: [],
    status: { connected: true, recording: true, paused: false },
    async connect() {},
    disconnect() {},
    async getStatus() { return { ...this.status }; },
    async startRecord() { this.calls.push('StartRecord'); this.status.recording = true; return { ok: true, queued: false }; },
    async stopRecord() { this.calls.push('StopRecord'); this.status.recording = false; return { ok: true, queued: false }; },
    async pauseRecord() { return { ok: true, queued: false }; },
    async resumeRecord() { return { ok: true, queued: false }; },
  };
  const ctl = createController({
    loadSettings: async () => ({ ...settings }),
    createClient: () => client,
    alarms: { set() {}, clear() {} },
    notify: { show: () => 'n1', close() {} },
    log: () => {},
    badge: () => {},
    now: () => t,
  });
  await ctl.handleAlarm('POLL'); // adopt manual recording
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 }); // STOP_NOW
  await ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 }); // within-session START
  const stops0 = client.calls.filter((c) => c === 'StopRecord').length;
  const starts0 = client.calls.filter((c) => c === 'StartRecord').length;
  t += 600_000; // file split actually due
  await ctl.handleAlarm('MAXFILE'); // RESTART: stop + start, fresh recordStartMs
  await ctl.handleAlarm('MAXFILE'); // duplicate backstop delivery: not due yet
  assert.equal(client.calls.filter((c) => c === 'StopRecord').length, stops0 + 1);
  assert.equal(client.calls.filter((c) => c === 'StartRecord').length, starts0 + 1);
});

test('offline: badge never shows REC; failed poll/test/disconnect mark offline, state kept', async () => {
  const fx = fakes();
  await fx.arm();
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.deepEqual(fx.badgeCalls.at(-1), ['REC', 'ready']);

  const okStatus = fx.client.getStatus.bind(fx.client);
  fx.client.getStatus = async () => { throw new Error('OBS not connected'); };
  await fx.ctl.handleAlarm('POLL');
  assert.deepEqual(fx.badgeCalls.at(-1), ['', 'dull']); // greyed, REC gone
  assert.equal(fx.ctl.lastStatus.connected, false);
  assert.equal(fx.ctl.state.phase, 'RECORDING'); // state kept for reconnect
  assert.equal(fx.ctl.state.adopted, true);

  fx.client.getStatus = okStatus; // OBS back, still recording
  await fx.ctl.handleAlarm('POLL');
  assert.deepEqual(fx.badgeCalls.at(-1), ['REC', 'ready']);

  fx.client.getStatus = async () => { throw new Error('OBS not connected'); };
  assert.equal((await fx.ctl.testConnection()).ok, false);
  assert.deepEqual(fx.badgeCalls.at(-1), ['', 'dull']);

  await fx.ctl.handleObsDisconnected();
  assert.equal(fx.ctl.lastStatus.connected, false);
  assert.deepEqual(fx.badgeCalls.at(-1), ['', 'dull']);
});

test('offline cold PLAY: queued start sets phase but badge stays offline (no REC)', async () => {
  const fx = fakes();
  fx.client.connect = async () => { throw new Error('ECONNREFUSED'); };
  fx.client.getStatus = async () => { throw new Error('OBS not connected'); };
  fx.client.startRecord = async () => ({ ok: true, queued: true });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.equal(fx.ctl.state.phase, 'RECORDING');
  assert.equal(fx.ctl.lastStatus.connected, false);
  assert.deepEqual(fx.badgeCalls.at(-1), ['', 'dull']);
});

test('enabled:false drops PLAY (no StartRecord, no client), badge dull; TEST still works', async () => {
  const fx = fakes({ enabled: false });
  const res = await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  assert.equal(res, undefined);
  assert.ok(!fx.client.calls.includes('StartRecord'));
  assert.equal(fx.created(), 0); // dropped before _currentRecording creates a client
  assert.deepEqual(fx.badgeCalls.at(-1), ['', 'dull']);

  await fx.ctl.handleAlarm('POLL'); // disabled poll: dull badge, still no client
  assert.equal(fx.created(), 0);
  assert.deepEqual(fx.badgeCalls.at(-1), ['', 'dull']);

  assert.equal((await fx.ctl.testConnection()).ok, true); // diagnostic path unaffected
  assert.deepEqual(fx.badgeCalls.at(-1), ['', 'dull']); // connected but disabled stays dull
});

test('STATUS includes playingTabs', async () => {
  const fx = fakes();
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1' }, { tabId: 7 });
  const res = await fx.ctl.handleMessage({ type: 'OBS-AUTO-STATUS' });
  assert.deepEqual(res.playingTabs, fx.ctl.state.playingTabs);
  assert.ok(Object.keys(res.playingTabs).length > 0);
});

test('On Start hold: recording starts now, PLAY_VIDEO released when PLAYBACK_RELEASE fires', async () => {
  const fx = fakes({ playbackHoldSec: 3 });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1', duration: 120, held: true }, { tabId: 7, frameId: 2 });
  assert.ok(fx.client.calls.includes('StartRecord'));
  assert.ok(fx.alarms.setCalls.some(([n, d]) => n === 'PLAYBACK_RELEASE' && d === 3000));
  assert.ok(!fx.tabMsgs.some((m) => m.msg.action === 'PLAY_VIDEO'));
  await fx.ctl.handleAlarm('PLAYBACK_RELEASE');
  assert.ok(fx.tabMsgs.some((m) => m.tabId === '7' && m.frameId === 2 && m.msg.type === 'OBS-AUTO-CMD' && m.msg.action === 'PLAY_VIDEO' && m.msg.videoId === 'v1'));
});

test('On Start hold: gate-rejected held play is released immediately, never stranded', async () => {
  const fx = fakes({ minDurationSec: 30 });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1', duration: 5, held: true }, { tabId: 7 });
  assert.ok(!fx.client.calls.includes('StartRecord'));
  assert.ok(fx.tabMsgs.some((m) => m.msg.action === 'PLAY_VIDEO' && m.msg.videoId === 'v1'));
  assert.ok(!fx.alarms.setCalls.some(([n]) => n === 'PLAYBACK_RELEASE'));
});

test('On Start delay: START_DELAY alarm, START_DUE starts recording; PAUSE cancels', async () => {
  const fx = fakes({ startDelaySec: 5 });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1', duration: 120 }, { tabId: 7 });
  assert.ok(!fx.client.calls.includes('StartRecord'));
  assert.ok(fx.alarms.setCalls.some(([n, d]) => n === 'START_DELAY' && d === 5000));
  assert.ok(fx.ctl.state.pendingStart);
  assert.ok(!fx.tabMsgs.some((m) => m.msg.type === 'OBS-AUTO-OVERLAY' && m.msg.action === 'show')); // no stop countdown for a delayed start
  await fx.ctl.handleAlarm('START_DELAY');
  assert.ok(fx.client.calls.includes('StartRecord'));

  const fx2 = fakes({ startDelaySec: 5 });
  await fx2.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1', duration: 120 }, { tabId: 7 });
  await fx2.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'v1' }, { tabId: 7 });
  assert.ok(fx2.alarms.cleared.includes('START_DELAY'));
  await fx2.ctl.handleAlarm('START_DELAY');
  assert.ok(!fx2.client.calls.includes('StartRecord'));
});

test('On Start fullscreen-only: plain play starts nothing, fullscreen play starts', async () => {
  const fx = fakes({ startScope: 'FULLSCREEN_ONLY' });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1', duration: 120, fullscreen: false }, { tabId: 7 });
  assert.ok(!fx.client.calls.includes('StartRecord'));
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1', duration: 120, fullscreen: true }, { tabId: 7 });
  assert.ok(fx.client.calls.includes('StartRecord'));
});

test('disarmed: PLAY starts nothing and creates no client; STATUS reports recordingArmed', async () => {
  const fx = fakes({ recordingArmed: false });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1', duration: 120 }, { tabId: 7 });
  assert.ok(!fx.client.calls.includes('StartRecord'));
  assert.equal(fx.created(), 0);
  const res = await fx.ctl.handleMessage({ type: 'OBS-AUTO-STATUS' });
  assert.equal(res.recordingArmed, false);
});

test('timed segments: MAXFILE before total restarts a segment, at total stops', async () => {
  const fx = fakes({ segmentMinutes: 10, timedTotalMinutes: 25 });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1', duration: 120 }, { tabId: 7 });
  assert.ok(fx.client.calls.includes('StartRecord'));
  // Session started at fake now (1_000_000); segment due in 10 min -> restart.
  fx.ctl.state = { ...fx.ctl.state, recordStartMs: 1_000_000 - 600_000 };
  await fx.ctl.handleAlarm('MAXFILE');
  assert.ok(fx.client.calls.includes('StopRecord'));
  assert.equal(fx.ctl.state.phase, 'RECORDING'); // restarted into a new segment
  // Total reached since sessionStartMs -> stop for good.
  fx.ctl.state = { ...fx.ctl.state, sessionStartMs: 1_000_000 - 25 * 60_000, recordStartMs: 1_000_000 - 600_000 };
  await fx.ctl.handleAlarm('MAXFILE');
  assert.equal(fx.ctl.state.phase, 'IDLE');
});

test('mid-hold user abort: HOLD_CANCEL stops recording now, cancels release, video never auto-plays', async () => {
  const fx = fakes({ playbackHoldSec: 10, pauseMode: 'WAIT_X', pauseGraceSec: 30 });
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'PLAY', videoId: 'v1', duration: 120, held: true }, { tabId: 7 });
  assert.ok(fx.client.calls.includes('StartRecord'));
  assert.ok(fx.alarms.setCalls.some(([n]) => n === 'PLAYBACK_RELEASE'));
  await fx.ctl.handleMessage({ type: 'OBS-AUTO', event: 'HOLD_CANCEL', videoId: 'v1' }, { tabId: 7 });
  assert.ok(fx.client.calls.includes('StopRecord')); // immediate, no 30s WAIT_X grace
  assert.ok(fx.alarms.cleared.includes('PLAYBACK_RELEASE'));
  assert.equal(fx.ctl.state.phase, 'IDLE');
  await fx.ctl.handleAlarm('PLAYBACK_RELEASE'); // stale fire: hold target gone
  assert.ok(!fx.tabMsgs.some((m) => m.msg.action === 'PLAY_VIDEO'));
});
