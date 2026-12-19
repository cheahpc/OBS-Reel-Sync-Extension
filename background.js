// Background service worker (ES module): message router, rules execution,
// alarms, ownership, dry-run. Pure logic lives in createController(deps) so
// node --test can drive it with fakes; real Chrome wiring is at the bottom.
import { getSettings } from './settings.js';
import { decide, reduce, initialState, keysForTab } from './rules.js';
import { ObsClient } from './obs-client.js';

const ALARM_NAMES = ['PAUSE', 'GAP', 'PROMPT_TIMEOUT', 'AD_PAUSE', 'MAXFILE', 'POLL', 'END_CUTOFF', 'START_DELAY', 'PLAYBACK_RELEASE'];
const SYNTHETIC = {
  PAUSE: { kind: 'PAUSE_TIMEOUT' },
  GAP: { kind: 'GAP_TIMEOUT' },
  PROMPT_TIMEOUT: { kind: 'PROMPT_TIMEOUT' },
  AD_PAUSE: { kind: 'AD_PAUSE_DUE' },
  MAXFILE: { kind: 'MAXFILE_DUE' },
  END_CUTOFF: { kind: 'END_CUTOFF_DUE' },
  START_DELAY: { kind: 'START_DUE' },
  PLAYBACK_RELEASE: { kind: 'RELEASE_DUE' },
};

function toRuleEvent(msg, tabId) {
  switch (msg.event) {
    case 'PLAY': return {
      kind: 'PLAY', tabId, videoId: msg.videoId,
      durationSec: msg.duration, fullscreen: !!msg.fullscreen, held: !!msg.held,
    };
    case 'PAUSE': return { kind: 'PAUSE', tabId, videoId: msg.videoId, abandoned: !!msg.abandoned };
    case 'ENDED': return { kind: 'ENDED', tabId, videoId: msg.videoId };
    case 'AD_START': return { kind: 'AD_START' };
    case 'AD_END': return { kind: 'AD_END' };
    case 'AD_TICK': return { kind: 'AD_TICK', remainingSec: msg.remainingSec ?? null };
    case 'HOLD_CANCEL': return { kind: 'HOLD_CANCEL', tabId, videoId: msg.videoId };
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
    _clientCreds: null,
    _overlayTimer: null,
    _notifiedDown: false,
    _promptId: null,
    _promptTarget: null, // {tabId, frameId, videoId} of the in-page prompt, for hide/answer routing
    _holdTarget: null, // {tabId, frameId, videoId} held paused until PLAYBACK_RELEASE
    _splitAd: false, // true when OBS lacks pause and ads fall back to stop/start

    _settings() {
      return deps.loadSettings();
    },

    _dry(s) {
      return s.dryRun === true;
    },

    _log(entry) {
      const line = { ts: now(), ...entry };
      this.dryLog.push(line);
      deps.log(line);
    },

    _badge(s) {
      // Dull wins over phase: a queued START sets phase RECORDING while
      // OBS is unreachable (or automation is disabled), and REC must never
      // show then. Dry-run has no client by design, so it is never dull.
      const dull = !!s && !this._dry(s) && (s.enabled === false || !this.lastStatus.connected);
      const text = dull ? ''
        : this.state.phase === 'RECORDING' ? 'REC'
        : this.state.phase === 'RECORD_PAUSED' ? 'II' : '';
      deps.badge(text, dull ? 'dull' : 'ready');
    },

    // OBS unreachable: presentation goes offline (badge/icon/status) but
    // state is kept — queued intents replay on reconnect and the next
    // successful poll re-adopts whatever OBS is actually doing.
    _markOffline(s) {
      this.lastStatus = { connected: false, recording: false, paused: false };
      this._badge(s);
    },

    async handleObsDisconnected() {
      this._markOffline(await this._settings());
    },

    _clientFor(s) {
      if (this._dry(s)) return null;
      const creds = { url: s.obsUrl, password: s.obsPassword };
      const stale = this._client
        && (this._clientCreds?.url !== creds.url || this._clientCreds?.password !== creds.password);
      if (stale) {
        // URL/password changed since this client was built; it is bound
        // to the old credentials. Retire it (disconnect also stops its
        // reconnect loop) and build a fresh one below.
        try { this._client.disconnect(); } catch { /* already gone */ }
        this._client = null;
      }
      if (!this._client) {
        this._clientCreds = creds;
        this._client = deps.createClient(creds);
        this._client.connect().then(
          () => {
            this._notifiedDown = false;
            this.lastStatus = { ...this.lastStatus, connected: true };
            this._badge(s);
          },
          () => { this._notifyDown(s); this._markOffline(s); },
        );
      }
      return this._client;
    },

    _tabNum(event) {
      const n = Number(event?.tabId);
      return Number.isFinite(n) ? n : null;
    },

    _showOverlay(event, kind, totalSec, timerName) {
      this._overlayTimer = timerName ?? null;
      const tabId = this._tabNum(event);
      if (!deps.sendTab || tabId == null) return;
      deps.sendTab(tabId, event.frameId, {
        type: 'OBS-AUTO-OVERLAY', action: 'show', kind, totalSec,
        text: kind === 'pause' ? 'Pausing recording' : 'Stopping recording',
      });
    },

    _hideOverlay(event, force = false) {
      // END_CUTOFF is imminent by design: a new play/loop during the
      // buffer must not dismiss its countdown (the alarm still fires).
      if (!force && this._overlayTimer === 'END_CUTOFF') return;
      this._overlayTimer = null;
      const tabId = this._tabNum(event);
      if (!deps.sendTab || tabId == null) return;
      deps.sendTab(tabId, event.frameId, { type: 'OBS-AUTO-OVERLAY', action: 'hide' });
    },

    // Primary prompt surface: in-page dialog with Keep/Stop + auto-keep
    // countdown. OS notification is only secondary (Brave/OS may suppress
    // chrome.notifications, and buttons there are easy to miss).
    _showPromptOverlay(event, totalSec) {
      const tabId = this._tabNum(event);
      if (!deps.sendTab || tabId == null) return;
      deps.sendTab(tabId, event.frameId, {
        type: 'OBS-AUTO-OVERLAY', action: 'show', kind: 'prompt', totalSec,
        text: 'Video paused — keep recording?',
      });
    },

    _notifyDown(s) {
      if (this._notifiedDown || this._dry(s)) return;
      this._notifiedDown = true;
      deps.notify.show({
        title: 'OBS Reel Sync: OBS unreachable',
        message: `Could not reach OBS at ${s.obsUrl}. Start OBS with the WebSocket server on; pending actions run on reconnect.`,
        buttons: [],
      });
    },

    async _currentRecording(s) {
      if (this._dry(s)) return false;
      const client = this._clientFor(s);
      if (!client) return this.lastStatus.recording;
      try {
        // Wait for the handshake: on a cold client getStatus would race
        // the floating connect() and report a stale false, missing the
        // adoption of an already-running OBS recording.
        await client.connect();
        const st = await client.getStatus();
        this.lastStatus = st;
        return st.recording;
      } catch {
        this._markOffline(s);
        return false;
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
      this._promptTarget = null;
      this.state = { ...this.state, promptOpen: false };
    },

    async handleTabRemoved(tabId) {
      const s = await this._settings();
      const id = String(tabId);
      if (keysForTab(this.state.playingTabs, id).length === 0) return;
      const event = { kind: 'PAUSE', tabId: id, abandoned: true };
      const decision = decide(this.state, event, s, now());
      await this._execute(decision, event, s);
    },

    _scheduleMaxFile(s) {
      // Timed segments are TIMER-scope only; other scopes stop at ends.
      // One MAXFILE alarm covers both clocks: next segment cut, or the
      // total-time stop — whichever comes first.
      if (s.endScope !== 'TIMER') return;
      const segMs = Math.max(0, Number(s.segmentMinutes) || 0) * 60_000;
      const totalMin = Math.max(0, Number(s.timedTotalMinutes) || 0);
      let totalMs = Infinity;
      if (totalMin > 0 && this.state.sessionStartMs) {
        totalMs = totalMin * 60_000 - (now() - this.state.sessionStartMs);
      }
      const delay = Math.min(segMs || Infinity, totalMs);
      if (Number.isFinite(delay) && delay > 0) deps.alarms.set('MAXFILE', delay);
    },

    async handleMessage(msg, sender = {}) {
      if (!msg || typeof msg.type !== 'string') return undefined;
      if (msg.type === 'OBS-AUTO-STATUS') {
        const s = await this._settings();
        // Kick client creation so a popup open after SW restart starts
        // connecting now (snapshot below still returns current lastStatus;
        // the next 5s POLL refreshes it).
        if (!this._dry(s) && !this._client) this._clientFor(s);
        return {
          phase: this.state.phase, owned: this.state.owned,
          adopted: this.state.adopted === true, sessionArmed: this.state.sessionArmed === true,
          foreign: this.state.foreign, oneOnlyFired: this.state.oneOnlyFired === true,
          recordingArmed: s.recordingArmed !== false,
          pendingStart: this.state.pendingStart ?? null,
          playingTabs: this.state.playingTabs,
          status: this.lastStatus, dryLog: this.dryLog.slice(-20),
        };
      }
      if (msg.type === 'OBS-AUTO-GET-SETTINGS') return this._settings();
      if (msg.type === 'OBS-AUTO-REARM') {
        this.state = reduce(this.state, { action: 'NONE' }, { kind: 'REARM' }, now());
        this._badge(await this._settings());
        return { ok: true };
      }
      if (msg.type === 'OBS-AUTO-TEST') return this.testConnection();
      if (msg.type === 'OBS-AUTO-RESCAN') {
        const s = await this._settings();
        if (this._dry(s)) return { ok: true };
        this._clientFor(s); // recreate if SW restarted; connect runs async
        try { await deps.broadcastRescan?.(); } catch { /* tabs may close mid-broadcast */ }
        return { ok: true };
      }
      if (msg.type === 'OBS-AUTO-STOP') return this._manualStop();
      if (msg.type === 'OBS-AUTO-PROMPT-ANSWER') return this._resolvePrompt(msg.answer, sender);
      if (msg.type !== 'OBS-AUTO' || !msg.event) return undefined;

      const s = await this._settings();
      // Master toggle off: page events do nothing (no rules, no client).
      // STATUS/REARM/STOP/TEST above keep working as diagnostics/control.
      if (s.enabled === false) { this._badge(s); return undefined; }
      const tabId = String(sender.tabId ?? msg.tabId ?? 'page');
      const event = toRuleEvent(msg, tabId);
      if (!event) return undefined;
      event.frameId = sender.frameId;
      if (event.kind === 'PLAY' && s.recordingArmed !== false) event.recordingNow = await this._currentRecording(s);
      // Hook onto a manually-started OBS recording before deciding: pause/
      // end rules then apply exactly as if we had started it.
      if (event.kind === 'PLAY' && event.recordingNow && !this.state.owned && !this.state.adopted) {
        this.state = { ...this.state, adopted: true, sessionArmed: true, phase: 'RECORDING', foreign: false };
      }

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
      if (name === 'PLAYBACK_RELEASE') {
        // Held video's recording has rolled long enough: play it now.
        const t = this._holdTarget;
        this._holdTarget = null;
        if (t && deps.sendTab) {
          deps.sendTab(t.tabId, t.frameId, { type: 'OBS-AUTO-CMD', action: 'PLAY_VIDEO', videoId: t.videoId });
        }
        return;
      }
      const s = await this._settings();
      if (name === 'MAXFILE') {
        // Duplicate delivery guard: timers now fire via both setTimeout and
        // the chrome.alarms backstop. A consumed MAXFILE's backstop can land
        // after RESTART rescheduled a fresh MAXFILE for the new recording,
        // and decide() (RECORDING && owned) would RESTART again. Only honour
        // MAXFILE when a clock (segment or total) is actually due.
        const segMs = Math.max(0, Number(s.segmentMinutes) || 0) * 60_000;
        const segDue = segMs > 0 && now() - (this.state.recordStartMs || 0) >= segMs - 1000;
        const totalMin = Math.max(0, Number(s.timedTotalMinutes) || 0);
        const totalDue = totalMin > 0 && this.state.sessionStartMs
          && now() - this.state.sessionStartMs >= totalMin * 60_000 - 1000;
        if (!segDue && !totalDue) return;
      }
      let event = { ...SYNTHETIC[name] };
      if (name === 'START_DELAY' && this.state.pendingStart) {
        event = { ...event, ...this.state.pendingStart };
      }
      const decision = decide(this.state, event, s, now());
      await this._execute(decision, event, s);
    },

    async handleNotificationButton(notificationId, buttonIndex) {
      // Stateless-safe: after an MV3 restart _promptId is null, but the
      // prompt notification (the only one with buttons) may still be
      // clicked. Accept it then; a mismatched id while a prompt is known
      // open is stale and ignored.
      if (this._promptId && notificationId !== this._promptId) return;
      await this._resolvePrompt(buttonIndex === 1 ? 'stop' : 'keep', {}, notificationId);
    },

    // Shared Keep/Stop resolution for in-page dialog and OS notification.
    // Works even if the service worker restarted mid-prompt (fresh state,
    // no _promptId/_promptTarget): 'stop' still stops + cleans timers,
    // 'keep' just dismisses. Dismisses the other surface either way.
    async _resolvePrompt(answer, sender = {}, notificationId = null) {
      if (answer !== 'keep' && answer !== 'stop') return undefined;
      const s = await this._settings();
      const target = this._promptTarget
        || (sender.tabId != null ? { tabId: sender.tabId, frameId: sender.frameId } : null);
      const storedId = this._promptId;
      this._clearTimers(['PROMPT_TIMEOUT']);
      this._closePrompt();
      if (notificationId && notificationId !== storedId) deps.notify.close(notificationId);
      if (target) this._hideOverlay(target);
      if (answer === 'stop') {
        this.state = reduce(this.state, { action: 'STOP' }, { kind: 'PAUSE_TIMEOUT' }, now(), s);
        if (this._dry(s)) {
          this._log({ event: 'PROMPT_ANSWER', decision: 'WOULD-STOP recording' });
        } else {
          this._clientFor(s); // create client if SW restarted; stop queues until connected
          await this._doStop(s, { action: 'STOP' });
        }
      }
      this._badge(s);
      return { ok: true };
    },

    async _execute(decision, event, s) {
      const dry = this._dry(s);
      // Stale-timer hygiene follows the event, not the decision: a resume
      // PLAY cancels pause/gap waits (and a pending prompt); a true ENDED
      // cancels a pending pause wait; AD_END cancels a pending ad pause.
      if (event.kind === 'PLAY') {
        this._clearTimers(['PAUSE', 'GAP', 'PROMPT_TIMEOUT']);
        this._closePrompt();
        this._hideOverlay(event);
      } else if (event.kind === 'PROMPT_TIMEOUT') {
        // Auto-keep: close notification + hide in-page dialog. Previously
        // decide() returned NONE here and _execute did neither, leaving
        // the prompt surfaces hanging.
        const target = this._promptTarget;
        this._closePrompt();
        if (target) this._hideOverlay(target);
      } else if (event.kind === 'HOLD_CANCEL') {
        // User aborted mid-delay: no release will play the video, no
        // delayed start will fire (decide() STOPs any live recording).
        const p = this.state.pendingStart;
        const matches = !p
          || (String(event.tabId ?? '') === String(p.tabId ?? '')
            && String(event.videoId ?? '') === String(p.videoId ?? ''));
        if (matches) {
          this._clearTimers(['PLAYBACK_RELEASE', 'START_DELAY']);
          this._holdTarget = null;
        }
      } else if (event.kind === 'PAUSE' || event.kind === 'ENDED') {
        this._clearTimers(['PAUSE']);
        // A pause/end cancels a delayed start counting down for that video.
        const p = this.state.pendingStart;
        const matches = !p
          || (String(event.tabId ?? '') === String(p.tabId ?? '')
            && (event.abandoned || String(event.videoId ?? '') === String(p.videoId ?? '')));
        if (matches) this._clearTimers(['START_DELAY']);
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
              // StartRecord can fail because OBS is already recording
              // (started manually between our status check and the
              // request): adopt that recording instead of wiping state.
              let alreadyRecording = false;
              try { alreadyRecording = (await client.getStatus()).recording; } catch { /* still failing */ }
              if (alreadyRecording) {
                this.state = { ...this.state, adopted: true, sessionArmed: true, phase: 'RECORDING', foreign: false, startExpect: false };
              } else {
                this.state = freshState();
                deps.notify.show({ title: 'OBS Reel Sync: start failed', message: String(e?.message ?? e), buttons: [] });
              }
            }
          }
          // Playback hold: recording has started, the video stays paused
          // until the release alarm plays it. Scheduled even on start
          // failure — a held video must never be stranded paused.
          if (decision.holdMs > 0) {
            this._holdTarget = { tabId: event.tabId ?? null, frameId: event.frameId ?? null, videoId: event.videoId ?? null };
            deps.alarms.set('PLAYBACK_RELEASE', decision.holdMs);
            if (dry) this._log({ event: event.kind, decision: `WOULD-HOLD playback ${decision.holdMs}ms` });
          }
          break;
        }
        case 'STOP': {
          this.state = reduce(this.state, decision, event, now(), s);
          this._hideOverlay(event, true);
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
                deps.notify.show({ title: 'OBS Reel Sync: pause failed', message: String(e?.message ?? e), buttons: [] });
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
              deps.notify.show({ title: 'OBS Reel Sync: resume failed', message: String(e?.message ?? e), buttons: [] });
            }
          } else {
            try {
              await this._clientFor(s).resumeRecord();
            } catch (e) {
              deps.notify.show({ title: 'OBS Reel Sync: resume failed', message: String(e?.message ?? e), buttons: [] });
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
              title: 'OBS Reel Sync: video paused',
              message: 'Keep recording or stop it?',
              buttons: [{ title: 'Keep' }, { title: 'Stop' }],
            });
            this._promptTarget = { tabId: event.tabId, frameId: event.frameId, videoId: event.videoId };
            this._showPromptOverlay(event, s.promptTimeoutSec ?? 60);
            deps.alarms.set('PROMPT_TIMEOUT', (s.promptTimeoutSec ?? 60) * 1000);
          }
          break;
        }
        case 'SCHEDULE': {
          this.state = reduce(this.state, decision, event, now(), s);
          deps.alarms.set(decision.timer, decision.delayMs);
          if (!dry && ['PAUSE', 'END_CUTOFF', 'AD_PAUSE'].includes(decision.timer)) {
            this._showOverlay(event, decision.timer === 'AD_PAUSE' ? 'pause' : 'stop', decision.delayMs / 1000, decision.timer);
          }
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
          if (dry && event.kind === 'PLAY') {
            this._log({ event: event.kind, decision: 'WOULD-WAIT (start OBS recording to arm)' });
          }
          // A held play that started no recording (On Start gate rejected
          // it, disarmed, already recording): release the video at once —
          // the watcher only holds plays it flagged held.
          if (event.kind === 'PLAY' && event.held && deps.sendTab && event.tabId != null) {
            deps.sendTab(event.tabId, event.frameId, { type: 'OBS-AUTO-CMD', action: 'PLAY_VIDEO', videoId: event.videoId });
          }
          break;
        }
      }
      this._badge(s);
    },

    async _doStop(s, decision) {
      this._clearTimers(['PAUSE', 'GAP', 'PROMPT_TIMEOUT', 'AD_PAUSE', 'MAXFILE', 'END_CUTOFF', 'START_DELAY', 'PLAYBACK_RELEASE']);
      this._holdTarget = null;
      this._closePrompt();
      this.state = { ...this.state, startExpect: false, pausedByUs: false };
      const client = this._client;
      if (!client) return;
      try {
        await client.stopRecord();
      } catch (e) {
        deps.notify.show({ title: 'OBS Reel Sync: stop failed', message: String(e?.message ?? e), buttons: [] });
      }
    },

    async _manualStop() {
      const s = await this._settings();
      this.state = { ...reduce(this.state, { action: 'STOP' }, { kind: 'PAUSE_TIMEOUT' }, now(), s), sessionArmed: false };
      if (!this._dry(s)) await this._doStop(s, { action: 'STOP' });
      else this._log({ event: 'MANUAL', decision: 'WOULD-STOP recording' });
      this._badge(s);
      return { ok: true };
    },

    async _poll() {
      const s = await this._settings();
      if (this._dry(s)) return;
      // Disabled: dull badge only, and do not even create a client.
      if (s.enabled === false) { this._badge(s); return; }
      // Lazily (re)create after SW restart: bailing on null _client left
      // lastStatus stale forever (POLL woke the SW but poll exited).
      const client = this._clientFor(s);
      if (!client) return;
      // Revive after a drop-from-connected, throttled to 60s: every failed
      // handshake logs an unsilenceable browser console error, so poll
      // must not hammer a dead port every 5s. Never-connected clients are
      // left to PLAY/test actions (no spam while OBS was always off).
      if (!client.connected && client._everConnected
        && now() - (this._lastPollRetryMs || 0) > 60000) {
        this._lastPollRetryMs = now();
        try { await client.connect(); } catch { /* getStatus below marks offline */ }
      }
      let st;
      try {
        st = await client.getStatus();
      } catch {
        this._markOffline(s); // OBS gone; state kept, poll/user action owns recovery
        return;
      }
      this.lastStatus = st;
      if (this._splitAd) {
        // Mid ad-split fallback: our own stop/start is in flight; ignore.
      } else if (st.recording && this.state.startExpect) {
        // Our queued start landed while offline.
        this.state = { ...this.state, owned: true, startExpect: false };
        this._scheduleMaxFile(s);
      } else if (st.recording && !this.state.owned && !this.state.adopted) {
        // Manually started in OBS: adopt it (pause/end rules now apply).
        this.state = { ...this.state, adopted: true, sessionArmed: true, phase: 'RECORDING', foreign: false };
      } else if (!st.recording && this.state.startExpect && !this.state.owned
        && now() - (this.state.recordStartMs || 0) > 30000) {
        // Queued start expired in ObsClient (intentMaxAgeMs) or never landed;
        // authoritative status says not recording. Step back so the next PLAY
        // can START again instead of wedging in RECORDING/startExpect. Age
        // guard avoids racing a replay still in flight right after reconnect.
        this.state = freshState();
      } else if (!st.recording && (this.state.owned || this.state.adopted)) {
        // Stopped in OBS by hand: human wins, step back.
        this.state = freshState();
        deps.notify.show({
          title: 'OBS Reel Sync: you took over',
          message: 'Recording was stopped in OBS. Automation stepped back.',
          buttons: [],
        });
      } else if (st.paused && (this.state.owned || this.state.adopted) && !this.state.pausedByUs) {
        // Paused in OBS by hand: human wins, step back.
        this.state = freshState();
        deps.notify.show({
          title: 'OBS Reel Sync: you took over',
          message: 'Recording was paused in OBS. Automation stepped back.',
          buttons: [],
        });
      }
      this._badge(s);
    },

    async testConnection() {
      const s = await this._settings();
      if (this._dry(s)) return { ok: true, dry: true };
      const client = this._clientFor(s);
      try {
        await client.connect();
        const st = await client.getStatus();
        this.lastStatus = st;
        this._badge(s);
        return { ok: true, recording: st.recording };
      } catch (e) {
        this._markOffline(s);
        return { ok: false, error: String(e?.message ?? e) };
      }
    },
  };
  return ctl;
}

// ---- Real Chrome wiring (no-op in node --test) ----
if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
  const pendingTimeouts = new Map(); // name -> setTimeout handle (see alarms dep below)
  let rescanInFlight = null;
  const controller = createController({
    loadSettings: getSettings,
    createClient: ({ url, password }) =>
      new ObsClient({
        url,
        password,
        onEvent: (e) => {
          if (e.type === 'record-state' || e.type === 'obs-reconnected') {
            void controller.handleAlarm('POLL'); // re-read status, catch manual changes
          } else if (e.type === 'obs-disconnected') {
            void controller.handleObsDisconnected(); // grey icon, drop REC badge
            chrome.notifications.create('obs-down', {
              type: 'basic',
              iconUrl: 'icons/icon128.png',
              title: 'OBS Reel Sync: disconnected',
              message: 'Retrying in the background; pending actions run on reconnect.',
            });
          }
        },
      }),
    alarms: {
      // Dual-schedule: chrome.alarms fires with ~30s minimum granularity, far
      // too coarse for short timers (END_CUTOFF buffer, AD_PAUSE delay, PAUSE
      // grace all fire up to ~30s late, letting looping videos play on). The
      // setTimeout fires on time while the SW lives; the chrome alarm stays
      // as the restart-surviving backstop if the SW is killed before the
      // timeout fires. Whichever path fires first consumes the other, and a
      // duplicate delivery is a no-op via decide() guards (MAXFILE is
      // additionally age-guarded in handleAlarm).
      set: (name, delayMs) => {
        chrome.alarms.create(name, { when: Date.now() + delayMs });
        const prev = pendingTimeouts.get(name);
        if (prev != null) clearTimeout(prev);
        pendingTimeouts.set(name, setTimeout(() => {
          pendingTimeouts.delete(name);
          chrome.alarms.clear(name); // timeout won the race; cancel backstop
          void controller.handleAlarm(name);
        }, delayMs));
      },
      clear: (name) => {
        const t = pendingTimeouts.get(name);
        if (t != null) { clearTimeout(t); pendingTimeouts.delete(name); }
        chrome.alarms.clear(name);
      },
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
    badge: (text, state) => {
      chrome.action.setBadgeText({ text });
      chrome.action.setIcon({
        path: state === 'ready'
          ? { 16: 'icons/icon16.png', 48: 'icons/icon48.png', 128: 'icons/icon128.png' }
          : { 16: 'icons/icon16-grey.png', 48: 'icons/icon48-grey.png', 128: 'icons/icon128-grey.png' },
      });
    },
    sendTab: (tabId, frameId, msg) => {
      try {
        const p = frameId != null
          ? chrome.tabs.sendMessage(tabId, msg, { frameId })
          : chrome.tabs.sendMessage(tabId, msg);
        p?.catch?.(() => {});
      } catch { /* tab/frame gone */ }
    },
    broadcastRescan: () => {
      if (rescanInFlight) return rescanInFlight;
      rescanInFlight = (async () => {
        const msg = { type: 'OBS-AUTO-RESCAN' };
        let tabs = [];
        try { tabs = await chrome.tabs.query({}); } catch { return; }
        for (const tab of tabs) {
          if (tab?.id == null) continue;
          let delivered = false;
          try {
            const res = await chrome.tabs.sendMessage(tab.id, msg);
            delivered = !!(res && res.ok); // watcher responds only when alive
          } catch { delivered = false; }
          if (delivered) continue;
          // No live watcher answered (extension-reload orphan, or never
          // injected): inject a fresh watcher, then rescan again. The
          // injected watcher's boot poll catches playing videos even if
          // the second message races its listener registration.
          try {
            await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content-watcher.js'] });
            try { await chrome.tabs.sendMessage(tab.id, msg); } catch { /* boot poll is the safety net */ }
          } catch { /* restricted page (chrome://, extension pages, web store) */ }
        }
      })().finally(() => { rescanInFlight = null; });
      return rescanInFlight;
    },
  });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    controller.handleMessage(msg, { tabId: sender.tab?.id, frameId: sender.frameId }).then(sendResponse);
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
