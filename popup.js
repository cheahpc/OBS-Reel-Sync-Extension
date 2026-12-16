import { getSettings, setSettings } from './settings.js';

async function currentHost() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    return new URL(tab?.url ?? '').hostname || '';
  } catch {
    return '';
  }
}

async function refresh() {
  const [settings, status] = await Promise.all([
    getSettings(),
    chrome.runtime.sendMessage({ type: 'OBS-AUTO-STATUS' }).catch(() => null),
  ]);
  document.getElementById('mode').value = settings.masterMode;
  const rec = status?.status?.recording;
  const conn = status?.status?.connected;
  document.getElementById('status').textContent =
    `OBS: ${conn ? 'connected' : 'offline'} · Recording: ${rec ? 'YES' : 'no'} · Mode: ${settings.masterMode}`;
  document.getElementById('dry').hidden = settings.masterMode !== 'DRY_RUN';

  const host = await currentHost();
  const muted = (settings.siteBlocklist ?? []).some((b) => host === b || host.endsWith(`.${b}`));
  document.getElementById('muteBtn').textContent = muted ? 'Unmute this site' : 'Mute this site';
  document.getElementById('muteBtn').disabled = !host;
}

async function main() {
  await refresh();

  document.getElementById('mode').addEventListener('change', async (e) => {
    await setSettings({ masterMode: e.target.value });
    await refresh();
  });

  document.getElementById('testBtn').addEventListener('click', async () => {
    const out = document.getElementById('testResult');
    out.textContent = 'checking…';
    try {
      const res = await chrome.runtime.sendMessage({ type: 'OBS-AUTO-TEST' });
      out.textContent = res?.dry ? 'Dry-run: no OBS call made.'
        : res?.ok ? 'Connected.' : `Failed: ${res?.error ?? 'unknown'}`;
    } catch (e) {
      out.textContent = `Failed: ${e?.message ?? e}`;
    }
  });

  document.getElementById('stopBtn').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'OBS-AUTO-STOP' }).catch(() => {});
    await refresh();
  });

  document.getElementById('muteBtn').addEventListener('click', async () => {
    const host = await currentHost();
    if (!host) return;
    const settings = await getSettings();
    const list = settings.siteBlocklist ?? [];
    const muted = list.some((b) => host === b || host.endsWith(`.${b}`));
    await setSettings({
      siteBlocklist: muted ? list.filter((b) => b !== host) : [...list, host],
    });
    await refresh();
  });

  document.getElementById('settingsBtn').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });
  document.getElementById('testPageBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('test-page.html') });
  });
}

main();
