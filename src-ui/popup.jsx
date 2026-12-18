import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import {createRoot} from 'react-dom/client';
import {useCallback, useEffect, useState} from 'react';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Text} from '@astryxdesign/core/Text';
import {Badge} from '@astryxdesign/core/Badge';
import {Button} from '@astryxdesign/core/Button';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Switch} from '@astryxdesign/core/Switch';
import {Divider} from '@astryxdesign/core/Divider';
import {getSettings, setSettings} from '../settings.js';
import {
  SETTINGS_STORE, HAS_CHROME, send, currentHost, currentTabId,
  openOptionsPage, openTestPage,
} from './ext.js';
import ThemeProvider from './ThemeProvider.jsx';

const LOGO_SRC = HAS_CHROME ? chrome.runtime.getURL('icons/logo.png') : null;

function Popup() {
  const [settings, setSettingsState] = useState(null);
  const [status, setStatus] = useState(null);
  const [host, setHost] = useState('');
  const [tabId, setTabId] = useState(null);
  const [playingTabs, setPlayingTabs] = useState({});
  const [muted, setMuted] = useState(false);
  const [testResult, setTestResult] = useState('');
  const [oneOnlyFired, setOneOnlyFired] = useState(false);
  const [adopted, setAdopted] = useState(false);
  const [sessionArmed, setSessionArmed] = useState(false);

  const refresh = useCallback(async () => {
    const [nextSettings, nextStatus, nextHost, nextTabId] = await Promise.all([
      getSettings(SETTINGS_STORE),
      send('OBS-AUTO-STATUS'),
      currentHost(),
      currentTabId(),
    ]);
    setSettingsState(nextSettings);
    setStatus(nextStatus?.status ?? null);
    setAdopted(!!nextStatus?.adopted);
    setSessionArmed(!!nextStatus?.sessionArmed);
    setOneOnlyFired(!!nextStatus?.oneOnlyFired);
    // playingTabs lands with the background rebrand: flat on the STATUS
    // response (next to adopted/sessionArmed), maybe nested under status.
    const tabs = nextStatus?.playingTabs ?? nextStatus?.status?.playingTabs;
    setPlayingTabs(tabs && typeof tabs === 'object' && !Array.isArray(tabs) ? tabs : {});
    setHost(nextHost);
    setTabId(nextTabId ?? null);
    setMuted(
      (nextSettings.siteBlocklist ?? []).some(
        (b) => nextHost === b || nextHost.endsWith(`.${b}`),
      ),
    );
  }, []);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 3000); // keep badges live while popup stays open
    return () => clearInterval(id);
  }, [refresh]);

  if (!settings) return null;

  const connected = !!status?.connected;
  const recording = !!status?.recording;
  const dryRun = settings.dryRun === true;
  // settings.enabled defaults true until DEFAULTS gains it (parallel rebrand).
  const enabled = settings.enabled !== false;
  // Offline locks every action except Test connection + Settings (the way
  // back in). Dry-run never connects, so it stays unlocked as a rehearsal.
  const offline = !connected && !dryRun;
  const locked = (offline || !enabled) && !dryRun;

  const playingVideos = tabId == null
    ? []
    : Object.keys(playingTabs)
      .filter((k) => k.startsWith(`${tabId}|`))
      .map((k) => k.slice(String(tabId).length + 1))
      .filter(Boolean);

  async function testConnection() {
    setTestResult('Checking…');
    const res = await send('OBS-AUTO-TEST');
    setTestResult(
      res?.dry
        ? 'Dry-run: no OBS call made.'
        : res?.ok
          ? 'Connected.'
          : `Failed: ${res?.error ?? 'unknown'}`,
    );
    await refresh(); // badges read STATUS snapshot; re-fetch after testing
  }

  async function stopRecording() {
    await send('OBS-AUTO-STOP');
    await refresh();
  }

  async function rescanPage() {
    await send('OBS-AUTO-RESCAN');
    await send('OBS-AUTO-TEST');
    await refresh();
  }

  async function toggleMute() {
    if (!host) return;
    const list = settings.siteBlocklist ?? [];
    await setSettings(
      {siteBlocklist: muted ? list.filter((b) => b !== host) : [...list, host]},
      SETTINGS_STORE,
    );
    await refresh();
  }

  async function toggleEnabled(nextEnabled) {
    await setSettings({enabled: nextEnabled}, SETTINGS_STORE);
    await refresh();
  }

  return (
    <VStack gap={3} padding={3}>
      <HStack gap={2} vAlign="center" hAlign="between">
        <HStack gap={2} vAlign="center">
          {LOGO_SRC && <img src={LOGO_SRC} alt="" width={28} height={28} />}
          <Text type="label" as="h1">OBS Reel Sync</Text>
          {dryRun && <Badge variant="warning" label="Dry-run — OBS untouched" />}
        </HStack>
        <IconButton
          label="Settings"
          icon={(
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M11 10.27 7 3.34" />
              <path d="m11 13.73-4 6.93" />
              <path d="M12 22v-2" />
              <path d="M12 2v2" />
              <path d="M14 12h8" />
              <path d="m17 20.66-1-1.73" />
              <path d="m17 3.34-1 1.73" />
              <path d="M2 12h2" />
              <path d="m20.66 17-1.73-1" />
              <path d="m20.66 7-1.73 1" />
              <path d="m3.34 17 1.73-1" />
              <path d="m3.34 7 1.73 1" />
              <circle cx="12" cy="12" r="2" />
              <circle cx="12" cy="12" r="8" />
            </svg>
          )}
          variant="ghost"
          size="sm"
          onClick={openOptionsPage}
        />
      </HStack>

      <VStack gap={1}>
        <Switch
          label="Extension enabled"
          value={enabled}
          onChange={(checked) => { void toggleEnabled(checked); }}
        />
        {!enabled && (
          <Text type="supporting" size="xsm">
            Extension disabled — automation is off. Toggle on to resume.
          </Text>
        )}
      </VStack>

      <HStack gap={2} wrap="wrap">
        <Badge
          variant={connected ? 'success' : 'error'}
          label={connected ? 'OBS connected' : 'OBS offline'}
        />
        <Badge
          variant={recording ? 'info' : 'neutral'}
          label={recording ? 'Recording' : 'Not recording'}
        />
        <Badge
          variant={!enabled || offline ? 'neutral' : adopted ? 'info' : sessionArmed ? 'success' : 'neutral'}
          label={!enabled ? 'Automation disabled' : offline ? 'Automation paused — OBS offline' : adopted ? 'Hooked to OBS recording' : sessionArmed ? 'Session armed' : 'Ready — play to start recording'}
        />
      </HStack>

      <VStack gap={1}>
        <HStack gap={2} wrap="wrap">
          <Button label="Test connection" size="sm" clickAction={testConnection} />
          <Button
            label="Stop recording"
            size="sm"
            variant={recording ? 'destructive' : 'secondary'}
            isDisabled={!recording || locked}
            onClick={stopRecording}
          />
          <Button label="Refresh page scan" size="sm" isDisabled={locked} onClick={rescanPage} />
        </HStack>
        <div role="status" aria-live="polite">
          {testResult && <Text type="supporting">{testResult}</Text>}
        </div>
      </VStack>

      <Divider />

      <VStack gap={1}>
        <Text type="label">On this page</Text>
        {playingVideos.length > 0 ? (
          playingVideos.map((videoId) => (
            <Text key={videoId} type="supporting">{videoId}</Text>
          ))
        ) : (
          <Text type="supporting" size="xsm">No playing video detected on this page.</Text>
        )}
        <HStack gap={2} wrap="wrap">
          <Button
            label={muted ? 'Unmute this site' : 'Mute this site'}
            size="sm"
            isDisabled={!host || locked}
            onClick={toggleMute}
          />
        </HStack>
        {host && (
          <Text type="supporting" size="xsm">
            {muted ? `${host} is muted` : `Automation watches ${host}`}
          </Text>
        )}
      </VStack>

      <HStack gap={2} wrap="wrap">
        <Button
          label="Reset one-video gate"
          size="sm"
          isDisabled={!oneOnlyFired || locked}
          onClick={async () => { await send('OBS-AUTO-REARM'); await refresh(); }}
        />
        <Button label="Test page" size="sm" isDisabled={locked} onClick={openTestPage} />
      </HStack>

      {offline && enabled && (
        <Text type="supporting" size="xsm">
          OBS is offline — controls are disabled until it reconnects. Use Test connection
          or Settings → Connection to reconnect.
        </Text>
      )}

      <Text type="supporting" size="xsm">
        No file limit: a forgotten live tab records until you stop it. This popup always
        shows recording state.
      </Text>
    </VStack>
  );
}

createRoot(document.getElementById('root')).render(
  <ThemeProvider>
    <Popup />
  </ThemeProvider>,
);
