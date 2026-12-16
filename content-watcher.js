// Watches <video> playback and reports OBS-AUTO events to background.
// Classic script (manifest content scripts take no type:module).
(function () {
  'use strict';

  var MIN_VISIBLE_W = 200;

  // Pure filter. el: {muted, autoplay, videoWidth|clientWidth|width, duration}.
  function classifyVideo(el, settings) {
    var s = settings || { triggerStrictness: 'STRICT', minClipSec: 30 };
    if (s.triggerStrictness !== 'STRICT') return 'recordable';
    if (el.muted && el.autoplay) return 'ignored:muted-autoplay';
    var w = el.videoWidth || el.clientWidth || el.width || 0;
    if (w && w < MIN_VISIBLE_W) return 'ignored:tiny';
    var d = el.duration;
    if (Number.isFinite(d) && d < (s.minClipSec == null ? 30 : s.minClipSec)) return 'ignored:short';
    return 'recordable';
  }

  function snapshot(video, id) {
    return {
      type: 'OBS-AUTO',
      videoId: id,
      currentTime: video.currentTime || 0,
      duration: video.duration,
      audible: !video.muted && video.volume > 0,
      width: video.videoWidth || video.clientWidth || 0,
    };
  }

  function send(msg) {
    try {
      chrome.runtime.sendMessage(msg);
    } catch (e) {
      /* extension context gone; ignore */
    }
  }

  function hostBlocked(host, list) {
    return (list || []).some(function (b) {
      return host === b || host.endsWith('.' + b);
    });
  }

  // PLAY only for currently recordable elements; PAUSE/ENDED only for
  // elements that were recordable when watched (or still are).
  function gateEvent(kind, wasRecordable, currentClass) {
    if (kind === 'PLAY') return currentClass === 'recordable';
    if (kind === 'PAUSE' || kind === 'ENDED') return !!wasRecordable || currentClass === 'recordable';
    return true;
  }

  function track(root, settings, known) {
    var videos = root.tagName === 'VIDEO' ? [root] : Array.from(root.querySelectorAll
      ? root.querySelectorAll('video')
      : []);
    videos.forEach(function (video) {
      if (known.has(video)) return;
      var id = 'v' + (track.next = (track.next || 0) + 1);
      known.set(video, { id: id, rec: false });
      video.addEventListener('play', function () {
        if (classifyVideo(video, settings) !== 'recordable') return;
        known.get(video).rec = true;
        send(Object.assign(snapshot(video, id), { event: 'PLAY' }));
      });
      video.addEventListener('volumechange', function () {
        // Muted preview unmuted mid-watch: arm it without needing a new play.
        if (video.paused || known.get(video).rec) return;
        if (classifyVideo(video, settings) !== 'recordable') return;
        known.get(video).rec = true;
        send(Object.assign(snapshot(video, id), { event: 'PLAY' }));
      });
      video.addEventListener('pause', function () {
        var entry = known.get(video);
        if (!gateEvent('PAUSE', entry && entry.rec, classifyVideo(video, settings))) return;
        send(Object.assign(snapshot(video, id), { event: 'PAUSE' }));
      });
      video.addEventListener('ended', function () {
        var entry = known.get(video);
        if (!gateEvent('ENDED', entry && entry.rec, classifyVideo(video, settings))) return;
        known.delete(video);
        send(Object.assign(snapshot(video, id), { event: 'ENDED' }));
      });
    });
  }

  // "0:05" -> 5. Null when no countdown readable.
  function parseAdRemaining(text) {
    if (!text) return null;
    var m = /(\d+):(\d\d?)/.exec(text);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function readAdRemaining() {
    var el = document.querySelector('.ytp-ad-duration-remaining') || document.querySelector('.ytp-ad-text');
    return parseAdRemaining(el ? el.textContent : null);
  }

  function watchAds(reportAd) {
    var showing = document.querySelector('.ad-showing') !== null;
    var tickTimer = 0;
    function setShowing(now) {
      if (now === showing) return;
      showing = now;
      if (now) {
        reportAd('AD_START');
        tickTimer = setInterval(function () {
          send({ type: 'OBS-AUTO', event: 'AD_TICK', videoId: 'ad', remainingSec: readAdRemaining() });
        }, 1000);
      } else {
        clearInterval(tickTimer);
        tickTimer = 0;
        reportAd('AD_END');
      }
    }
    new MutationObserver(function () {
      setShowing(document.querySelector('.ad-showing') !== null);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'], subtree: true });
  }

  function boot(settings) {
    var known = new WeakMap();
    track(document, settings, known);
    new MutationObserver(function (muts) {
      muts.forEach(function (m) {
        m.addedNodes.forEach(function (n) {
          if (n.nodeType === 1) track(n, settings, known);
        });
      });
    }).observe(document.documentElement, { childList: true, subtree: true });
    watchAds(function (event) {
      send({ type: 'OBS-AUTO', event: event, videoId: 'ad', currentTime: 0, duration: NaN });
    });
    window.addEventListener('pagehide', function () {
      send({ type: 'OBS-AUTO', event: 'PAUSE', videoId: 'page', currentTime: 0, duration: NaN, abandoned: true });
    });
  }

  // Test-page bridge (top frame only): page <-> background relay for
  // STATUS polling and REARM, so test-page.html can drive the real path.
  function pageRelay() {
    window.addEventListener('message', function (e) {
      if (e.source !== window || !e.data || e.data.type !== 'OBS-AUTO-PAGE') return;
      if (e.data.action === 'REARM') {
        send({ type: 'OBS-AUTO-REARM' });
      } else if (e.data.action === 'STATUS') {
        try {
          chrome.runtime.sendMessage({ type: 'OBS-AUTO-STATUS' }, function (res) {
            window.postMessage({ type: 'OBS-AUTO-PAGE-STATUS', payload: res || null }, '*');
          });
        } catch (err) { /* background asleep; page shows fallback */ }
      }
    });
  }

  function init() {
    if (typeof window !== 'undefined' && window.top === window) pageRelay();
    var done = false;
    function start(settings) {
      if (done) return;
      done = true;
      if (hostBlocked(location.hostname, settings && settings.siteBlocklist)) return;
      boot(settings);
    }
    try {
      chrome.runtime.sendMessage(
        { type: 'OBS-AUTO-GET-SETTINGS' },
        function (settings) { start(settings || undefined); },
      );
      setTimeout(function () { start(undefined); }, 2000);
    } catch (e) {
      start(undefined);
    }
  }

  globalThis.ObsAutoWatcher = { classifyVideo: classifyVideo, parseAdRemaining: parseAdRemaining, gateEvent: gateEvent, init: init };
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) init();
})();
