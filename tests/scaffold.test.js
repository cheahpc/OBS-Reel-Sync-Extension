import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const FILES = [
  'manifest.json',
  'background.js',
  'content-watcher.js',
  'rules.js',
  'obs-client.js',
  'settings.js',
  'popup.html',
  'popup.js',
  'options.html',
  'options.js',
  'test-page.html',
  'test-page.js',
];

test('scaffold exists and manifest is MV3', () => {
  for (const f of FILES) assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), f);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url)));
  assert.equal(manifest.manifest_version, 3);
});
