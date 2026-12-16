import { getSettings, setSettings } from './settings.js';

// [key, label, control] — control: select:options | number | text
const SCHEMA = [
  ['Master mode', [
    ['masterMode', 'Mode', ['select', ['AUTO', 'OFF', 'DRY_RUN']]],
  ]],
  ['When you pause mid-video', [
    ['pauseMode', 'Behavior', ['select', ['STOP_NOW', 'WAIT_X', 'KEEP', 'PROMPT']]],
    ['pauseGraceSec', 'Wait seconds (WAIT_X)', ['number']],
    ['promptTimeoutSec', 'Prompt auto-Keep seconds', ['number']],
  ]],
  ['Playlist / autoplay', [
    ['endScope', 'Scope', ['select', ['ONE_ONLY', 'CONTINUOUS']]],
    ['gapWindowSec', 'Gap window seconds', ['number']],
    ['maxFileMinutes', 'Max file minutes (0 = no limit)', ['number']],
    ['oneOnlyRearmMin', 'ONE_ONLY re-arm minutes', ['number']],
  ]],
  ['Ads', [
    ['adsMode', 'Behavior (pause falls back to stop/start split if this OBS lacks pause support)', ['select', ['INCLUDE', 'PAUSE_WITH_BUFFER']]],
    ['adPauseDelaySec', 'Pause delay seconds', ['number']],
    ['resumeEarlySec', 'Resume early seconds', ['number']],
  ]],
  ['Trigger filter', [
    ['triggerStrictness', 'Strictness', ['select', ['STRICT', 'LOOSE']]],
    ['minClipSec', 'Min clip seconds (STRICT)', ['number']],
  ]],
  ['OBS connection', [
    ['obsUrl', 'WebSocket URL', ['text']],
    ['obsPassword', 'Password', ['text']],
  ]],
  ['Sites', [
    ['siteBlocklist', 'Blocked sites (comma separated)', ['text']],
  ]],
];

async function main() {
  const settings = await getSettings();
  const form = document.getElementById('form');
  const status = document.getElementById('status');

  async function save(key, value) {
    await setSettings({ [key]: value });
    status.textContent = 'Saved.';
    setTimeout(() => { status.textContent = ''; }, 1500);
  }

  for (const [group, rows] of SCHEMA) {
    const fs = document.createElement('fieldset');
    fs.appendChild(Object.assign(document.createElement('legend'), { textContent: group }));
    for (const [key, label, [kind, opts]] of rows) {
      const lab = document.createElement('label');
      lab.textContent = `${label}: `;
      let input;
      if (kind === 'select') {
        input = document.createElement('select');
        for (const o of opts) input.appendChild(Object.assign(document.createElement('option'), { value: o, textContent: o }));
        input.value = settings[key];
        input.addEventListener('change', () => save(key, input.value));
      } else {
        input = document.createElement('input');
        input.type = kind === 'number' ? 'number' : 'text';
        input.value = key === 'siteBlocklist' ? (settings[key] ?? []).join(', ') : (settings[key] ?? '');
        input.addEventListener('change', () => {
          let v = input.value;
          if (kind === 'number') v = Number(v);
          if (key === 'siteBlocklist') v = v.split(',').map((s) => s.trim()).filter(Boolean);
          save(key, v);
        });
      }
      lab.appendChild(input);
      fs.appendChild(lab);
    }
    form.appendChild(fs);
  }

  document.getElementById('testBtn').addEventListener('click', async () => {
    const out = document.getElementById('testResult');
    out.textContent = 'checking…';
    try {
      const res = await chrome.runtime.sendMessage({ type: 'OBS-AUTO-TEST' });
      out.textContent = res?.ok ? 'Connected.' : `Failed: ${res?.error ?? 'unknown'}`;
    } catch (e) {
      out.textContent = `Failed: ${e?.message ?? e}`;
    }
  });
}

main();
