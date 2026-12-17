// Theme slug persistence. Extension: chrome.storage.local.
// Preview (no chrome APIs): localStorage.
const KEY = 'obs-auto-record:theme';
const HAS_CHROME = typeof chrome !== 'undefined' && !!chrome.storage?.local;

export async function getThemeSlug(fallback) {
  try {
    if (HAS_CHROME) {
      const got = (await chrome.storage.local.get(KEY))[KEY];
      return got ?? fallback;
    }
    return localStorage.getItem(KEY) ?? fallback;
  } catch {
    return fallback;
  }
}

export async function setThemeSlug(slug) {
  try {
    if (HAS_CHROME) {
      await chrome.storage.local.set({[KEY]: slug});
    } else {
      localStorage.setItem(KEY, slug);
    }
  } catch {
    // storage unavailable: theme applies for this view only
  }
}
