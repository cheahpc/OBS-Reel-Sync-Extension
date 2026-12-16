// Background service worker (ES module): message router, rules execution,
// alarms, ownership, dry-run. Pure logic lives in createController(deps) so
// node --test can drive it with fakes; real Chrome wiring is at the bottom.
import { getSettings } from './settings.js';
import { decide, reduce, initialState, keysForTab } from './rules.js';
import { ObsClient } from './obs-client.js';

const ALARM_NAMES = ['PAUSE', 'GAP', 'PROMPT_TIMEOUT', 'AD_PAUSE', 'MAXFILE', 'POLL'];
const SYNTHETIC = {
  PAUSE: { kind: 'PAUSE_TIMEOUT' },
  GAP: { kind: 'GAP_TIMEOUT' },
  PROMPT_TIMEOUT: { kind: 'PROMPT_TIMEOUT' },
  AD_PAUSE: { kind: 'AD_PAUSE_DUE' },
  MAXFILE: { kind: 'MAXFILE_DUE' },
};

function toRuleEvent(msg, tabId) {
  switch (msg.event) {
    case 'PLAY': return { kind: 'PLAY', tabId, videoId: msg.videoId };
    case 'PAUSE': return { kind: 'PAUSE', tabId, videoId: msg.videoId, abandoned: !!msg.abandoned };
    case 'ENDED': return { kind: 'ENDED', tabId, videoId: msg.videoId };
    case 'AD_START': return { kind: 'AD_START' };
    case 'AD_END': return { kind: 'AD_END' };
    case 'AD_TICK': return { kind: 'AD_TICK', remainingSec: msg.remainingSec ?? null };
    default: return null;
  }
}

export function createController(deps) {
  const now = deps.now ?? Date.now;
  const freshState = () => ({ ...initialState(), startExpect: false, pausedByUs: false });

  const ctl = {
    state: freshState(),
    lastStatus: { connected: false, recording: false, paused: false },
    dryLog: [],
    _client: null,
    _notifiedDown: false,
    _promptId: null,
    _splitAd: false, // true when OBS lacks pause and ads fall back to stop/start

    _settings() {
      return deps.loadSettings();
    },

    _dry(s) {
      return s.masterMode === 'DRY_RUN';
    },

    _log(entry) {
      const line = { ts: now(), ...entry };
      this.dryLog.push(line);
      deps.log(line);
    },

    _badge() {
      const text = this.state.phase === 'RECORDING' ? 'REC'
        : this.state.phase === 'RECORD_PAUSED' ? 'II' : '';
      deps.badge(text);
    },

    _clientFor(s) {
      if (this._dry(s)) return null;
      if (!this._client) {
        this._client = deps.createClient({ url: s.obsUrl, password: s.obsPassword });
        this._client.connect().then(
          () => { this._notifiedDown = false; },
          () => this._notifyDown(s),
        );
      }
      return this._client;
    },

    _notifyDown(s) {
      if (this._notifiedDown || this._dry(s)) return;
      this._notifiedDown = true;
      deps.notify.show({
        title: 'OBS Auto Record: OBS unreachable',
        message: `Could not reach OBS at ${s.obsUrl}. Start OBS with the WebSocket server on; pending actions run on reconnect.`,
        buttons: [],
      });
    },

    async _currentRecording(s) {
      if (this._dry(s)) return false;
      const client = this._clientFor(s);
      if (!client) return this.lastStatus.recording;
      try {
        const st = await client.getStatus();
        this.lastStatus = st;
        return st.recording;
      } catch {
        return this.lastStatus.recording;
      }
    },

    _clearTimers(names) {
      for (const n of names) deps.alarms.clear(n);
    },

    _closePrompt() {
      if (this._promptId) {
        deps.notify.close(this._promptId);
        this._promptId = null;
      }
      this.state = { ...this.state, promptOpen: false };
    },

    async handleTabRemoved(tabId) {
      const s = await this._settings();
      if (s.masterMode === 'OFF') return;
      const id = String(tabId);
      if (keysForTab(this.state.playingTabs, id).length === 0) return;
      const event = { kind: 'PAUSE', tabId: id, abandoned: true };
      const decision = decide(this.state, event, s, now());
      await this._execute(decision, event, s);
    },

    _scheduleMaxFile(s) {
      if ((s.maxFileMinutes ?? 0) > 0) {
        deps.alarms.set('MAXFILE', s.maxFileMinutes * 60_000);
      }
    },

    async handleMessage(msg, sender = {}) {
      if (!msg || typeof msg.type !== 'string') return undefined;
      if (msg.type === 'OBS-AUTO-STATUS') {
        const s = await this._settings();
        return {
          mode: s.masterMode, phase: this.state.phase, owned: this.state.owned,
          foreign: this.state.foreign, status: this.lastStatus, dryLog: this.dryLog.slice(-20),
        };
      }
      if (msg.type === 'OBS-AUTO-GET-SETTINGS') return this._settings();
      if (msg.type === 'OBS-AUTO-REARM') {
        this.state = reduce(this.state, { action: 'NONE' }, { kind: 'REARM' }, now());
        this._badge();
        return { ok: true };
      }
      if (msg.type === 'OBS-AUTO-TEST') return this.testConnection();
      if (msg.type === 'OBS-AUTO-STOP') return this._manualStop();
      if (msg.type !== 'OBS-AUTO' || !msg.event) return undefined;

      const s = await this._settings();
      if (s.masterMode === 'OFF') return undefined;
      const tabId = String(sender.tabId ?? msg.tabId ?? 'page');
      const event = toRuleEvent(msg, tabId);
      if (!event) return undefined;
      if (event.kind === 'PLAY') event.recordingNow = await this._currentRecording(s);

      const decision = decide(this.state, event, s, now());
      await this._execute(decision, event, s);
      return undefined;
    },

    async handleAlarm(name) {
      if (!ALARM_NAMES.includes(name)) return;
      if (name === 'POLL') {
        await this._poll();
        return;
      }
      const s = await this._settings();
      if (s.masterMode === 'OFF') return;
      const decision = decide(this.state, SYNTHETIC[name], s, now());
      await this._execute(decision, SYNTHETIC[name], s);
    },

    async handleNotificationButton(notificationId, buttonIndex) {
      if (notificationId !== this._promptId) return;
      const s = await this._settings();
      deps.notify.close(notificationId);
      this._promptId = null;
      if (buttonIndex === 1) {
        // Stop
        const decision = { action: 'STOP' };
        this.state = reduce(this.state, decision, { kind: 'PAUSE_TIMEOUT' }, now());
        await this._doStop(s, decision);
      } else {
        // Keep (or dismiss): auto-keep, recording continues
        this.state = { ...this.state, promptOpen: false };
      }
      this._badge();
    },

    async _execute(decision, event, s) {
      const dry = this._dry(s);
      // Stale-timer hygiene follows the event, not the decision: a resume
      // PLAY cancels pause/gap waits (and a pending prompt); a true ENDED
      // cancels a pending pause wait; AD_END cancels a pending ad pause.
      if (event.kind === 'PLAY') {
        this._clearTimers(['PAUSE', 'GAP', 'PROMPT_TIMEOUT']);
        this._closePrompt();
      } else if (event.kind === 'ENDED') {
        this._clearTimers(['PAUSE']);
      } else if (event.kind === 'AD_END') {
        this._clearTimers(['AD_PAUSE']);
      }
      switch (decision.action) {
        case 'START': {
          this.state = reduce(this.state, decision, event, now(), s);
          this._clearTimers(['PAUSE', 'GAP']);
          if (dry) {
            this._log({ event: event.kind, decision: 'WOULD-START recording' });
          } else {
            const client = this._clientFor(s);
            try {
              const r = await client.startRecord();
              if (!r.queued) {
                this.state = { ...this.state, owned: true, pausedByUs: false };
                this._scheduleMaxFile(s);
              } else {
                this.state = { ...this.state, startExpect: true };
              }
            } catch (e) {
              this.state = freshState();
              deps.notify.show({ title: 'OBS Auto Record: start failed', message: String(e?.message ?? e), buttons: [] });
            }
          }
          break;
        }
        case 'STOP': {
          this.state = reduce(this.state, decision, event, now(), s);
          if (dry) {
            this._log({ event: event.kind, decision: 'WOULD-STOP recording' });
          } else {
            await this._doStop(s, decision);
          }
          break;
        }
        case 'PAUSE': {
          this.state = reduce(this.state, decision, event, now(), s);
          if (dry) {
            this._log({ event: event.kind, decision: 'WOULD-PAUSE recording (ad)' });
            this.state = { ...this.state, pausedByUs: true };
          } else {
            try {
              await this._clientFor(s).pauseRecord();
              this.state = { ...this.state, pausedByUs: true };
            } catch (e) {
              if (e?.code === 'OBS_PAUSE_UNSUPPORTED') {
                // Fall back to stop now, restart on ad end.
                this._splitAd = true;
                await this._doStop(s, decision);
                this.state = { ...this.state, phase: 'RECORD_PAUSED', owned: false, pausedByUs: false };
              } else {
                deps.notify.show({ title: 'OBS Auto Record: pause failed', message: String(e?.message ?? e), buttons: [] });
              }
            }
          }
          break;
        }
        case 'RESUME': {
          this.state = { ...reduce(this.state, decision, event, now(), s), pausedByUs: false };
          this._clearTimers(['AD_PAUSE']);
          if (dry) {
            this._log({ event: event.kind, decision: 'WOULD-RESUME recording' });
          } else if (this._splitAd) {
            this._splitAd = false;
            try {
              await this._clientFor(s).startRecord();
              this.state = { ...this.state, owned: true };
            } catch (e) {
              deps.notify.show({ title: 'OBS Auto Record: resume failed', message: String(e?.message ?? e), buttons: [] });
            }
          } else {
            try {
              await this._clientFor(s).resumeRecord();
            } catch (e) {
              deps.notify.show({ title: 'OBS Auto Record: resume failed', message: String(e?.message ?? e), buttons: [] });
            }
          }
          break;
        }
        case 'PROMPT': {
          this.state = reduce(this.state, decision, event, now(), s);
          if (dry) {
            this._log({ event: event.kind, decision: 'WOULD-PROMPT keep/stop' });
          } else {
            if (this._promptId) deps.notify.close(this._promptId);
            this._promptId = deps.notify.show({
              title: 'OBS Auto Record: video paused',
              message: 'Keep recording or stop it?',
              buttons: [{ title: 'Keep' }, { title: 'Stop' }],
            });
            deps.alarms.set('PROMPT_TIMEOUT', (s.promptTimeoutSec ?? 60) * 1000);
          }
          break;
        }
        case 'SCHEDULE': {
          this.state = reduce(this.state, decision, event, now(), s);
          deps.alarms.set(decision.timer, decision.delayMs);
          if (dry) this._log({ event: event.kind, decision: `WOULD-WAIT ${decision.timer} ${decision.delayMs}ms` });
          break;
        }
        case 'RESTART': {
          // Max-file split: stop + immediate start keeps files bounded.
          this.state = reduce({ ...this.state }, { action: 'STOP' }, event, now(), s);
          if (dry) {
            this._log({ event: event.kind, decision: 'WOULD-RESTART recording (max file)' });
            this.state = { ...this.state, phase: 'RECORDING', owned: true, recordStartMs: now() };
          } else {
            await this._doStop(s, { action: 'STOP' });
            const client = this._clientFor(s);
            try {
              await client.startRecord();
              this.state = { ...this.state, phase: 'RECORDING', owned: true, recordStartMs: now() };
              this._scheduleMaxFile(s);
            } catch (e) {
              this.state = freshState();
            }
          }
          break;
        }
        default: {
          this.state = reduce(this.state, decision, event, now(), s);
          break;
        }
      }
      this._badge();
    },

    async _doStop(s, decision) {
      this._clearTimers(['PAUSE', 'GAP', 'PROMPT_TIMEOUT', 'AD_PAUSE', 'MAXFILE']);
      if (this._promptId) {
        deps.notify.close(this._promptId);
        this._promptId = null;
      }
      this.state = { ...this.state, startExpect: false, pausedByUs: false };
      const client = this._client;
      if (!client) return;
      try {
        await client.stopRecord();
      } catch (e) {
        deps.notify.show({ title: 'OBS Auto Record: stop failed', message: String(e?.message ?? e), buttons: [] });
      }
    },

    async _manualStop() {
      const s = await this._settings();
      this.state = reduce(this.state, { action: 'STOP' }, { kind: 'PAUSE_TIMEOUT' }, now(), s);
      if (!this._dry(s)) await this._doStop(s, { action: 'STOP' });
      else this._log({ event: 'MANUAL', decision: 'WOULD-STOP recording' });
      this._badge();
      return { ok: true };
    },

    async _poll() {
      const s = await this._settings();
      if (this._dry(s) || s.masterMode === 'OFF') return;
      const client = this._client;
      if (!client) return;
      let st;
      try {
        st = await client.getStatus();
      } catch {
        return; // OBS gone; reconnect loop owns recovery
      }
      this.lastStatus = st;
      if (this._splitAd) {
        // Mid ad-split fallback: our own stop/start is in flight; ignore.
      } else if (st.recording && this.state.startExpect) {
        // Our queued start landed while offline.
        this.state = { ...this.state, owned: true, startExpect: false };
        this._scheduleMaxFile(s);
      } else if (st.recording && !this.state.owned && !this.state.foreign
        && this.state.phase !== 'RECORDING') {
        this.state = { ...this.state, foreign: true };
      } else if (!st.recording && this.state.owned) {
        // Stopped in OBS by hand: human wins, step back.
        this.state = freshState();
        deps.notify.show({
          title: 'OBS Auto Record: you took over',
          message: 'Recording was stopped in OBS. Automation stepped back.',
          buttons: [],
        });
      } else if (st.paused && this.state.owned && !this.state.pausedByUs) {
        // Paused in OBS by hand: human wins, step back.
        this.state = freshState();
        deps.notify.show({
          title: 'OBS Auto Record: you took over',
          message: 'Recording was paused in OBS. Automation stepped back.',
          buttons: [],
        });
      }
      this._badge();
    },

    async testConnection() {
      const s = await this._settings();
      if (this._dry(s)) return { ok: true, dry: true };
      const client = this._clientFor(s);
      try {
        await client.connect();
        const st = await client.getStatus();
        this.lastStatus = st;
        return { ok: true, recording: st.recording };
      } catch (e) {
        return { ok: false, error: String(e?.message ?? e) };
      }
    },
  };
  return ctl;
}

// ---- Real Chrome wiring (no-op in node --test) ----
if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
  const controller = createController({
    loadSettings: getSettings,
    createClient: ({ url, password }) =>
      new ObsClient({
        url,
        password,
        onEvent: (e) => {
          if (e.type === 'record-state') {
            void controller.handleAlarm('POLL'); // re-read status, catch manual changes
          } else if (e.type === 'obs-disconnected') {
            chrome.notifications.create('obs-down', {
              type: 'basic',
              iconUrl: 'icons/icon128.png',
              title: 'OBS Auto Record: disconnected',
              message: 'Retrying in the background; pending actions run on reconnect.',
            });
          }
        },
      }),
    alarms: {
      set: (name, delayMs) => chrome.alarms.create(name, { when: Date.now() + delayMs }),
      clear: (name) => chrome.alarms.clear(name),
    },
    notify: {
      show: (opts) => {
        const id = `obs-auto-${Date.now()}`;
        chrome.notifications.create(id, {
          type: 'basic',
          iconUrl: 'icons/icon128.png',
          title: opts.title,
          message: opts.message,
          buttons: opts.buttons,
        });
        return id;
      },
      close: (id) => chrome.notifications.clear(id),
    },
    log: () => {},
    badge: (text) => chrome.action.setBadgeText({ text }),
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    controller.handleMessage(msg, { tabId: sender.tab?.id }).then(sendResponse);
    return true;
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    void controller.handleAlarm(alarm.name);
  });
  chrome.notifications.onButtonClicked.addListener((id, index) => {
    void controller.handleNotificationButton(id, index);
  });
  // Tab closed (or discarded) without a pagehide message: treat its videos
  // as abandoned under the pause rule. Needs no extra permission.
  if (chrome.tabs?.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      void controller.handleTabRemoved(tabId);
    });
  }
  // Recurring status poll (one-shot chain; 5s cadence, fail-safe toward KEEP).
  chrome.alarms.create('POLL', { when: Date.now() + 5000 });
  const repoll = (alarm) => {
    if (alarm.name === 'POLL') {
      void controller.handleAlarm('POLL').finally(() => {
        chrome.alarms.create('POLL', { when: Date.now() + 5000 });
      });
    }
  };
  chrome.alarms.onAlarm.addListener(repoll);
  // Arm the poll chain across service worker restarts.
  chrome.runtime.onStartup.addListener(() => {
    chrome.alarms.create('POLL', { when: Date.now() + 5000 });
  });
}
export default createController;
