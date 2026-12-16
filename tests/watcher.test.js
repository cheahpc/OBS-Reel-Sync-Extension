import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../content-watcher.js');
const { classifyVideo, parseAdRemaining } = globalThis.ObsAutoWatcher;

const STRICT = { triggerStrictness: 'STRICT', minClipSec: 30 };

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

test('tiny players and short clips are ignored under STRICT', () => {
  assert.equal(
    classifyVideo({ muted: false, width: 120, duration: 240 }, STRICT),
    'ignored:tiny',
  );
  assert.equal(
    classifyVideo({ muted: false, width: 640, duration: 12 }, STRICT),
    'ignored:short',
  );
});

test('ad countdown text parses to seconds left', () => {
  assert.equal(parseAdRemaining('0:05'), 5);
  assert.equal(parseAdRemaining('1:02'), 62);
  assert.equal(parseAdRemaining(''), null);
  assert.equal(parseAdRemaining(null), null);
});

test('real videos are recordable, loose mode records everything', () => {
  assert.equal(
    classifyVideo({ muted: false, width: 640, duration: 240 }, STRICT),
    'recordable',
  );
  assert.equal(
    classifyVideo({ muted: true, autoplay: true, width: 160, duration: 8 }, { triggerStrictness: 'LOOSE', minClipSec: 30 }),
    'recordable',
  );
});
