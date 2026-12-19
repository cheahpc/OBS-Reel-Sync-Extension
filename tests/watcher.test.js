import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../content-watcher.js');
const { classifyVideo, parseAdRemaining, gateEvent, endReached, effDuration, loopWrapped, isStallPause, promptAnswerMsg, holdCancelMsg } = globalThis.ObsAutoWatcher;

test('gate: PLAY only when recordable; PAUSE/ENDED dropped for never-recordable elements', () => {
  assert.equal(gateEvent('PLAY', false, 'recordable'), true);
  assert.equal(gateEvent('PLAY', false, 'ignored:muted-autoplay'), false);
  assert.equal(gateEvent('PAUSE', false, 'ignored:muted-autoplay'), false);
  assert.equal(gateEvent('ENDED', false, 'ignored:tiny'), false);
  assert.equal(gateEvent('PAUSE', true, 'ignored:tiny'), true); // watched, now tiny (PIP shrink)
  assert.equal(gateEvent('ENDED', true, 'recordable'), true);
});

const STRICT = { minDurationSec: 30 };

test('preview storm never triggers', () => {
  assert.equal(
    classifyVideo({ muted: true, autoplay: true, width: 160, duration: 8 }, STRICT),
    'ignored:muted-autoplay',
  );
  assert.equal(
    classifyVideo({ muted: true, autoplay: true, width: 640, duration: 240 }, STRICT),
    'ignored:muted-autoplay',
  );
});

test('tiny players and short clips are ignored by the minimum-length rule', () => {
  assert.equal(
    classifyVideo({ muted: false, width: 120, duration: 240 }, STRICT),
    'ignored:tiny',
  );
  assert.equal(
    classifyVideo({ muted: false, width: 640, duration: 12 }, STRICT),
    'ignored:short',
  );
});

test('endReached: paused-at-end and native ended count, mid-video pause does not', () => {
  assert.equal(endReached({ duration: 2161, currentTime: 2160.5, paused: true, ended: false }), true);
  assert.equal(endReached({ duration: 2161, currentTime: 2161, paused: true, ended: true }), true);
  assert.equal(endReached({ duration: 2161, currentTime: 2160.5, paused: false, ended: false }), false);
  assert.equal(endReached({ duration: 2161, currentTime: 100, paused: true, ended: false }), false);
  assert.equal(endReached({ duration: Infinity, currentTime: 50, paused: true, ended: false }), false);
  assert.equal(endReached({ duration: NaN, currentTime: 50, paused: true, ended: false }), false);
  // Seek-to-end race: playback reached the last 2s, player reset playhead.
  assert.equal(endReached({ duration: 2161, currentTime: 0, paused: true, ended: false }, 2160), true);
  assert.equal(endReached({ duration: 2161, currentTime: 2159.5, paused: false, ended: false }, 2160), false); // still playing into the end: wait for stop/jump
  assert.equal(endReached({ duration: 2161, currentTime: 2160, paused: true, ended: false }, 2160), true);
  // Ordinary seek-back mid-video is not an end.
  assert.equal(endReached({ duration: 2161, currentTime: 50, paused: true, ended: false }, 100), false);
});

test('isStallPause: stalled/seeking with readyState < 3 is a stall, real pause is not', () => {
  assert.equal(isStallPause({ readyState: 2, seeking: false }, { stalled: true }), true);
  assert.equal(isStallPause({ readyState: 1, seeking: true }, {}), true);
  assert.equal(isStallPause({ readyState: 0, seeking: false }, true), true); // boolean entry form
  assert.equal(isStallPause({ readyState: 4, seeking: false }, { stalled: true }), false); // buffered: user pause
  assert.equal(isStallPause({ readyState: 3, seeking: true }, { stalled: true }), false); // HAVE_FUTURE_DATA
  assert.equal(isStallPause({ readyState: 2, seeking: false }, { stalled: false }), false); // low data, no stall seen
  assert.equal(isStallPause({ seeking: true }, { stalled: true }), false); // unknown readyState: not gated
  assert.equal(isStallPause(null, { stalled: true }), false);
});

test('effDuration falls back to seekable/buffered end when duration is Infinity', () => {
  const seekable = { length: 1, end: () => 60 };
  assert.equal(effDuration({ duration: 42 }), 42);
  assert.equal(effDuration({ duration: Infinity, seekable }), 60);
  assert.equal(effDuration({ duration: Infinity, buffered: seekable }), 60);
  assert.ok(Number.isNaN(effDuration({ duration: Infinity })));
  assert.ok(Number.isNaN(effDuration({ duration: NaN })));
});

test('endReached works on seekable duration (Infinity-duration shorts)', () => {
  const seekable = { length: 1, end: () => 60 };
  assert.equal(endReached({ duration: Infinity, seekable, currentTime: 59.5, paused: true, ended: false }), true);
  assert.equal(endReached({ duration: Infinity, seekable, currentTime: 0.2, paused: false, ended: false }, 59), true);
  assert.equal(endReached({ duration: Infinity, seekable, currentTime: 30, paused: true, ended: false }, 30), false);
});

test('loopWrapped detects loop-attribute wraps, not user seek-backs', () => {
  assert.equal(loopWrapped(59.5, { loop: true, paused: false, currentTime: 0.2 }), true);
  assert.equal(loopWrapped(59.5, { loop: false, paused: false, currentTime: 0.2 }), false);
  assert.equal(loopWrapped(59.5, { loop: true, paused: true, currentTime: 0.2 }), false);
  assert.equal(loopWrapped(3, { loop: true, paused: false, currentTime: 0.2 }), false);
});

test('ad countdown text parses to seconds left', () => {
  assert.equal(parseAdRemaining('0:05'), 5);
  assert.equal(parseAdRemaining('1:02'), 62);
  assert.equal(parseAdRemaining(''), null);
  assert.equal(parseAdRemaining(null), null);
});

test('prompt answer messages: keep/stop only, anything else null', () => {
  assert.deepEqual(promptAnswerMsg('keep'), { type: 'OBS-AUTO-PROMPT-ANSWER', answer: 'keep' });
  assert.deepEqual(promptAnswerMsg('stop'), { type: 'OBS-AUTO-PROMPT-ANSWER', answer: 'stop' });
  assert.equal(promptAnswerMsg('bogus'), null);
  assert.equal(promptAnswerMsg(undefined), null);
  assert.equal(promptAnswerMsg(null), null);
});

test('hold cancel messages: HOLD_CANCEL per video, empty id is null', () => {
  assert.deepEqual(holdCancelMsg('v3'), { type: 'OBS-AUTO', event: 'HOLD_CANCEL', videoId: 'v3' });
  assert.equal(holdCancelMsg(''), null);
  assert.equal(holdCancelMsg(undefined), null);
});

test('real videos are recordable; muted-autoplay previews stay ignored at any length', () => {
  assert.equal(
    classifyVideo({ muted: false, width: 640, duration: 240 }, STRICT),
    'recordable',
  );
  assert.equal(
    classifyVideo({ muted: true, autoplay: true, width: 640, duration: 240 }, { minDurationSec: 30 }),
    'ignored:muted-autoplay',
  );
  assert.equal(
    classifyVideo({ muted: false, width: 640, duration: 12 }, { minDurationSec: 0 }),
    'recordable',
  );
});
