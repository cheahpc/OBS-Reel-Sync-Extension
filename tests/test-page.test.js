import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../test-page.js');
const { TEST_WINDOW_SEC, effectiveEnd, pickSample } = globalThis.ObsAutoTest;

test('test window is about 4 minutes and caps long videos', () => {
  assert.equal(TEST_WINDOW_SEC, 240);
  assert.equal(effectiveEnd(596), 240);
  assert.equal(effectiveEnd(15), 15);
  assert.equal(effectiveEnd(NaN), 240);
});

test('sample pick is random per load and deterministic with injected rand', () => {
  const urls = ['a.mp4', 'b.mp4', 'c.mp4'];
  assert.equal(pickSample(urls, () => 0), 'a.mp4');
  assert.equal(pickSample(urls, () => 0.999), 'c.mp4');
});
