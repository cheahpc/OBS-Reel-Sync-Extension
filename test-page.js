// Mockup test page driver (classic script; also importable in node for pure logic).
(function () {
  'use strict';

  var TEST_WINDOW_SEC = 240; // about 4 minutes
  var SAMPLES = [
    // MDN first: reliably reachable; the Google bucket can be blocked by
    // network filters / Brave Shields, which silently dead-ends playback.
    'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
    'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
    'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4',
    'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4',
  ];

  function effectiveEnd(duration) {
    var d = Number(duration);
    if (!Number.isFinite(d) || d <= 0) return TEST_WINDOW_SEC;
    return Math.min(d, TEST_WINDOW_SEC);
  }

  function pickSample(urls, rand) {
    var r = (rand || Math.random)();
    return urls[Math.min(urls.length - 1, Math.floor(r * urls.length))];
  }

  globalThis.ObsAutoTest = {
    TEST_WINDOW_SEC: TEST_WINDOW_SEC,
    SAMPLES: SAMPLES,
    effectiveEnd: effectiveEnd,
    pickSample: pickSample,
  };

  if (typeof document === 'undefined') return; // node --test stops here

  var capFired = false;
  var sampleIdx = 0;
  var statusTimer = 0;

  function evlog(msg) {
    var el = document.getElementById('evlog');
    if (el) el.textContent = `${new Date().toLocaleTimeString()} ${msg}\n${el.textContent}`;
  }

  // Extension page: chrome.runtime is available directly (no content watcher relay).
  function sendBg(msg) {
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      try { chrome.runtime.sendMessage(msg); } catch (e) { /* context gone; ignore */ }
    }
  }

  function bglogRender(payload) {
    var el = document.getElementById('bglog');
    if (!el) return;
    if (!payload) {
      el.textContent = '(no automation status — is the extension loaded with background running?)';
      return;
    }
    var lines = [
      `mode=${payload.mode} phase=${payload.phase} owned=${payload.owned} foreign=${payload.foreign}`,
      `obs=${JSON.stringify(payload.status)}`,
      '--- automation decisions (newest last) ---',
    ];
    (payload.dryLog || []).forEach((e) => lines.push(`${new Date(e.ts).toLocaleTimeString()} ${e.event} -> ${e.decision}`));
    el.textContent = lines.join('\n');
  }

  function requestStatus() {
    // Extension pages can call the background directly; the postMessage
    // relay needs the content watcher, which never runs on this page.
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      try {
        chrome.runtime.sendMessage({ type: 'OBS-AUTO-STATUS' }, (res) => bglogRender(res || null));
        return;
      } catch (e) { /* fall through to relay */ }
    }
    window.postMessage({ type: 'OBS-AUTO-PAGE', action: 'STATUS' }, '*');
  }

  function boot() {
    var video = document.getElementById('v');
    var overlay = document.getElementById('playOverlay');
    sampleIdx = Math.floor(Math.random() * SAMPLES.length);
    video.src = SAMPLES[sampleIdx];
    video.preload = 'auto';

    overlay.querySelector('button').addEventListener('click', () => {
      overlay.hidden = true;
      const p = video.play();
      if (p && p.catch) p.catch((e) => evlog(`play failed: ${e && e.name} ${e && e.message} — try Next sample`));
      evlog('play pressed: arming test');
    });
    video.addEventListener('error', () => {
      const err = video.error;
      evlog(`video error (code ${err ? err.code : '?'}): ${err ? err.message : 'failed to load'} — try Next sample`);
    });

    ['play', 'pause', 'ended'].forEach((name) => {
      video.addEventListener(name, () => {
        evlog(`${name} t=${video.currentTime.toFixed(1)}s / ${Number(video.duration).toFixed(0)}s`);
        sendBg({ type: 'OBS-AUTO', event: name.toUpperCase(), videoId: 'test-player' });
      });
    });

    video.addEventListener('timeupdate', () => {
      if (!capFired && video.currentTime >= TEST_WINDOW_SEC) {
        capFired = true;
        video.pause();
        evlog('cap: synthetic ENDED @4:00 (simulated true end for long videos)');
        video.dispatchEvent(new Event('ended'));
      }
    });

    document.getElementById('adBtn').addEventListener('click', () => {
      if (document.querySelector('.ad-showing')) return;
      var remaining = 5;
      var box = document.createElement('div');
      box.className = 'ad-showing';
      var label = document.createElement('span');
      label.className = 'ytp-ad-duration-remaining';
      box.appendChild(document.createTextNode('Simulated ad '));
      box.appendChild(label);
      document.getElementById('adSlot').appendChild(box);
      evlog('simulate ad: .ad-showing inserted (5s)');
      sendBg({ type: 'OBS-AUTO', event: 'AD_START', videoId: 'test-player' });
      var timer = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          clearInterval(timer);
          box.remove();
          evlog('simulate ad: ended');
          sendBg({ type: 'OBS-AUTO', event: 'AD_END', videoId: 'test-player' });
          return;
        }
        label.textContent = `0:0${remaining}`;
        sendBg({ type: 'OBS-AUTO', event: 'AD_TICK', videoId: 'test-player', remainingSec: remaining });
      }, 1000);
      label.textContent = '0:05';
    });

    document.getElementById('nextBtn').addEventListener('click', () => {
      sampleIdx = (sampleIdx + 1) % SAMPLES.length;
      capFired = false;
      video.src = SAMPLES[sampleIdx];
      const p = video.play();
      if (p && p.catch) p.catch((e) => evlog(`play failed: ${e && e.name} ${e && e.message} — try Next sample`));
      evlog(`next: ${SAMPLES[sampleIdx]}`);
    });

    document.getElementById('resetBtn').addEventListener('click', () => {
      capFired = false;
      window.postMessage({ type: 'OBS-AUTO-PAGE', action: 'REARM' }, '*');
      sendBg({ type: 'OBS-AUTO-REARM' });
      evlog('reset: re-arm requested');
    });

    document.getElementById('endBtn').addEventListener('click', () => {
      video.pause();
      evlog('simulate end: synthetic ENDED dispatched');
      video.dispatchEvent(new Event('ended'));
    });

    window.addEventListener('message', (e) => {
      if (e.source !== window || !e.data || e.data.type !== 'OBS-AUTO-PAGE-STATUS') return;
      bglogRender(e.data.payload);
    });

    statusTimer = setInterval(requestStatus, 2000);
    requestStatus();
    window.addEventListener('pagehide', () => clearInterval(statusTimer));
    void statusTimer;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
