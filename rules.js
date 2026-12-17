// Pure rules engine. No Chrome APIs, no I/O.
// decide(state, event, settings, nowMs) -> {action, timer?, delayMs?}
// reduce(state, decision, event, nowMs, settings?) -> next state (serializable).

export function initialState() {
  return {
    phase: 'IDLE', // IDLE | RECORDING | RECORD_PAUSED
    owned: false, // recording was started by us (set by background after START)
    adopted: false, // recording was started manually in OBS; we hooked onto it
    sessionArmed: false, // OBS recording adopted or extension-started; session persists across own cuts
    foreign: false, // a recording already ran when we wanted to start
    playingTabs: {}, // tabId -> 1 while a recordable video plays there
    oneOnlyFired: false,
    oneOnlyVideoKey: null, // tab|video the ONE_ONLY gate applies to
    endLoops: 0,
    lastEndMs: 0,
    adActive: false,
    promptOpen: false,
    recordStartMs: 0,
  };
}

// playingTabs keys are tabId|videoId so two videos in one tab stay distinct.
export function tabVideoKey(tabId, videoId) {
  return `${tabId}|${videoId ?? ''}`;
}

export function keysForTab(tabs, tabId) {
  const prefix = `${tabId}|`;
  return Object.keys(tabs).filter((k) => k.startsWith(prefix));
}

function withoutVideo(tabs, tabId, videoId) {
  const next = { ...tabs };
  delete next[tabVideoKey(tabId, videoId)];
  return next;
}

function withoutTab(tabs, tabId) {
  const next = { ...tabs };
  for (const k of keysForTab(next, tabId)) delete next[k];
  return next;
}

const nonePlaying = (tabs) => Object.keys(tabs).length === 0;

export function decide(state, event, s, nowMs) {
  switch (event.kind) {
    case 'REARM':
      return { action: 'NONE' };

    case 'PLAY': {
      // Cold play autostarts recording (START below arms the session);
      // if OBS is already recording, background adopts it before decide.
      if (s.endScope === 'ONE_ONLY' && state.oneOnlyFired) {
        const key = tabVideoKey(event.tabId, event.videoId);
        const sameVideo = state.oneOnlyVideoKey == null || state.oneOnlyVideoKey === key;
        if (sameVideo && nowMs - state.lastEndMs <= s.oneOnlyRearmMin * 60_000) return { action: 'NONE' };
        // else: rearmed by time, or a different video (next feed / new
        // element) — the gate only ever applied to the ended video.
      }
      if (event.recordingNow && !state.owned && !state.adopted && state.phase !== 'RECORDING') {
        return { action: 'NONE' }; // reduce() marks foreign
      }
      if (state.phase === 'RECORDING' || state.phase === 'RECORD_PAUSED') return { action: 'NONE' };
      return { action: 'START' };
    }

    case 'PAUSE': {
      const after = event.abandoned
        ? withoutTab(state.playingTabs, event.tabId)
        : withoutVideo(state.playingTabs, event.tabId, event.videoId);
      if (!nonePlaying(after)) return { action: 'NONE' };
      if (state.phase !== 'RECORDING' || !(state.owned || state.adopted)) return { action: 'NONE' };
      const mode = event.abandoned && s.pauseMode === 'PROMPT' ? 'WAIT_X' : s.pauseMode;
      switch (mode) {
        case 'STOP_NOW': return { action: 'STOP' };
        case 'WAIT_X': return { action: 'SCHEDULE', timer: 'PAUSE', delayMs: s.pauseGraceSec * 1000 };
        case 'PROMPT': return { action: 'PROMPT' };
        default: return { action: 'NONE' }; // KEEP
      }
    }

    case 'ENDED': {
      // TIMER (and legacy CONTINUOUS) ignores ends entirely.
      if (s.endScope !== 'ONE_ONLY' && s.endScope !== 'SPLIT_EACH') return { action: 'NONE' };
      if (!nonePlaying(withoutVideo(state.playingTabs, event.tabId, event.videoId))) return { action: 'NONE' };
      if (state.phase !== 'RECORDING' || !(state.owned || state.adopted)) return { action: 'NONE' };
      if (s.endScope === 'SPLIT_EACH') return { action: 'STOP' };
      // ONE_ONLY: allow oneOnlyLoops repeats after the first end, then cut off.
      if ((state.endLoops ?? 0) < (s.oneOnlyLoops ?? 0)) return { action: 'NONE' };
      return { action: 'SCHEDULE', timer: 'END_CUTOFF', delayMs: (s.oneOnlyBufferSec ?? 0) * 1000 };
    }

    case 'END_CUTOFF_DUE': {
      // Imminent cutoff: stop even if a loop/another video is playing now.
      if (state.phase === 'RECORDING' && (state.owned || state.adopted)) return { action: 'STOP' };
      return { action: 'NONE' };
    }

    case 'AD_START': {
      if (s.adsMode !== 'PAUSE_WITH_BUFFER') return { action: 'NONE' };
      if (state.phase !== 'RECORDING' || !(state.owned || state.adopted)) return { action: 'NONE' };
      return { action: 'SCHEDULE', timer: 'AD_PAUSE', delayMs: s.adPauseDelaySec * 1000 };
    }

    case 'AD_PAUSE_DUE': {
      if (state.phase === 'RECORDING' && (state.owned || state.adopted)) return { action: 'PAUSE' };
      return { action: 'NONE' };
    }

    case 'AD_TICK': {
      if (state.phase === 'RECORD_PAUSED' && event.remainingSec != null
        && event.remainingSec <= s.resumeEarlySec) return { action: 'RESUME' };
      return { action: 'NONE' };
    }

    case 'AD_END': {
      if (state.phase === 'RECORD_PAUSED') return { action: 'RESUME' };
      return { action: 'NONE' };
    }

    case 'PAUSE_TIMEOUT': {
      if (state.phase === 'RECORDING' && (state.owned || state.adopted) && nonePlaying(state.playingTabs)) {
        return { action: 'STOP' };
      }
      return { action: 'NONE' };
    }

    case 'GAP_TIMEOUT': {
      if (state.phase === 'RECORDING' && (state.owned || state.adopted) && nonePlaying(state.playingTabs)) {
        return { action: 'STOP' };
      }
      return { action: 'NONE' };
    }

    case 'PROMPT_TIMEOUT':
      return { action: 'NONE' }; // auto-Keep; background closes the notification

    case 'MAXFILE_DUE': {
      if (state.phase === 'RECORDING' && (state.owned || state.adopted)) return { action: 'RESTART' };
      return { action: 'NONE' };
    }

    default:
      return { action: 'NONE' };
  }
}

export function reduce(state, decision, event, nowMs, settings) {
  const next = { ...state, playingTabs: { ...state.playingTabs } };
  if (event) {
    if (event.kind === 'PLAY' && event.tabId) {
      next.playingTabs[tabVideoKey(event.tabId, event.videoId)] = 1;
      if (event.recordingNow && !next.owned && !next.adopted && next.phase !== 'RECORDING') next.foreign = true;
    }
    if (event.kind === 'PAUSE' && event.tabId) {
      if (event.abandoned) {
        for (const k of keysForTab(next.playingTabs, event.tabId)) delete next.playingTabs[k];
      } else {
        delete next.playingTabs[tabVideoKey(event.tabId, event.videoId)];
      }
    }
    if (event.kind === 'ENDED' && event.tabId) {
      delete next.playingTabs[tabVideoKey(event.tabId, event.videoId)];
    }
    if (event.kind === 'ENDED') {
      next.lastEndMs = nowMs;
      if (settings && settings.endScope === 'ONE_ONLY') {
        next.endLoops = (state.endLoops ?? 0) + 1;
        if (event.tabId) next.oneOnlyVideoKey = tabVideoKey(event.tabId, event.videoId);
      }
    }
    if (event.kind === 'AD_START') next.adActive = true;
    if (event.kind === 'AD_END') next.adActive = false;
    if (event.kind === 'REARM') { next.oneOnlyFired = false; next.oneOnlyVideoKey = null; next.endLoops = 0; }
  }
  switch (decision.action) {
    case 'START':
      next.phase = 'RECORDING';
      next.recordStartMs = nowMs;
      next.sessionArmed = true;
      next.adopted = false;
      next.owned = false; // background sets true after StartRecord succeeds
      next.oneOnlyFired = false;
      next.oneOnlyVideoKey = null;
      next.endLoops = 0;
      break;
    case 'STOP':
      next.phase = 'IDLE';
      next.owned = false;
      next.adopted = false; // sessionArmed persists: next PLAY may START a new file
      next.foreign = false;
      next.promptOpen = false;
      next.adActive = false;
      if (event && (event.kind === 'ENDED' || event.kind === 'END_CUTOFF_DUE')
        && settings && settings.endScope === 'ONE_ONLY') {
        next.oneOnlyFired = true;
      }
      break;
    case 'PAUSE':
      next.phase = 'RECORD_PAUSED';
      break;
    case 'RESUME':
      next.phase = 'RECORDING';
      next.adActive = false;
      break;
    case 'PROMPT':
      next.promptOpen = true;
      break;
    default:
      break;
  }
  return next;
}
