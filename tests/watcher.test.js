import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../content-watcher.js');
const { classifyVideo } = globalThis.ObsAutoWatcher;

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
