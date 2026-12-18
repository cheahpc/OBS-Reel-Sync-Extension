// Shared settings store. Storage key: obs-auto-record:v1.

export const STORE_KEY = 'obs-auto-record:v1';

export const DEFAULTS = {
  enabled: true, // master toggle; false drops OBS-AUTO events and dulls the icon
  dryRun: false, // rehearsal only, toggled in the settings page
  pauseMode: 'WAIT_X', // STOP_NOW | WAIT_X | KEEP | PROMPT
  pauseGraceSec: 30,
  endScope: 'TIMER', // ONE_ONLY | SPLIT_EACH | TIMER
  gapWindowSec: 60, // deprecated; kept for storage compat, unused by rules
  maxFileMinutes: 0, // TIMER split interval; 0 = no split
  oneOnlyLoops: 0, // ONE_ONLY: repeats allowed after first end before cutoff
  oneOnlyBufferSec: 0, // ONE_ONLY: seconds between final end and cutoff
  adsMode: 'PAUSE_WITH_BUFFER', // INCLUDE | PAUSE_WITH_BUFFER
  adPauseDelaySec: 2,
  resumeEarlySec: 2,
  promptTimeoutSec: 60,
  triggerStrictness: 'STRICT', // STRICT | LOOSE
  obsUrl: 'ws://127.0.0.1:4455',
  obsPassword: '',
  minClipSec: 30,
  oneOnlyRearmMin: 5,
  siteBlocklist: [],
};

function chromeStore() {
  return {
    get: async () => (await chrome.storage.local.get(STORE_KEY))[STORE_KEY] ?? {},
    set: async (patch) => {
      const cur = (await chrome.storage.local.get(STORE_KEY))[STORE_KEY] ?? {};
      const next = { ...cur, ...patch };
      await chrome.storage.local.set({ [STORE_KEY]: next });
    },
  };
}

function defaultStore() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) return chromeStore();
  throw new Error('settings: no store — pass an explicit store (tests) or run as extension');
}

export async function getSettings(store = defaultStore()) {
  const saved = await store.get();
  const merged = { ...DEFAULTS, ...saved };
  // Legacy migration: DRY_RUN used to be a master mode; it is now the
  // settings-page-only dryRun toggle. Any other saved masterMode is gone.
  if (merged.masterMode === 'DRY_RUN' && saved.dryRun == null) merged.dryRun = true;
  delete merged.masterMode;
  // Legacy migration: CONTINUOUS (gap-window scope) is now TIMER.
  if (merged.endScope === 'CONTINUOUS') merged.endScope = 'TIMER';
  return merged;
}

export async function setSettings(patch, store = defaultStore()) {
  await store.set(patch);
  return getSettings(store);
}
