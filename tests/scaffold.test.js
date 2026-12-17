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
  'src-ui/popup.jsx',
  'options.html',
  'src-ui/options.jsx',
  'test-page.html',
  'test-page.js',
];

test('scaffold exists and manifest is MV3', () => {
  for (const f of FILES) assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), f);
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url)));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('scripting')); // rescan re-injection after extension reload
});
