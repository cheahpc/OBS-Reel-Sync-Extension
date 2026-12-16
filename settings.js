// Shared settings store. Storage key: obs-auto-record:v1.

export const STORE_KEY = 'obs-auto-record:v1';

export const DEFAULTS = {
  masterMode: 'AUTO', // AUTO | OFF | DRY_RUN
  pauseMode: 'WAIT_X', // STOP_NOW | WAIT_X | KEEP | PROMPT
  pauseGraceSec: 30,
  endScope: 'CONTINUOUS', // ONE_ONLY | CONTINUOUS
  gapWindowSec: 60,
  maxFileMinutes: 0, // 0 = no limit (owner-confirmed)
  adsMode: 'PAUSE_WITH_BUFFER', // INCLUDE | PAUSE_WITH_BUFFER
  adPauseDelaySec: 2,
  resumeEarlySec: 2,
  promptTimeoutSec: 60,
  triggerStrictness: 'STRICT', // STRICT | LOOSE
  obsUrl: 'ws://localhost:4455',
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
  return { ...DEFAULTS, ...saved };
}

export async function setSettings(patch, store = defaultStore()) {
  await store.set(patch);
  return getSettings(store);
}
