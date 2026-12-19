// Watches <video> playback and reports OBS-AUTO events to background.
// Classic script (manifest content scripts take no type:module).
(function () {
  'use strict';

  var MIN_VISIBLE_W = 200;

  // Pure filter. el: {muted, autoplay, videoWidth|clientWidth|width, duration}.
  // Baseline sanity always applies (muted-autoplay preview storms, tiny
  // players); the On Start minimum-length rule drops short clips.
  function classifyVideo(el, settings) {
    var s = settings || { minDurationSec: 30 };
    if (el.muted && el.autoplay) return 'ignored:muted-autoplay';
    var w = el.videoWidth || el.clientWidth || el.width || 0;
    if (w && w < MIN_VISIBLE_W) return 'ignored:tiny';
    var minSec = s.minDurationSec != null ? s.minDurationSec : (s.minClipSec != null ? s.minClipSec : 30);
    var d = el.duration;
    if (Number.isFinite(d) && d < minSec) return 'ignored:short';
    return 'recordable';
  }

  function isFullscreenVideo(video) {
    var fs = document.fullscreenElement;
    return !!fs && (fs === video || (fs.contains && fs.contains(video)));
  }

  function snapshot(video, id) {
    return {
      type: 'OBS-AUTO',
      videoId: id,
      currentTime: video.currentTime || 0,
      duration: effDuration(video),
      fullscreen: isFullscreenVideo(video),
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

  // Pure: mid-delay user abort -> background message (null when no video).
  function holdCancelMsg(videoId) {
    if (!videoId) return null;
    return { type: 'OBS-AUTO', event: 'HOLD_CANCEL', videoId: videoId };
  }

  // Pure: in-page prompt answer -> background message (null when invalid).
  function promptAnswerMsg(answer) {
    if (answer !== 'keep' && answer !== 'stop') return null;
    return { type: 'OBS-AUTO-PROMPT-ANSWER', answer: answer };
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

  // DASH/MSE players (e.g. YouTube Shorts) often report duration=Infinity
  // even for finite VOD; the seekable/buffered range end is the real end.
  // Pure: video-like {duration, seekable, buffered}.
  function effDuration(video) {
    if (!video) return NaN;
    var d = video.duration;
    if (typeof d === 'number' && isFinite(d) && d > 0) return d;
    var ranges = video.seekable && video.seekable.length ? video.seekable
      : (video.buffered && video.buffered.length ? video.buffered : null);
    if (ranges) {
      try {
        var end = ranges.end(ranges.length - 1);
        if (typeof end === 'number' && isFinite(end) && end > 0) return end;
      } catch (e) { /* ranges changed mid-read */ }
    }
    return NaN;
  }

  // A looping player wraps currentTime to ~0 with no 'ended' event.
  // Pure: prevCt is the playhead observed at the previous poll.
  function loopWrapped(prevCt, video) {
    if (!video || video.loop !== true || video.paused) return false;
    var ct = video.currentTime || 0;
    return typeof prevCt === 'number' && prevCt > 5 && ct < prevCt - 2;
  }

  // Some players (e.g. Wistia end screens) pause at the end instead of
  // firing the native 'ended' event. Treat paused-at-the-end as ended.
  // Pure: video-like {duration, seekable, buffered, currentTime, paused, ended}.
  function endReached(video, maxCt) {
    if (!video) return false;
    if (video.ended) return true;
    var d = effDuration(video);
    if (typeof d !== 'number' || !isFinite(d) || d <= 0) return false;
    var ct = video.currentTime || 0;
    if (ct > 0 && ct >= d - 1 && video.paused) return true;
    // Player raced past the end into its end screen (reset/looped/paused)
    // between polls: we observed playback reach the last 2s, and now the
    // playhead stopped or jumped back. Covers seek-to-end tests too.
    return typeof maxCt === 'number' && maxCt > 0 && maxCt >= d - 2
      && (!!video.paused || video.ended || ct < maxCt - 5);
  }

  // Buffering stall, not a user pause: player stalled/seeking and lacks
  // HAVE_FUTURE_DATA (readyState >= 3). entry may be the tracked entry
  // ({stalled}) or a boolean stalled flag. Unknown readyState -> not a stall
  // (preserves pre-readyState behavior for bare video-like objects).
  function isStallPause(video, entry) {
    if (!video || typeof video.readyState !== 'number' || video.readyState >= 3) return false;
    var stalled = entry === true || !!(entry && entry.stalled);
    return stalled || !!video.seeking;
  }

  function track(root, settings, known) {
    var videos = root.tagName === 'VIDEO' ? [root] : Array.from(root.querySelectorAll
      ? root.querySelectorAll('video')
      : []);
    videos.forEach(function (video) {
      if (known.has(video)) return;
      var id = 'v' + (track.next = (track.next || 0) + 1);
      known.set(video, { id: id, rec: false, endedSent: false, maxCt: 0, lastCt: 0, stalled: false, pauseSent: false, hold: false, ownPause: false, released: false, holdTimer: 0, src: video.currentSrc || video.src || '' });
      // On Start playback hold: pause a fresh play, tell background (it
      // starts/delays recording), and play for real when told (CMD) — or
      // after hold+delay+buffer on our own, so a rejected play (gate,
      // disarmed) is never stranded paused.
      var entryRef = known.get(video);
      entryRef._releaseHold = function () {
        if (entryRef.holdTimer) clearTimeout(entryRef.holdTimer);
        entryRef.holdTimer = 0;
        entryRef.hold = false;
        entryRef.ownPause = false;
        entryRef.released = true;
        try {
          var p = video.play();
          if (p && p.catch) p.catch(function () {});
        } catch (e) { /* player refused; next user play works normally */ }
      };
      entryRef._holdVideo = function () {
        entryRef.hold = true;
        entryRef.stalled = false;
        entryRef.rec = true;
        entryRef.endedSent = false;
        entryRef.pauseSent = false;
        entryRef.ownPause = true; // the pause() below is ours, not the user's
        try { video.pause(); } catch (e) { /* ignore */ }
        send(Object.assign(snapshot(video, id), { event: 'PLAY', held: true }));
        var waitMs = ((settings && settings.playbackHoldSec) || 0) * 1000
          + ((settings && settings.startDelaySec) || 0) * 1000 + 1500;
        if (entryRef.holdTimer) clearTimeout(entryRef.holdTimer);
        entryRef.holdTimer = setTimeout(function () { entryRef._releaseHold(); }, waitMs);
      };
      // User pauses/plays mid-delay: abort the delay (background stops any
      // recording it started and cancels pending starts/releases) and
      // leave the video paused — never auto-play after a user abort.
      entryRef._cancelHold = function (fromPlay) {
        if (entryRef.holdTimer) clearTimeout(entryRef.holdTimer);
        entryRef.holdTimer = 0;
        entryRef.hold = false;
        if (fromPlay) {
          entryRef.ownPause = true;
          try { video.pause(); } catch (e) { /* ignore */ }
        }
        send(Object.assign(snapshot(video, id), { event: 'HOLD_CANCEL' }));
      };
      video.addEventListener('waiting', function () {
        var entry = known.get(video);
        if (entry) entry.stalled = true;
      });
      video.addEventListener('seeking', function () {
        var entry = known.get(video);
        if (entry) entry.stalled = true;
      });
      video.addEventListener('playing', function () {
        var entry = known.get(video);
        if (entry) entry.stalled = false;
      });
      video.addEventListener('play', function () {
        if (classifyVideo(video, settings) !== 'recordable') return;
        var entry = known.get(video);
        if (entry.hold) { // user hit play/pause mid-hold: abort the delay
          entry._cancelHold(true);
          return;
        }
        if (!entry.released && settings && settings.playbackHoldSec > 0) {
          entry._holdVideo();
          return;
        }
        entry.released = false;
        entry.stalled = false;
        entry.rec = true;
        entry.endedSent = false; // replay after end re-arms
        entry.pauseSent = false;
        var pct = video.currentTime || 0;
        if (pct < entry.maxCt - 5) entry.maxCt = pct; // restarted from beginning: fresh pass, drop stale end tracking
        entry.lastCt = pct;
        send(Object.assign(snapshot(video, id), { event: 'PLAY' }));
      });
      video.addEventListener('timeupdate', function () {
        var entry = known.get(video);
        if (!entry) return;
        entry.stalled = false;
        entry.pauseSent = false;
        var ct = video.currentTime || 0;
        var wrapped = loopWrapped(entry.lastCt, video);
        entry.lastCt = ct;
        if (wrapped && entry.rec && !entry.endedSent && !isStallPause(video, entry)) {
          entry.endedSent = true;
          entry.maxCt = ct; // new pass begins at the wrap point
          send(Object.assign(snapshot(video, id), { event: 'ENDED' }));
          return;
        }
        if (entry.endedSent && ct < entry.maxCt - 5) {
          entry.endedSent = false; // seeked back / replayed: fresh pass
          entry.maxCt = ct;
          return;
        }
        if (ct > entry.maxCt) entry.maxCt = ct;
      });
      video.addEventListener('volumechange', function () {
        // Muted preview unmuted mid-watch: arm it without needing a new play.
        if (video.paused || known.get(video).rec) return;
        if (classifyVideo(video, settings) !== 'recordable') return;
        known.get(video).rec = true;
        known.get(video).pauseSent = false;
        send(Object.assign(snapshot(video, id), { event: 'PLAY' }));
      });
      video.addEventListener('pause', function () {
        var entry = known.get(video);
        if (entry && entry.hold && entry.ownPause) { entry.ownPause = false; return; } // our own hold pause
        if (entry && entry.hold) { entry._cancelHold(false); return; } // genuine user pause mid-hold: abort delay
        if (isStallPause(video, entry)) return; // auto-pause on buffering stall is not a user pause
        if (!gateEvent('PAUSE', entry && entry.rec, classifyVideo(video, settings))) return;
        if (entry) entry.pauseSent = true;
        send(Object.assign(snapshot(video, id), { event: 'PAUSE' }));
      });
      video.addEventListener('ended', function () {
        var entry = known.get(video);
        if (!entry || entry.endedSent) return;
        if (!gateEvent('ENDED', entry.rec, classifyVideo(video, settings))) return;
        entry.endedSent = true; // keep entry so a replay re-arms via 'play'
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
    var known = new Map();
    track(document, settings, known);
    // Poll synthesis: covers players whose play/ended events we attach too
    // late for, and end screens that pause instead of firing 'ended'.
    function pollOnce() {
      known.forEach(function (entry, video) {
        if (!video.isConnected) {
          // Feed/virtualized players prune elements mid-session: tell the
          // background this video stopped, or its playingTabs key leaks
          // forever and PAUSE decisions never see "nothing playing".
          if (entry.rec && !entry.endedSent) {
            send(Object.assign(snapshot(video, entry.id), { event: 'PAUSE' }));
          }
          if (entry.holdTimer) clearTimeout(entry.holdTimer);
          known.delete(video);
          return;
        }
        // Player reused this element for a different video (shorts feeds,
        // SPA players): rotate the id so gates keyed to the old video
        // (e.g. ONE_ONLY) do not block the new one.
        var srcNow = video.currentSrc || video.src || '';
        if (entry.src && srcNow && srcNow !== entry.src) {
          if (entry.rec && !entry.endedSent) {
            send(Object.assign(snapshot(video, entry.id), { event: 'PAUSE' })); // close out old video's key
          }
          entry.id = 'v' + (track.next = (track.next || 0) + 1);
          entry.rec = false;
          entry.endedSent = false;
          entry.maxCt = 0;
          entry.lastCt = 0;
          entry.pauseSent = false;
        }
        if (srcNow) entry.src = srcNow;
        var wrapped = loopWrapped(entry.lastCt, video);
        entry.lastCt = video.currentTime || 0;
        if (video.currentTime > entry.maxCt) {
          entry.maxCt = video.currentTime || 0;
        }
        if (entry.rec && !entry.endedSent && !isStallPause(video, entry)
          && (wrapped || endReached(video, entry.maxCt))) {
          entry.endedSent = true;
          entry.maxCt = video.currentTime || 0; // new pass: don't re-trigger ENDED from stale maxCt
          send(Object.assign(snapshot(video, entry.id), { event: 'ENDED' }));
          return;
        }
        if (entry.endedSent && Number.isFinite(effDuration(video)) && effDuration(video) > 0
          && video.currentTime < effDuration(video) - 5) {
          entry.endedSent = false; // seeked back / replayed: re-arm
          entry.maxCt = video.currentTime || 0;
        }
        // Reconcile missed PAUSEs (stall-suppressed, listener attached
        // late): a recordable video sitting paused must tell the
        // background once, or its playingTabs key blocks every later
        // PAUSE -> STOP_NOW decision.
        if (entry.rec && !entry.hold && !entry.endedSent && video.paused && !entry.pauseSent && !isStallPause(video, entry)) {
          entry.pauseSent = true;
          send(Object.assign(snapshot(video, entry.id), { event: 'PAUSE' }));
        }
        if (!entry.rec && !video.paused && !isStallPause(video, entry) && classifyVideo(video, settings) === 'recordable') {
          entry.rec = true;
          entry.endedSent = false;
          send(Object.assign(snapshot(video, entry.id), { event: 'PLAY' }));
        }
      });
    }
    setInterval(pollOnce, 1000);

    // Background commands: play/pause this frame's tracked video, plus the
    // countdown overlay for scheduled stop/pause actions.
    var overlayEl = null;
    var overlayTimer = 0;
    var promptEl = null;
    var promptTimer = 0;
    // Countdown/prompt must survive fullscreen: body children don't render
    // inside the fullscreen top layer, so parent overlays to the fullscreen
    // element (native <video> fullscreen can't render children — popover
    // top layer instead) and re-parent on every fullscreenchange.
    function attachOverlay(el) {
      var fs = document.fullscreenElement;
      if (fs && fs.localName !== 'video') { fs.appendChild(el); return; }
      document.body.appendChild(el);
      if (fs) {
        try { el.setAttribute('popover', 'manual'); el.showPopover(); } catch (e) { /* body fallback already attached */ }
      }
    }
    function detachOverlay(el) {
      try { if (el.hidePopover) el.hidePopover(); } catch (e) { /* not popover-shown */ }
      el.remove();
    }
    function promptHide() {
      if (promptTimer) clearInterval(promptTimer);
      promptTimer = 0;
      if (promptEl) detachOverlay(promptEl);
      promptEl = null;
    }
    function overlayHide() {
      if (overlayTimer) clearInterval(overlayTimer);
      overlayTimer = 0;
      if (overlayEl) detachOverlay(overlayEl);
      overlayEl = null;
      promptHide();
    }
    function overlayShow(msg) {
      overlayHide();
      var total = Math.max(1, Number(msg.totalSec) || 0);
      var isPause = msg.kind === 'pause';
      var el = document.createElement('div');
      el.setAttribute('style', 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);width:260px;max-width:80vw;background:rgba(10,10,10,.82);color:#fff;border-radius:10px;padding:8px 14px 10px;font:12px system-ui,sans-serif;z-index:2147483647;box-shadow:0 4px 16px rgba(0,0,0,.45);pointer-events:none');
      el.innerHTML = '<div style="text-align:center;margin-bottom:6px"></div><div style="height:6px;border-radius:3px;background:rgba(255,255,255,.25);overflow:hidden"><div style="height:100%;border-radius:3px;background:' + (isPause ? '#e9af08' : '#f2555a') + ';width:100%"></div></div>';
      attachOverlay(el);
      overlayEl = el;
      var label = el.firstChild;
      var fill = el.lastChild.firstChild;
      var t0 = Date.now();
      var tick = function () {
        var remain = total - (Date.now() - t0) / 1000;
        if (remain <= 0) { overlayHide(); return; }
        label.textContent = (msg.text || 'Stopping recording') + ' in ' + Math.ceil(remain) + 's';
        fill.style.width = (remain / total * 100) + '%';
      };
      tick();
      overlayTimer = setInterval(tick, 100);
    }
    // Keep/Stop prompt dialog (pauseMode PROMPT). Primary prompt surface:
    // OS notifications can be suppressed (Brave/OS) and die with the
    // service worker, this cannot. Self-hides at the auto-keep deadline
    // even if background never hears back.
    function promptShow(msg) {
      overlayHide();
      var total = Math.max(1, Number(msg.totalSec) || 60);
      var el = document.createElement('div');
      el.setAttribute('style', 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:300px;max-width:85vw;background:rgba(10,10,10,.9);color:#fff;border-radius:12px;padding:16px;font:13px system-ui,sans-serif;z-index:2147483647;box-shadow:0 6px 24px rgba(0,0,0,.5);pointer-events:auto');
      el.innerHTML = '<div style="text-align:center;margin-bottom:12px"></div>'
        + '<div style="display:flex;gap:8px">'
        + '<button type="button" style="flex:1;padding:8px 0;border:0;border-radius:6px;cursor:pointer;font:600 13px system-ui,sans-serif;background:#2e7d32;color:#fff">Keep</button>'
        + '<button type="button" style="flex:1;padding:8px 0;border:0;border-radius:6px;cursor:pointer;font:600 13px system-ui,sans-serif;background:#f2555a;color:#fff">Stop</button>'
        + '</div>';
      attachOverlay(el);
      promptEl = el;
      var label = el.firstChild;
      function answer(a) {
        var m = promptAnswerMsg(a);
        promptHide();
        if (m) send(m);
      }
      var btns = el.getElementsByTagName('button');
      btns[0].addEventListener('click', function () { answer('keep'); });
      btns[1].addEventListener('click', function () { answer('stop'); });
      var t0 = Date.now();
      var tick = function () {
        var remain = total - (Date.now() - t0) / 1000;
        if (remain <= 0) { promptHide(); return; }
        label.textContent = (msg.text || 'Video paused — keep recording?')
          + ' Auto-keep in ' + Math.ceil(remain) + 's';
      };
      tick();
      promptTimer = setInterval(tick, 100);
    }
    document.addEventListener('fullscreenchange', function () {
      if (overlayEl) attachOverlay(overlayEl);
      if (promptEl) attachOverlay(promptEl);
      // NOTE: entering fullscreen mid-play deliberately does NOT start a
      // recording (fullscreen-only gate = playback must *start* while
      // fullscreen; pause + play again in fullscreen to record).
    });
    function commandVideo(msg) {
      var found = null;
      var foundEntry = null;
      known.forEach(function (entry, video) { if (!found && entry.id === msg.videoId) { found = video; foundEntry = entry; } });
      if (!found) return;
      try {
        if (msg.action === 'PLAY_VIDEO') {
          if (foundEntry && foundEntry.hold && foundEntry._releaseHold) foundEntry._releaseHold();
          else {
            var p = found.play();
            if (p && p.catch) p.catch(function () {});
          }
        } else if (msg.action === 'PAUSE_VIDEO') {
          found.pause();
        }
      } catch (e) { /* player refused; background flow continues */ }
    }
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
        if (!msg || typeof msg.type !== 'string') return;
        if (msg.type === 'OBS-AUTO-CMD') commandVideo(msg);
        else if (msg.type === 'OBS-AUTO-RESCAN') {
          // Re-catch an already-open page after extension reload / SW
          // restart without a page refresh: track new videos, reconcile
          // once, then force PLAY for anything already playing (dup PLAY
          // is harmless; background re-registers playingTabs).
          track(document, settings, known);
          pollOnce();
          known.forEach(function (entry, video) {
            if (video.paused || classifyVideo(video, settings) !== 'recordable') return;
            entry.rec = true;
            entry.endedSent = false;
            entry.pauseSent = false;
            send(Object.assign(snapshot(video, entry.id), { event: 'PLAY' }));
          });
          if (sendResponse) sendResponse({ ok: true }); // lets background skip re-injection
        }
        else if (msg.type === 'OBS-AUTO-OVERLAY') {
          if (msg.action === 'show-prompt' || (msg.action === 'show' && msg.kind === 'prompt')) promptShow(msg);
          else if (msg.action === 'show') overlayShow(msg);
          else overlayHide();
        }
      });
    }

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

  globalThis.ObsAutoWatcher = { classifyVideo: classifyVideo, parseAdRemaining: parseAdRemaining, gateEvent: gateEvent, endReached: endReached, effDuration: effDuration, loopWrapped: loopWrapped, isStallPause: isStallPause, promptAnswerMsg: promptAnswerMsg, holdCancelMsg: holdCancelMsg, init: init };
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) init();
})();
