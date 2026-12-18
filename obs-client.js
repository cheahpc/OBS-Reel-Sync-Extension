// Minimal obs-websocket 5.x client. No dependencies; auth hash via SubtleCrypto.
// Runs in the MV3 module service worker (browser WebSocket) and in node --test
// with an injected socket factory.

const RPC_VERSION = 1;
// Event subscriptions bitmask: Outputs (RecordStateChanged). Status polling
// in background.js backs this up, so an exact bit value is not load-bearing.
const EVENT_SUBSCRIPTIONS = 64;

function b64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

// OpCode 2: secret = base64(sha256(password + salt)),
// response = base64(sha256(secret + challenge)).
export async function buildAuthResponse(password, salt, challenge) {
  const enc = new TextEncoder();
  const digest = (s) => crypto.subtle.digest('SHA-256', enc.encode(s)).then(b64);
  const secret = await digest(password + salt);
  return digest(secret + challenge);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// "localhost" often resolves to IPv6 ::1 first (Windows), which OBS does
// not listen on: Chrome logs a failed-attempt error before falling back
// to 127.0.0.1 and connecting. Dial IPv4 directly to avoid it.
function normalizeUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
    return u.href;
  } catch {
    return url;
  }
}

export class ObsClient {
  constructor({
    url, password, createSocket, openTimeoutMs = 10000, requestTimeoutMs = 10000,
    backoffMs = [1000, 2000, 5000, 10000, 30000], onEvent, intentMaxAgeMs = 30000,
  } = {}) {
    this._url = normalizeUrl(url);
    this._password = password;
    this._createSocket = createSocket ?? ((u) => new WebSocket(u));
    this._openTimeoutMs = openTimeoutMs;
    this._requestTimeoutMs = requestTimeoutMs;
    this._backoffMs = backoffMs;
    this._onEvent = onEvent ?? (() => {});
    this._socket = null;
    this._identified = false;
    this._manualClose = false;
    this._reqSeq = 0;
    this._awaiting = new Map(); // requestId -> {resolve, reject, timer}
    this._intentMaxAgeMs = intentMaxAgeMs;
    this._intent = null; // at most one queued {method, ts}
    this._reconnecting = false;
    this._everConnected = false; // distinguishes drop-after-connect from never-connected
    this.supportsPause = true;
  }

  get connected() {
    return this._identified && !!this._socket && this._socket.readyState === 1;
  }

  pendingIntent() {
    return this._intent ? this._intent.method : null;
  }

  async connect() {
    if (this.connected) return;
    if (this._connectPromise) return this._connectPromise; // share in-flight handshake
    this._manualClose = false;
    this._connectPromise = this._openOnce().finally(() => { this._connectPromise = null; });
    return this._connectPromise;
  }

  disconnect() {
    this._manualClose = true;
    this._identified = false;
    try { this._socket?.close(); } catch { /* already gone */ }
  }

  async getStatus() {
    if (!this.connected) throw new Error('OBS not connected');
    const d = await this._request('GetRecordStatus');
    return { connected: true, recording: !!d.outputActive, paused: !!d.outputPaused };
  }

  async startRecord() { return this._act('startRecord', 'StartRecord'); }
  async stopRecord() { return this._act('stopRecord', 'StopRecord'); }

  async pauseRecord() {
    try {
      return await this._act('pauseRecord', 'PauseRecord');
    } catch (e) {
      if (!e || e.obsQueued) throw e;
      this.supportsPause = false;
      throw Object.assign(new Error(`OBS pause unsupported, use stop/start split: ${e.message}`), {
        code: 'OBS_PAUSE_UNSUPPORTED',
        cause: e,
      });
    }
  }

  async resumeRecord() {
    try {
      return await this._act('resumeRecord', 'ResumeRecord');
    } catch (e) {
      if (!e || e.obsQueued) throw e;
      this.supportsPause = false;
      throw Object.assign(new Error(`OBS resume unsupported: ${e.message}`), {
        code: 'OBS_PAUSE_UNSUPPORTED',
        cause: e,
      });
    }
  }

  async _act(method, requestType, data) {
    if (!this.connected) {
      this._intent = { method, ts: Date.now() }; // single slot: latest intent wins
      return { ok: true, queued: true };
    }
    await this._request(requestType, data);
    return { ok: true, queued: false };
  }

  _openOnce() {
    return new Promise((resolve, reject) => {
      let socket;
      try {
        socket = this._createSocket(this._url);
      } catch (e) {
        reject(e);
        return;
      }
      this._socket = socket;
      this._identified = false;
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };
      const timer = setTimeout(() => {
        done(reject, new Error('OBS connect timeout'));
        try { socket.close(); } catch { /* ignore */ }
      }, this._openTimeoutMs);

      socket.onopen = () => { /* server speaks first with Hello */ };
      socket.onerror = () => done(reject, new Error('OBS socket error'));
      socket.onclose = () => {
        const wasIdentified = this._identified;
        this._identified = false;
        if (this._manualClose) {
          done(resolve, undefined); // disconnect() during handshake
          return;
        }
        done(reject, new Error('OBS socket closed during handshake'));
        // Only a drop-after-connect spawns the retry loop. A failed
        // handshake must not: each new WebSocket to a dead port logs a
        // console error the browser cannot be silenced from JS, so
        // retry cadence is capped here and revived by poll/user action.
        if (wasIdentified) this._onUnexpectedClose();
      };
      socket.onmessage = async (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.op !== 0) return; // Hello only during handshake
        try {
          const auth = msg.d?.authentication;
          const identify = { rpcVersion: RPC_VERSION, eventSubscriptions: EVENT_SUBSCRIPTIONS };
          if (auth) identify.authentication = await buildAuthResponse(this._password, auth.salt, auth.challenge);
          socket.onmessage = (ev2) => this._onMessage(ev2);
          socket.send(JSON.stringify({ op: 1, d: identify }));
          // Wait for Identified on the same timer.
          const prev = socket.onmessage;
          socket.onmessage = (ev2) => {
            let m;
            try { m = JSON.parse(ev2.data); } catch { return; }
            if (m.op === 2) {
              socket.onmessage = (ev3) => this._onMessage(ev3);
              this._identified = true;
              this._everConnected = true;
              done(resolve, undefined);
            } else {
              prev(ev2);
            }
          };
        } catch (e) {
          done(reject, e);
        }
      };
    });
  }

  _onMessage(ev) {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.op === 7) {
      const waiter = this._awaiting.get(msg.d?.requestId);
      if (!waiter) return;
      this._awaiting.delete(msg.d.requestId);
      clearTimeout(waiter.timer);
      if (msg.d?.requestStatus?.result) waiter.resolve(msg.d?.responseData ?? {});
      else {
        waiter.reject(Object.assign(
          new Error(`OBS request ${msg.d?.requestType} failed: ${msg.d?.requestStatus?.comment ?? 'unknown'}`),
          { obsResult: false, obsCode: msg.d?.requestStatus?.code },
        ));
      }
    } else if (msg.op === 5 && msg.eventType === 'RecordStateChanged') {
      this._onEvent({ type: 'record-state', raw: msg.eventData ?? {} });
    }
  }

  _request(type, data) {
    if (!this.connected) return Promise.reject(Object.assign(new Error('OBS not connected'), { obsQueued: false }));
    const requestId = String(++this._reqSeq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._awaiting.delete(requestId);
        reject(new Error(`OBS request ${type} timed out`));
      }, this._requestTimeoutMs);
      this._awaiting.set(requestId, { resolve, reject, timer });
      try {
        this._socket.send(JSON.stringify({ op: 6, d: { requestType: type, requestId, requestData: data } }));
      } catch (e) {
        this._awaiting.delete(requestId);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  _onUnexpectedClose() {
    if (this._manualClose || this._reconnecting) return;
    this._reconnecting = true;
    this._onEvent({ type: 'obs-disconnected' });
    (async () => {
      try {
        // Bounded: one pass over the backoff list, then stop. Background
        // poll (throttled) or a user action revives the connection later;
        // retrying a dead port forever just floods the SW console.
        for (let i = 0; i < this._backoffMs.length; i++) {
          await sleep(this._backoffMs[i]);
          if (this._manualClose) return;
          try {
            await this._openOnce();
            this._onEvent({ type: 'obs-reconnected' });
            await this._replayIntent();
            return;
          } catch { /* next backoff step */ }
        }
      } finally {
        this._reconnecting = false;
      }
    })();
  }

  async _replayIntent() {
    const intent = this._intent;
    this._intent = null;
    if (!intent) return;
    // Stale intent (OBS was down a while): replaying e.g. an old stopRecord
    // would kill whatever recording happens to be running now. Drop it.
    const ts = intent.ts ?? intent.queuedAt;
    if (typeof ts === 'number' && Date.now() - ts > this._intentMaxAgeMs) return;
    try {
      await this[intent.method]();
    } catch (e) {
      this._onEvent({ type: 'intent-failed', method: intent.method, error: String(e?.message ?? e) });
    }
  }
}
