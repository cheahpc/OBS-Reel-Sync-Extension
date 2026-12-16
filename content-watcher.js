// TODO(Task 3): video detection, STRICT filter, OBS-AUTO messages.
(function () {
  'use strict';
  function init() {
    // Watches <video> elements and reports PLAY/PAUSE/ENDED/AD_* to background.
  }
  globalThis.ObsAutoWatcher = { init };
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) init();
})();
