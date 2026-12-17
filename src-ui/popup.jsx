import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import {createRoot} from 'react-dom/client';
import {useCallback, useEffect, useState} from 'react';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Text} from '@astryxdesign/core/Text';
import {Badge} from '@astryxdesign/core/Badge';
import {Button} from '@astryxdesign/core/Button';
import {Divider} from '@astryxdesign/core/Divider';
import {getSettings, setSettings} from '../settings.js';
import {
  SETTINGS_STORE, send, currentHost, openOptionsPage, openTestPage,
} from './ext.js';
import ThemeProvider from './ThemeProvider.jsx';

function Popup() {
  const [settings, setSettingsState] = useState(null);
  const [status, setStatus] = useState(null);
  const [host, setHost] = useState('');
  const [muted, setMuted] = useState(false);
  const [testResult, setTestResult] = useState('');
  const [oneOnlyFired, setOneOnlyFired] = useState(false);
  const [adopted, setAdopted] = useState(false);
  const [sessionArmed, setSessionArmed] = useState(false);

  const refresh = useCallback(async () => {
    const [nextSettings, nextStatus, nextHost] = await Promise.all([
      getSettings(SETTINGS_STORE),
      send('OBS-AUTO-STATUS'),
      currentHost(),
    ]);
    setSettingsState(nextSettings);
    setStatus(nextStatus?.status ?? null);
    setAdopted(!!nextStatus?.adopted);
    setSessionArmed(!!nextStatus?.sessionArmed);
    setOneOnlyFired(!!nextStatus?.oneOnlyFired);
    setHost(nextHost);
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

  return (
    <VStack gap={3} padding={3}>
      <HStack gap={2} vAlign="center" wrap="wrap">
        <Text type="label" as="h1">OBS Auto Record</Text>
        {dryRun && <Badge variant="warning" label="Dry-run — OBS untouched" />}
      </HStack>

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
          variant={adopted ? 'info' : sessionArmed ? 'success' : 'neutral'}
          label={adopted ? 'Hooked to OBS recording' : sessionArmed ? 'Session armed' : 'Ready — play to start recording'}
        />
      </HStack>

      <VStack gap={1}>
        <HStack gap={2} wrap="wrap">
          <Button label="Test connection" size="sm" clickAction={testConnection} />
          <Button
            label="Stop recording"
            size="sm"
            variant={recording ? 'destructive' : 'secondary'}
            isDisabled={!recording}
            onClick={stopRecording}
          />
          <Button label="Refresh page scan" size="sm" onClick={rescanPage} />
        </HStack>
        <div role="status" aria-live="polite">
          {testResult && <Text type="supporting">{testResult}</Text>}
        </div>
      </VStack>

      <HStack gap={2} wrap="wrap">
        <Button
          label={muted ? 'Unmute this site' : 'Mute this site'}
          size="sm"
          isDisabled={!host}
          onClick={toggleMute}
        />
      </HStack>
      {host && (
        <Text type="supporting" size="xsm">
          {muted ? `${host} is muted` : `Automation watches ${host}`}
        </Text>
      )}

      <HStack gap={2} wrap="wrap">
        <Button
          label="Reset one-video gate"
          size="sm"
          isDisabled={!oneOnlyFired}
          onClick={async () => { await send('OBS-AUTO-REARM'); await refresh(); }}
        />
      </HStack>

      <Divider />
      <HStack gap={2} wrap="wrap">
        <Button label="Settings" size="sm" variant="primary" onClick={openOptionsPage} />
        <Button label="Test page" size="sm" onClick={openTestPage} />
      </HStack>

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
