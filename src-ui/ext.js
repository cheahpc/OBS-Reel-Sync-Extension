// Extension API access shared by popup/options entries.
// Outside an extension (vite preview) falls back to localStorage + mocks
// so the pages render for visual QA.
import {STORE_KEY} from '../settings.js';

export const HAS_CHROME =
  typeof chrome !== 'undefined' && !!chrome.storage?.local && !!chrome.runtime?.id;

// settings.js-compatible store backed by localStorage (preview only).
const memoryStore = {
  get: async () => {
    try {
      return JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
    } catch {
      return {};
    }
  },
  set: async (next) => {
    localStorage.setItem(STORE_KEY, JSON.stringify(next));
  },
};

// Pass undefined in extension so settings.js uses its chrome store.
export const SETTINGS_STORE = HAS_CHROME ? undefined : memoryStore;

export async function send(type) {
  if (!HAS_CHROME) {
    // Preview mock: report a healthy, recording OBS so states are visible.
    if (type === 'OBS-AUTO-STATUS') {
      return {status: {connected: true, recording: true}};
    }
    if (type === 'OBS-AUTO-TEST') return {ok: true};
    return null;
  }
  try {
    return await chrome.runtime.sendMessage({type});
  } catch {
    return null;
  }
}

export async function currentHost() {
  if (!HAS_CHROME) return 'preview.example.com';
  try {
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    return new URL(tab?.url ?? '').hostname || '';
  } catch {
    return '';
  }
}

export async function currentTabId() {
  if (!HAS_CHROME) return null; // preview: no real tab, hooks list stays empty
  try {
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    return tab?.id ?? null;
  } catch {
    return null;
  }
}

export function openOptionsPage() {
  if (HAS_CHROME) chrome.runtime.openOptionsPage();
}

export function openTestPage() {
  if (HAS_CHROME) {
    chrome.tabs.create({url: chrome.runtime.getURL('test-page.html')});
  }
}
