import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ObsClient, buildAuthResponse } from '../obs-client.js';

// Fresh fake socket per createSocket() call; server drives the latest one.
function makeFactory() {
  const pairs = [];
  const urls = [];
  const factory = (url) => {
    urls.push(url);
    const inbox = [];
    const socket = {
      readyState: 0,
      onopen: null, onmessage: null, onclose: null, onerror: null,
      send(data) { inbox.push(JSON.parse(data)); },
      close() { socket.readyState = 3; socket.onclose?.({}); },
    };
    pairs.push({ socket, inbox });
    return socket;
  };
  const server = {
    count: () => pairs.length,
    open() { const p = pairs[pairs.length - 1]; p.socket.readyState = 1; p.socket.onopen?.(); },
    deliver(msg) {
      pairs[pairs.length - 1].socket.onmessage?.({ data: JSON.stringify(msg) });
    },
    drop() { const p = pairs[pairs.length - 1]; p.socket.readyState = 3; p.socket.onclose?.({}); },
  };
  return { factory, server, pairs, urls };
}

async function waitFor(pred) {
  const start = Date.now();
  while (Date.now() - start < 2000) {
    const hit = pred();
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('timed out waiting for socket message');
}

const SALT = 'abc123salt';
const CHALLENGE = 'xyz789challenge';
const HELLO = { op: 0, d: { rpcVersion: 1, authentication: { challenge: CHALLENGE, salt: SALT } } };
const IDENTIFIED = { op: 2, d: { negotiatedRpcVersion: 1 } };

// Drive one handshake round-trip on the latest socket, then await the connect promise.
async function doHandshake(fx, connectPromise) {
  fx.server.open();
  fx.server.deliver(HELLO);
  const identify = await waitFor(() =>
    fx.pairs.flatMap((p) => p.inbox).find((m) => m.op === 1));
  fx.server.deliver(IDENTIFIED);
  await connectPromise;
  return identify;
}

async function answerOk(fx, type, responseData = {}) {
  const msg = await waitFor(() =>
    fx.pairs.flatMap((p) => p.inbox).find((m) => m.op === 6 && m.d?.requestType === type));
  fx.server.deliver({
    op: 7,
    d: { requestType: type, requestId: msg.d.requestId,
      requestStatus: { result: true, code: 100 }, responseData },
  });
}

function newClient(fx, opts = {}) {
  return new ObsClient({
    url: 'ws://localhost:4455',
    password: 'pw',
    createSocket: fx.factory,
    openTimeoutMs: 500,
    ...opts,
  });
}

test('localhost URL is normalized to 127.0.0.1 before dialing', async () => {
  const fx = makeFactory();
  const client = newClient(fx); // ws://localhost:4455
  const p = client.connect();
  p.catch(() => {});
  assert.equal(fx.urls[0], 'ws://127.0.0.1:4455/');
  client.disconnect();
});

test('auth response matches known vector', async () => {
  const secret = createHash('sha256').update(`pw${SALT}`).digest('base64');
  const expected = createHash('sha256').update(`${secret}${CHALLENGE}`).digest('base64');
  assert.equal(await buildAuthResponse('pw', SALT, CHALLENGE), expected);
});

test('handshake identifies with auth, then GetRecordStatus reports idle', async () => {
  const fx = makeFactory();
  const client = newClient(fx);
  const identify = await doHandshake(fx, client.connect());
  assert.ok(typeof identify.d.authentication === 'string' && identify.d.authentication.length > 0);

  const statusP = client.getStatus();
  await answerOk(fx, 'GetRecordStatus', { outputActive: false, outputPaused: false });
  assert.deepEqual(await statusP, { connected: true, recording: false, paused: false });
  client.disconnect();
});

test('concurrent connect() calls share one socket', async () => {
  const fx = makeFactory();
  const client = newClient(fx);
  const p1 = client.connect();
  const p2 = client.connect();
  assert.equal(fx.server.count(), 1);
  await doHandshake(fx, p1);
  await p2;
  assert.equal(client.connected, true);
  client.disconnect();
});

test('action while offline queues exactly one intent', async () => {
  const fx = makeFactory(); // never opened
  const client = newClient(fx, { openTimeoutMs: 20 });
  await assert.rejects(client.connect(), /timeout/i);
  await client.startRecord();
  await client.stopRecord();
  assert.equal(client.pendingIntent(), 'stopRecord');
  client.disconnect();
});

test('stale queued stop is NOT replayed on reconnect (intent expiry)', async () => {
  const fx = makeFactory();
  const client = newClient(fx, { backoffMs: [5] }); // default intentMaxAgeMs 30000
  await doHandshake(fx, client.connect());

  fx.server.drop();
  await client.stopRecord(); // offline -> queued
  assert.equal(client.pendingIntent(), 'stopRecord');
  client._intent.ts = Date.now() - 60000; // queued a minute ago, OBS was down

  await waitFor(() => (fx.server.count() === 2 ? true : null));
  fx.server.open();
  fx.server.deliver(HELLO);
  await waitFor(() => fx.pairs[1].inbox.find((m) => m.op === 1));
  fx.server.deliver(IDENTIFIED);
  await waitFor(() => (client.pendingIntent() === null ? true : null));
  assert.ok(!fx.pairs[1].inbox.some((m) => m.op === 6 && m.d?.requestType === 'StopRecord'));
  client.disconnect();
});

test('intentMaxAgeMs param widens the replay window', async () => {
  const fx = makeFactory();
  const client = newClient(fx, { backoffMs: [5], intentMaxAgeMs: 120000 });
  await doHandshake(fx, client.connect());

  fx.server.drop();
  await client.stopRecord();
  client._intent.ts = Date.now() - 60000; // older than default 30s, within 120s

  await waitFor(() => (fx.server.count() === 2 ? true : null));
  fx.server.open();
  fx.server.deliver(HELLO);
  await waitFor(() => fx.pairs[1].inbox.find((m) => m.op === 1));
  fx.server.deliver(IDENTIFIED);
  await answerOk(fx, 'StopRecord');
  client.disconnect();
});

test('drop mid-session reconnects and replays queued stop', async () => {
  const fx = makeFactory();
  const events = [];
  const client = newClient(fx, { backoffMs: [5], onEvent: (e) => events.push(e.type) });
  await doHandshake(fx, client.connect());

  fx.server.drop();
  await client.stopRecord(); // offline -> queued
  assert.equal(client.pendingIntent(), 'stopRecord');

  await waitFor(() => (fx.server.count() === 2 ? true : null));
  fx.server.open();
  fx.server.deliver(HELLO);
  await waitFor(() => fx.pairs[1].inbox.find((m) => m.op === 1));
  fx.server.deliver(IDENTIFIED);
  await answerOk(fx, 'StopRecord');

  await waitFor(() => (client.pendingIntent() === null ? true : null));
  assert.ok(events.includes('obs-disconnected'));
  assert.ok(events.includes('obs-reconnected'));
  client.disconnect();
});
