import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import {createRoot} from 'react-dom/client';
import {useEffect, useRef, useState} from 'react';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Text, Heading} from '@astryxdesign/core/Text';
import {Badge} from '@astryxdesign/core/Badge';
import {Selector} from '@astryxdesign/core/Selector';
import {TextInput} from '@astryxdesign/core/TextInput';
import {NumberInput} from '@astryxdesign/core/NumberInput';
import {Button} from '@astryxdesign/core/Button';
import {Divider} from '@astryxdesign/core/Divider';
import {Card} from '@astryxdesign/core/Card';
import {TabList, Tab} from '@astryxdesign/core/TabList';
import {Icon} from '@astryxdesign/core/Icon';
import {useToast} from '@astryxdesign/core/Toast';
import {getSettings, setSettings} from '../settings.js';
import {themes} from '../astryx-themes.js';
import {SETTINGS_STORE, HAS_CHROME, send} from './ext.js';
import ThemeProvider, {useTheme} from './ThemeProvider.jsx';

const sel = (pairs) => pairs.map(([value, label]) => ({value, label}));

// Version + logo from the extension manifest (preview falls back to 0.3.0 / no logo).
function extVersion() {
  if (!HAS_CHROME) return '0.3.0';
  try {
    return chrome.runtime.getManifest?.()?.version || '0.3.0';
  } catch {
    return '0.3.0';
  }
}
const VERSION = extVersion();
const LOGO_URL = HAS_CHROME ? chrome.runtime.getURL('icons/logo.png') : null;

// key, label, kind, options/placeholder/units, help text, disabledWhen(settings)->true|string
const SECTIONS = [
  {
    title: 'How it hooks',
    desc: 'Pressing play starts OBS recording for you by default. If OBS is already recording, the extension auto-detects it and hooks onto that session instead — then the On Pause and On End rules apply either way. Within a session, split cuts auto-start new files.',
    fields: [],
  },
  {
    title: 'Test player',
    desc: 'Embedded here in the settings page; pressing play starts OBS recording for real (or hooks the recording already running), so every On Pause/On End rule can be tested end to end.',
    fields: [],
  },
  {
    title: 'On Start',
    pairs: [['startDelaySec', 'playbackHoldSec']],
    desc: 'What happens when playback starts — gates, delayed recording, and holding the video until recording is rolling.',
    fields: [
      ['startScope', 'Recording behavior', 'select', sel([
        ['ANY', 'No restriction — start on any play'],
        ['FULLSCREEN_ONLY', 'Only when fullscreen'],
      ]),
        'When a play may start recording',
        undefined,
        'Fullscreen only: recording starts only when playback starts while already fullscreen. Going fullscreen mid-play does not start it — pause and play again in fullscreen.',
      ],
      ['minDurationSec', 'Minimum video length', 'number', 'sec',
        null,
        undefined,
        'Videos shorter than this never start a recording. Enter 120 for two minutes.',
      ],
      ['startDelaySec', 'Delay recording start', 'number', 'sec',
        null,
        undefined,
        'Seconds after pressing play before recording starts. The video keeps playing meanwhile.',
      ],
      ['playbackHoldSec', 'Delay video playback', 'number', 'sec',
        null,
        undefined,
        'The play is intercepted: the video stays paused while recording starts, then playback begins after this many seconds.',
      ],
    ],
  },
  {
    title: 'On Pause',
    pairs: [['pauseGraceSec', 'promptTimeoutSec']],
    desc: 'What happens when playback pauses before the video ends.',
    fields: [
      ['pauseMode', 'Behavior', 'select', sel([
        ['STOP_NOW', 'Stop now'],
        ['WAIT_X', 'Wait, then stop'],
        ['KEEP', 'Keep recording'],
        ['PROMPT', 'Ask me'],
      ]),
        'What pause does',
        undefined,
        'Stop now: recording stops as soon as playback pauses. Wait, then stop: tolerate the Wait seconds, then stop if still paused (resuming in time keeps the same recording). Keep recording: roll straight through any pause. Ask me: prompt on pause, auto-keep after the Prompt delay if unanswered.',
      ],
      ['pauseGraceSec', 'Wait before stopping', 'number', 'sec',
        undefined,
        (s) => s.pauseMode === 'WAIT_X' || 'Only applies when Behavior is “Wait, then stop”.',
        'Seconds of pause to tolerate before stopping (WAIT_X only).',
      ],
      ['promptTimeoutSec', 'Prompt auto-keep delay', 'number', 'sec',
        undefined,
        (s) => s.pauseMode === 'PROMPT' || 'Only applies when Behavior is “Ask me”.',
        'Seconds before an unanswered prompt auto-keeps recording (Ask me only).',
      ],
    ],
  },
  {
    title: 'On End',
    pairs: [['oneOnlyLoops', 'oneOnlyBufferSec'], ['segmentMinutes', 'timedTotalMinutes']],
    desc: 'What happens when a video ends — cut off, cut and restart, or keep rolling on a timer.',
    fields: [
      ['endScope', 'Behavior at video end', 'select', [
        {value: 'ONE_ONLY', label: 'One video only (+ loops, then cut off)', description: 'Cut off after first video + loops, after buffer'},
        {value: 'SPLIT_EACH', label: 'Split at each video end', description: 'Cut at every video end, new file on next play'},
        {value: 'TIMER', label: 'Timed segments — ignore video ends', description: 'Ignore ends; new file every segment length, stop after total time'},
      ],
        'What video end does',
        undefined,
        'One video only: cut off after the first video, its allowed loops, and the buffer. Split at each video end: cut at every end, new file on next play. Timed segments: ignore video ends entirely, cut a new file every Segment length minutes since start, and stop after the total time if set.',
      ],
      ['oneOnlyLoops', 'Loops', 'number', 'x',
        undefined,
        (s) => s.endScope === 'ONE_ONLY' || 'Only applies in “One video only” mode.',
        'Extra repeats after the first play ends, before the buffer countdown starts.',
      ],
      ['oneOnlyBufferSec', 'Buffer before cutoff', 'number', 'sec',
        undefined,
        (s) => s.endScope === 'ONE_ONLY' || 'Only applies in “One video only” mode.',
        'Seconds after the last allowed loop before recording cuts off — imminent even if the video loops again or another video starts manually.',
      ],
      ['segmentMinutes', 'Segment length', 'number', 'min',
        undefined,
        (s) => s.endScope === 'TIMER' || 'Only applies in “Timed segments” mode.',
        'Timed segments only: cut into a new file every N minutes since recording started. 0 = no segment split.',
      ],
      ['timedTotalMinutes', 'Total time limit', 'number', 'min',
        undefined,
        (s) => s.endScope === 'TIMER' || 'Only applies in “Timed segments” mode.',
        'Timed segments only: stop recording for good after N total minutes since it started (no new segment after that). 0 = no total limit.',
      ],
      ['oneOnlyRearmMin', 'Re-arm after idle', 'number', 'min',
        undefined,
        (s) => s.endScope === 'ONE_ONLY' || 'Only applies in “One video only” mode.',
        'One-video mode re-arms after this many idle minutes, a tab reload, or Test-page Reset.',
      ],
    ],
  },
  {
    title: 'Ads',
    pairs: [['adPauseDelaySec', 'resumeEarlySec']],
    desc: 'If your OBS lacks recording-pause support, pausing falls back to a stop/start split and the file gets cut at the ad.',
    fields: [
      ['adsMode', 'Behavior', 'select', sel([
        ['INCLUDE', 'Include ads (keep recording)'],
        ['PAUSE_WITH_BUFFER', 'Pause around ads'],
      ])],
      ['adPauseDelaySec', 'Pause delay', 'number', 'sec',
        null,
        (s) => s.adsMode === 'PAUSE_WITH_BUFFER' || 'Only applies when Behavior is “Pause around ads”.',
      ],
      ['resumeEarlySec', 'Resume early', 'number', 'sec',
        null,
        (s) => s.adsMode === 'PAUSE_WITH_BUFFER' || 'Only applies when Behavior is “Pause around ads”.',
      ],
    ],
  },
  {
    title: 'Sites',
    icon: 'eyeSlash',
    desc: 'The extension never watches these sites.',
    fields: [
      ['siteBlocklist', 'Blocked sites', 'text', 'youtube.com, example.com',
        'Comma-separated hostnames. Press Enter to save.'],
    ],
  },
];

// OBS connection fields live in the Connection tab panel (not generic sections).
const OBS_FIELDS = [
  ['obsUrl', 'WebSocket URL', 'text', 'ws://127.0.0.1:4455',
    'Press Enter to save, or edit and press Connect OBS — it saves and tests.'],
  ['obsPassword', 'Password', 'password', '',
    'Must match OBS → Tools → WebSocket Server Settings exactly. Press Enter to save.'],
];

const TABS = [
  {value: 'general', label: 'General', icon: 'info', sections: ['How it hooks', 'Test player']},
  {value: 'playback', label: 'Playback', icon: 'clock', sections: ['On Start', 'On Pause', 'On End']},
  {value: 'ads', label: 'Ads', icon: 'funnel', sections: ['Ads']},
  {value: 'connection', label: 'Connection', icon: 'wrench', sections: ['Sites']},
];

const THEME_LABELS = {
  neutral: 'Neutral', butter: 'Butter', chocolate: 'Chocolate',
  gothic: 'Gothic (dark)', matcha: 'Matcha', stone: 'Stone', y2k: 'Y2K',
};

function Field({field, settings, drafts, setDrafts, save, onFocus, onBlur, locked = false}) {
  const [key, label, kind, extra, description, disabledWhen, tooltip] = field;
  const disabledMessage = disabledWhen ? disabledWhen(settings) : false;
  // Offline lock beats per-field rules; connection fields never get locked.
  const lockMessage = locked ? 'Settings locked — reconnect OBS or re-enable OBS Reel Sync in the popup'
    : typeof disabledMessage === 'string' ? disabledMessage : undefined;

  if (kind === 'select') {
    const isBool = typeof settings[key] === 'boolean';
    return (
      <Selector
        label={label}
        labelTooltip={tooltip ?? undefined}
        description={description ?? undefined}
        options={extra}
        value={isBool ? String(settings[key]) : settings[key]}
        isDisabled={locked}
        disabledMessage={lockMessage}
        onFocus={onFocus}
        onBlur={onBlur}
        onChange={(value) => save(key, isBool ? value === 'true' : value)}
      />
    );
  }
  if (kind === 'number') {
    return (
      <NumberInput
        label={label}
        labelTooltip={tooltip ?? undefined}
        description={description ?? undefined}
        units={extra}
        isIntegerOnly
        min={0}
        value={settings[key] ?? 0}
        onFocus={onFocus}
        onBlur={onBlur}
        isDisabled={locked || typeof disabledMessage === 'string'}
        disabledMessage={lockMessage}
        onChange={(value) => save(key, value)}
      />
    );
  }
  // text / password: local draft, commit on Enter, toast confirms.
  const isList = key === 'siteBlocklist';
  const draftValue = drafts[key] ?? (isList ? (settings[key] ?? []).join(', ') : (settings[key] ?? ''));
  return (
    <TextInput
      label={label}
      labelTooltip={tooltip ?? undefined}
      type={kind === 'password' ? 'password' : 'text'}
      description={description ?? undefined}
      placeholder={extra}
      hasClear={kind === 'password'}
      isDisabled={locked}
      disabledMessage={lockMessage}
      value={draftValue}
      onChange={(value) => setDrafts((d) => ({...d, [key]: value}))}
      onEnter={() => {
        const value = isList
          ? draftValue.split(',').map((s) => s.trim()).filter(Boolean)
          : draftValue;
        save(key, value);
      }}
    />
  );
}

// Raw WebSocket probe: distinguishes "nothing listening" (OBS closed, server
// disabled, wrong port) from "listening but extension handshake failed".
function probeWebSocket(url, timeoutMs = 2500) {
  // Same normalization as ObsClient: localhost can resolve to IPv6 ::1
  // first (OBS listens on IPv4), logging a spurious failed-attempt error.
  try {
    const u = new URL(url);
    if (u.hostname === 'localhost') { u.hostname = '127.0.0.1'; url = u.href; }
  } catch { /* keep raw url; WebSocket constructor reports it below */ }
  return new Promise((resolve) => {
    let done = false;
    let ws;
    const finish = (result) => {
      if (done) return;
      done = true;
      try { ws?.close(); } catch { /* already closed */ }
      resolve(result);
    };
    try {
      ws = new WebSocket(url);
    } catch (e) {
      resolve({ok: false, detail: String(e?.message ?? e)});
      return;
    }
    const timer = setTimeout(() => finish({ok: false, detail: 'timed out'}), timeoutMs);
    ws.onopen = () => { clearTimeout(timer); finish({ok: true, detail: 'answered'}); };
    ws.onerror = () => { clearTimeout(timer); finish({ok: false, detail: 'connection refused or unreachable'}); };
    ws.onclose = () => { clearTimeout(timer); finish({ok: false, detail: 'closed before answering'}); };
  });
}

const STEP_BADGE = {
  pending: ['neutral', 'Waiting'],
  checking: ['info', 'Checking'],
  pass: ['success', 'Passed'],
  warn: ['warning', 'Warning'],
  fail: ['error', 'Failed'],
};

function SectionBlock({section, settings, drafts, setDrafts, save, onFieldFocus, onFieldBlur, header, footer, locked = false}) {
  // `pairs` = multiple left-right rows; legacy `pair` = one row (backward compat).
  const pairsList = section.pairs ?? (section.pair ? [section.pair] : []);
  const pairByKey = new Map();
  pairsList.forEach((pair, idx) => pair.forEach((k) => pairByKey.set(k, idx)));
  const byKey = new Map(section.fields.map((f) => [f[0], f]));
  const renderedPairs = new Set();
  const renderField = (field) => (
    <Field
      key={field[0]}
      field={field}
      settings={settings}
      drafts={drafts}
      setDrafts={setDrafts}
      save={save}
      onFocus={onFieldFocus ? () => onFieldFocus(field[0]) : undefined}
      onBlur={onFieldBlur}
      locked={locked}
    />
  );
  return (
    <VStack gap={2} style={{marginTop: 24}}>
      <VStack gap={1}>
        <HStack gap={1} vAlign="center">
          {section.icon && <Icon icon={section.icon} size="sm" />}
          <Heading level={2}>{section.title}</Heading>
        </HStack>
        <Text type="supporting">{section.desc}</Text>
        <Divider />
      </VStack>
      {header}
      {section.fields.map((field) => {
        const pairIdx = pairByKey.get(field[0]);
        if (pairIdx !== undefined) {
          if (renderedPairs.has(pairIdx)) return null;
          renderedPairs.add(pairIdx);
          return (
            <HStack key={`pair-${pairIdx}`} gap={3}>
              {pairsList[pairIdx]
                .filter((k) => byKey.has(k))
                .map((k) => (
                  <VStack key={k} width="50%">
                    {renderField(byKey.get(k))}
                  </VStack>
                ))}
            </HStack>
          );
        }
        return renderField(field);
      })}
      {footer}
    </VStack>
  );
}

// Mini-player mockup of one ad break inside a longer recording.
// Segment widths derive from the two ad-timing settings, so stepping a
// value visibly moves the pause/resume indicators; focusing a field
// highlights its segment (others dim) and explains it in the caption.
const MOCK_CONTENT = 10; // seconds of surrounding content, each side
const MOCK_AD_LEN = 20; // mock ad-break length in seconds

function AdTimelineMockup({pauseDelay, resumeEarly, mode, focusField}) {
  const clamp = (v, max) => Math.min(max, Math.max(0, Number(v) || 0));
  const delay = clamp(pauseDelay, MOCK_AD_LEN);
  const resume = clamp(resumeEarly, MOCK_AD_LEN - delay);
  const paused = MOCK_AD_LEN - delay - resume;
  const total = MOCK_CONTENT * 2 + MOCK_AD_LEN;
  const pauseMode = mode === 'PAUSE_WITH_BUFFER';

  const pre = {id: 'pre', w: MOCK_CONTENT, bg: 'var(--color-success-muted)', fg: 'var(--color-text-success)', label: 'Recording'};
  const post = {...pre, id: 'post'};
  const segments = pauseMode
    ? [
        pre,
        {id: 'adPauseDelaySec', w: delay, bg: 'var(--color-success)', fg: 'var(--color-on-success)', label: 'Recording'},
        {id: 'paused', w: paused, bg: 'var(--color-warning-muted)', fg: 'var(--color-text-warning)', label: 'Paused — not recording'},
        {id: 'resumeEarlySec', w: resume, bg: 'var(--color-success)', fg: 'var(--color-on-success)', label: 'Recording'},
        post,
      ]
    : [pre, {id: 'ad', w: MOCK_AD_LEN, bg: 'var(--color-success)', fg: 'var(--color-on-success)', label: 'Recording — ad included'}, post];

  const pausePct = ((MOCK_CONTENT + delay) / total) * 100;
  const resumePct = ((MOCK_CONTENT + delay + paused) / total) * 100;
  const caption = focusField === 'adPauseDelaySec'
    ? `Pause delay ${pauseDelay}s — after an ad starts, recording keeps rolling for ${pauseDelay}s, then pauses. Raise it and the green segment (and the Pause marker) grows.`
    : focusField === 'resumeEarlySec'
      ? `Resume early ${resumeEarly}s — recording restarts ${resumeEarly}s before the ad ends. Raise it and the Resume marker moves left, into the ad.`
      : pauseMode
        ? 'Mock ad break between two content segments. Focus Pause delay or Resume early to highlight its segment; step or type a value and watch the indicators move.'
        : 'Ads are included, so nothing pauses — both timing settings are inactive in this mode.';

  const segStyle = (s) => ({
    width: `${(s.w / total) * 100}%`,
    background: s.bg,
    color: s.fg,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 11,
    fontWeight: focusField === s.id ? 700 : 600,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    opacity: focusField && focusField !== s.id ? 0.4 : 1,
    boxShadow: focusField === s.id ? 'inset 0 0 0 2px var(--color-border-success)' : 'none',
    transition: 'width .25s ease, opacity .15s ease',
  });
  const marker = (pct, text, focused) => (
    <div style={{position: 'absolute', left: `${pct}%`, top: 0, transform: 'translateX(-50%)', textAlign: 'center'}}>
      <div style={{width: 2, height: 8, margin: '0 auto', background: 'var(--color-success)'}} />
      <Text type="supporting" size="xsm" color={focused ? 'accent' : 'secondary'} weight={focused ? 'bold' : 'normal'}>
        {text}
      </Text>
    </div>
  );

  return (
    <VStack gap={1}>
      <Text type="label">Ad-break timeline preview</Text>
      <div style={{display: 'flex', height: 30, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--color-border)'}}>
        {segments.filter((s) => s.w > 0).map((s) => (
          <div key={s.id} style={segStyle(s)}>
            {(s.w / total) >= 0.09 ? s.label : ''}
          </div>
        ))}
      </div>
      {pauseMode && (
        <div style={{position: 'relative', height: 34}}>
          {marker(pausePct, `Pause +${pauseDelay}s`, focusField === 'adPauseDelaySec')}
          {marker(resumePct, `Resume -${resumeEarly}s`, focusField === 'resumeEarlySec')}
        </div>
      )}
      <HStack gap={3} wrap="wrap">
        <HStack gap={1} vAlign="center">
          <span style={{width: 12, height: 12, borderRadius: 3, background: 'var(--color-success)', display: 'inline-block'}} />
          <Text type="supporting" size="xsm">Recording</Text>
        </HStack>
        {pauseMode && (
          <HStack gap={1} vAlign="center">
            <span style={{width: 12, height: 12, borderRadius: 3, background: 'var(--color-warning-muted)', border: '1px solid var(--color-border-warning)', display: 'inline-block'}} />
            <Text type="supporting" size="xsm">Paused — not recording</Text>
          </HStack>
        )}
      </HStack>
      <Text type="supporting">{caption}</Text>
    </VStack>
  );
}

// Mockup of the On Start sequence: play click, optional fullscreen wait,
// optional recording delay, optional playback hold, then record+play.
// Segment widths are true proportions of the real seconds (mock play =
// 20 units), so stepping Delay/Hold visibly grows/shrinks its segment;
// focusing a field highlights its segment and dims the rest.
function StartModeMockup({delaySec, holdSec, scope, minSec, focusField}) {
  const delay = Math.max(0, Math.floor(Number(delaySec) || 0));
  const hold = Math.max(0, Math.floor(Number(holdSec) || 0));
  const minD = Math.max(0, Math.floor(Number(minSec) || 0));
  const fsOnly = scope === 'FULLSCREEN_ONLY';
  const waitU = fsOnly ? 6 : 0;
  const playU = 20;
  const total = waitU + delay + hold + playU;
  const pct = (u) => (u / total) * 100;
  const hatch = 'repeating-linear-gradient(45deg, var(--color-border) 0 1px, transparent 1px 7px)';
  const segs = [];
  if (waitU > 0) segs.push({id: 'startScope', w: pct(waitU), label: 'Fullscreen required at play', bg: 'var(--color-background-muted)', fg: 'var(--color-text-secondary)', bgImage: hatch});
  if (delay > 0) segs.push({id: 'startDelaySec', w: pct(delay), label: hold > 0 ? `Held — recording in ${delay}s` : `Playing — recording in ${delay}s`, bg: 'var(--color-warning-muted)', fg: 'var(--color-text-warning)'});
  if (hold > 0) segs.push({id: 'playbackHoldSec', w: pct(hold), label: `Recording — video held ${hold}s`, bg: 'var(--color-success)', fg: 'var(--color-on-success)'});
  segs.push({id: 'play', w: pct(playU), label: 'Recording + playback', bg: 'var(--color-success-muted)', fg: 'var(--color-text-success)'});
  const recStartPct = pct(waitU + delay);
  const playStartPct = pct(waitU + delay + hold);
  const markers = [];
  if (delay > 0) markers.push({pct: recStartPct, label: 'Recording starts'});
  if (fsOnly) markers.push({pct: pct(waitU), label: 'Play — in fullscreen'});
  if (hold > 0) markers.push({pct: playStartPct, label: 'Playback starts'});
  const bounds = [pct(waitU), recStartPct, playStartPct].filter((v, i, a) => v > 0 && v < 100 && a.indexOf(v) === i);
  const sweepStops = bounds.map((b) => `${b}%{left:calc(${b}% - 3px);opacity:1}`).join('');
  const caption = focusField === 'startDelaySec'
    ? `Delay recording start ${delay}s — after play, recording waits ${delay}s before it starts. Raise it and the yellow segment grows.`
    : focusField === 'playbackHoldSec'
      ? `Delay video playback ${hold}s — the play is held paused while recording starts, then playback begins. Raise it and the green held segment grows.`
      : focusField === 'startScope'
        ? fsOnly
          ? 'Only when fullscreen — playback must start while already fullscreen. Going fullscreen mid-play starts nothing; pause and play again in fullscreen.'
          : 'No restriction — any play starts the sequence immediately.'
        : focusField === 'minDurationSec'
          ? `Minimum video length ${minD}s — shorter videos never start recording (a gate before the timeline, so no segment).`
          : delay === 0 && hold === 0 && !fsOnly
            ? 'Pressing play starts recording and playback together, right away.'
            : 'Sequence from the play click: gates first, then the delays above, then recording + playback together.';
  const segStyle = (s) => ({
    width: `${s.w}%`,
    backgroundColor: s.bg,
    backgroundImage: s.bgImage || 'none',
    color: s.fg,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 11,
    fontWeight: focusField === s.id ? 700 : 600,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    opacity: focusField && focusField !== s.id ? 0.4 : 1,
    boxShadow: focusField === s.id ? 'inset 0 0 0 2px var(--color-border-success)' : 'none',
    transition: 'width .25s ease, opacity .15s ease',
  });
  return (
    <div style={{pointerEvents: 'none'}}>
      <style>{`
        @keyframes smSweep {0%{left:0;opacity:1}${sweepStops}96%{left:calc(100% - 3px);opacity:1}100%{left:calc(100% - 3px);opacity:0}}
        @media (prefers-reduced-motion: reduce) {.sm-anim{animation:none !important}}
      `}</style>
      <VStack gap={1}>
        <Text type="label">On-start timeline preview</Text>
        <div style={{position: 'relative', display: 'flex', height: 30, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--color-border)'}}>
          {segs.map((s) => (
            <div key={s.id} style={segStyle(s)}>
              {(s.w / 100) >= 0.07 ? s.label : ''}
            </div>
          ))}
          <div className="sm-anim" style={{position: 'absolute', top: 0, bottom: 0, width: 3, zIndex: 2, background: 'var(--color-text-primary)', borderRadius: 2, animation: 'smSweep 6s linear infinite'}} />
        </div>
        {markers.length > 0 && (
          <div style={{position: 'relative', height: 34}}>
            {markers.map((mk) => (
              <div key={mk.label} style={{position: 'absolute', left: `${mk.pct}%`, top: 0, transform: 'translateX(-50%)', textAlign: 'center'}}>
                <div style={{width: 2, height: 8, margin: '0 auto', background: 'var(--color-success)'}} />
                <Text type="supporting" size="xsm">{mk.label}</Text>
              </div>
            ))}
          </div>
        )}
        <Text type="supporting">{caption}</Text>
      </VStack>
    </div>
  );
}

// Mockup of the selected On End behaviour: playhead sweeps a looping
// timeline, markers pulse as it reaches each cut/split. Pointer-transparent
// and control-free by design — it illustrates, it never drives settings.
function EndModeMockup({mode, loops, bufferSec, segmentMinutes, timedTotalMinutes, focusField}) {
  const m = mode === 'SPLIT_EACH' || mode === 'TIMER' ? mode : 'ONE_ONLY';
  const loopN = Math.max(0, Math.floor(Number(loops) || 0));
  const bufSec = Math.max(0, Math.floor(Number(bufferSec) || 0));
  const splitMin = Math.max(0, Math.floor(Number(segmentMinutes) || 0));
  const totalMin = Math.max(0, Math.floor(Number(timedTotalMinutes) || 0));
  const rec = {bg: 'var(--color-success-muted)', fg: 'var(--color-text-success)'};
  const recSolid = {bg: 'var(--color-success)', fg: 'var(--color-on-success)'};
  // ONE_ONLY widths are true proportions: each play is a 20-unit mock, the
  // buffer is bufSec real seconds, then a 10-unit cut-off tail. Adjusting
  // Buffer visibly grows/shrinks the red segment (and shrinks the plays).
  const plays = loopN + 1;
  const playU = 20;
  const tailU = 10;
  const oneTotalU = plays * playU + bufSec + tailU;
  const playsPct = (plays * playU / oneTotalU) * 100;
  const bufferPct = (bufSec / oneTotalU) * 100;
  const cutPct = playsPct + bufferPct;
  const oneDur = `${plays * 2 + 2}s`;
  const playSegs = Array.from({length: plays}, (_, i) => ({
    ...rec,
    id: 'oneOnlyLoops',
    w: (playU / oneTotalU) * 100,
    label: i === 0 ? 'Play 1' : i === plays - 1 ? `Loop ${i} — final` : `Loop ${i}`,
    anim: 'none',
  }));
  const timerMainW = totalMin > 0 ? 90 : 100;
  const segments = m === 'ONE_ONLY'
    ? [
        ...playSegs,
        ...(bufSec > 0 ? [{id: 'oneOnlyBufferSec', w: bufferPct, label: `Buffer ${bufSec}s`, bg: 'var(--color-error-muted)', fg: 'var(--color-text-error)', anim: 'none'}] : []),
        {w: 100 - cutPct, label: 'Cut off', bg: 'var(--color-background-muted)', fg: 'var(--color-text-secondary)', anim: 'none'},
      ]
    : m === 'SPLIT_EACH'
      ? [
          {...rec, id: 'video1', w: 34, label: 'Video 1', anim: 'none'},
          {...recSolid, id: 'video2', w: 33, label: 'Video 2 — new file', anim: 'emNewFile 6s linear infinite'},
          {...rec, id: 'video3', w: 33, label: 'Video 3', anim: 'none'},
        ]
      : splitMin > 0
        ? [
            {...rec, id: 'segmentMinutes', w: timerMainW / 3, label: 'Segment 1', anim: 'none'},
            {...recSolid, id: 'segmentMinutes', w: timerMainW / 3, label: 'Segment 2', anim: 'none'},
            {...rec, id: 'segmentMinutes', w: timerMainW / 3, label: 'Segment 3', anim: 'none'},
            ...(totalMin > 0 ? [{id: 'timedTotalMinutes', w: 100 - timerMainW, label: `Stop · ${totalMin} min`, bg: 'var(--color-error-muted)', fg: 'var(--color-text-error)', anim: 'none'}] : []),
          ]
        : [
            {...rec, w: timerMainW, label: 'Recording across videos — no split', anim: 'none'},
            ...(totalMin > 0 ? [{id: 'timedTotalMinutes', w: 100 - timerMainW, label: `Stop · ${totalMin} min`, bg: 'var(--color-error-muted)', fg: 'var(--color-text-error)', anim: 'none'}] : []),
          ];
  const markers = m === 'ONE_ONLY'
    ? [{pct: playsPct, label: 'last loop ends'}, {pct: cutPct, label: 'CUT', color: 'var(--color-error)', bold: true}]
    : m === 'SPLIT_EACH'
      ? [{pct: 34, label: 'Video 1 ends → Video 2', anim: 'emTickA 6s linear infinite'}, {pct: 67, label: 'Video 2 ends → Video 3', anim: 'emTickB 6s linear infinite'}]
      : splitMin > 0
        ? [{pct: timerMainW / 3, label: 'new segment', anim: 'emTickA 6s linear infinite'}, {pct: (timerMainW / 3) * 2, label: 'new segment', anim: 'emTickB 6s linear infinite'}, ...(totalMin > 0 ? [{pct: timerMainW, label: 'STOP', color: 'var(--color-error)', bold: true}] : [])]
        : totalMin > 0
          ? [{pct: timerMainW, label: 'STOP', color: 'var(--color-error)', bold: true}]
          : [];
  const caption = focusField === 'oneOnlyBufferSec' && m === 'ONE_ONLY'
    ? `Buffer before cutoff ${bufSec}s — the red segment is exactly this long next to each ${playU}s play. Raise it and red grows, the plays shrink.`
    : focusField === 'oneOnlyLoops' && m === 'ONE_ONLY'
      ? `Loops ${loopN} — the pointer plays Play 1, jumps back to the start for each loop, and only enters the buffer after the final play.`
      : focusField === 'oneOnlyRearmMin' && m === 'ONE_ONLY'
        ? 'Re-arm after idle decides when a fresh play may start again after cutoff — it has no segment on this timeline.'
        : focusField === 'segmentMinutes' && m === 'TIMER'
          ? `Segment length ${splitMin} min — a new file is cut on this clock since recording started, whatever the videos do.`
          : focusField === 'timedTotalMinutes' && m === 'TIMER'
            ? totalMin > 0
              ? `Total time limit ${totalMin} min — recording stops for good at the red end, even mid-segment.`
              : 'Total time limit 0 — recording never stops on this clock; segments cut forever.'
            : m === 'ONE_ONLY'
              ? `One video only: video plays ×${plays} total (Play 1 + ${loopN} repeat${loopN === 1 ? '' : 's'}), then a ${bufSec}s buffer — cutoff happens even if a new video starts.`
              : m === 'SPLIT_EACH'
                ? 'Recording cuts at every video end; the next play immediately starts a new file.'
                : splitMin > 0
                  ? `Video ends are ignored — a new segment file is cut every ${splitMin} min since start${totalMin > 0 ? `, and recording stops after ${totalMin} min total` : ''}.`
                  : `Video ends are ignored — one file rolls across everything${totalMin > 0 ? ` until ${totalMin} min total, then stops` : ' with no split'}.`;
  const playAnim = m === 'ONE_ONLY' ? 'emDynSweep linear infinite'
    : m === 'SPLIT_EACH' ? 'emSplitSweep 6s linear infinite' : 'emTimerSweep 6s linear infinite';
  // ONE_ONLY pointer: sweep each play, jump back to 0 at every loop until
  // loops run out, then sweep the buffer to CUT and fade. Time shares are
  // the same proportions as segment widths (tail = 2 time units).
  const animTotal = plays * playU + bufSec + 2;
  let dynStops = '';
  for (let i = 0; i < plays; i += 1) {
    const tEnd = ((i + 1) * playU / animTotal) * 100;
    const lEnd = ((i + 1) * playU / oneTotalU) * 100;
    dynStops += `${tEnd}%{left:calc(${lEnd}% - 3px);opacity:1}`;
    if (i < plays - 1) dynStops += `${tEnd + 0.6}%{left:0;opacity:1}`;
  }
  const tCut = ((plays * playU + bufSec) / animTotal) * 100;
  dynStops += `${tCut}%{left:calc(${cutPct}% - 3px);opacity:1}${Math.min(100, tCut + 4)}%{left:calc(${cutPct}% - 3px);opacity:1}${Math.min(100, tCut + 8)}%{left:calc(${cutPct}% - 3px);opacity:0}100%{left:0;opacity:0}`;
  const timerEndPct = timerMainW;
  const marker = (mk) => (
    <div key={`${mk.pct}-${mk.label}`} className="em-anim" style={{position: 'absolute', left: `${mk.pct}%`, top: 0, transform: 'translateX(-50%)', textAlign: 'center', animation: mk.anim || 'none', animationDuration: mk.dur}}>
      <div style={{width: 2, height: 8, margin: '0 auto', background: mk.color || 'var(--color-success)'}} />
      <Text type="supporting" size="xsm" weight={mk.bold ? 'bold' : 'normal'}>{mk.label}</Text>
    </div>
  );
  return (
    <div style={{pointerEvents: 'none'}}>
      <style>{`
        @keyframes emDynSweep {0%{left:0;opacity:1}${dynStops}}
        @keyframes emSplitSweep {0%{left:0;opacity:1}28%{left:calc(34% - 3px);opacity:1}34%{left:calc(34% - 3px);opacity:1}40%{left:calc(37% - 3px);opacity:1}62%{left:calc(67% - 3px);opacity:1}68%{left:calc(67% - 3px);opacity:1}74%{left:calc(70% - 3px);opacity:1}94%{left:calc(100% - 3px);opacity:1}100%{left:calc(100% - 3px);opacity:0}}
        @keyframes emTimerSweep {0%{left:0;opacity:1}92%{left:calc(${timerEndPct}% - 3px);opacity:1}97%{left:calc(${timerEndPct}% - 3px);opacity:0}100%{left:0;opacity:0}}
        @keyframes emTickA {0%,28%{opacity:.25}34%,44%{opacity:1}50%,100%{opacity:.25}}
        @keyframes emTickB {0%,60%{opacity:.25}66%,76%{opacity:1}82%,100%{opacity:.25}}
        @keyframes emNewFile {0%,32%{opacity:.35}38%,92%{opacity:1}100%{opacity:.35}}
        @media (prefers-reduced-motion: reduce) {.em-anim{animation:none !important}}
      `}</style>
      <VStack gap={1}>
        <Text type="label">Video-end timeline preview</Text>
        <div style={{position: 'relative', display: 'flex', height: 30, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--color-border)'}}>
          {segments.map((s, i) => (
            <div key={i} className="em-anim" style={{width: `${s.w}%`, background: s.bg, color: s.fg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: focusField === s.id ? 700 : 600, whiteSpace: 'nowrap', overflow: 'hidden', animation: s.anim, opacity: focusField && s.id && focusField !== s.id ? 0.4 : 1, boxShadow: focusField === s.id ? 'inset 0 0 0 2px var(--color-border-success)' : 'none', transition: 'width .25s ease, opacity .15s ease'}}>
              {s.w >= 8 ? s.label : ''}
            </div>
          ))}
          <div className="em-anim" style={{position: 'absolute', top: 0, bottom: 0, width: 3, zIndex: 2, background: 'var(--color-text-primary)', borderRadius: 2, animation: playAnim, animationDuration: m === 'ONE_ONLY' ? oneDur : undefined}} />
        </div>
        {markers.length > 0 && <div style={{position: 'relative', height: 34}}>{markers.map(marker)}</div>}
        <Text type="supporting">{caption}</Text>
      </VStack>
    </div>
  );
}

// Mockup of the selected On Pause behaviour: recording reaches a pause
// point, then the chosen outcome plays out — stop now / wait-then-stop
// (grey no-playback gap if the wait expires) / keep recording through
// the pause (grey paused segment) / ask and await the answer (timeline
// ends on the prompt, recording still running).
function PauseModeMockup({mode, graceSec, promptTimeoutSec, focusField}) {
  const m = ['STOP_NOW', 'WAIT_X', 'KEEP', 'PROMPT'].includes(mode) ? mode : 'STOP_NOW';
  const grace = Math.max(0, Math.floor(Number(graceSec) || 0));
  const promptSec = Math.max(0, Math.floor(Number(promptTimeoutSec) || 0));
  const rec = {bg: 'var(--color-success-muted)', fg: 'var(--color-text-success)'};
  const stopped = {bg: 'var(--color-error-muted)', fg: 'var(--color-text-error)'};
  const waiting = {bg: 'var(--color-warning-muted)', fg: 'var(--color-text-warning)'};
  // Grey hatched = nothing playing (video paused / stopped gap).
  const empty = {
    bg: 'var(--color-background-muted)',
    fg: 'var(--color-text-secondary)',
    bgImage: 'repeating-linear-gradient(45deg, var(--color-border) 0 1px, transparent 1px 7px)',
  };
  // WAIT_X widths are true proportions against 20-unit mock recording /
  // no-playback / resumed stretches: the yellow Wait segment is exactly
  // graceSec long next to them, so stepping Wait grows/shrinks it for real.
  const waitTotalU = 20 + grace + 20 + 20;
  const graceW = (grace / waitTotalU) * 100;
  const waitRecW = (20 / waitTotalU) * 100;
  const waitGapW = (20 / waitTotalU) * 100;
  const keepRecW = 26;
  const keepPausedW = 38;
  const segments = m === 'STOP_NOW'
    ? [
        {...rec, w: 32, label: 'Recording'},
        {...stopped, w: 68, label: 'Stopped'},
      ]
    : m === 'WAIT_X'
      ? [
          {...rec, w: waitRecW, label: 'Recording'},
          {...waiting, id: 'pauseGraceSec', w: graceW, label: `Wait ${grace}s — still recording`},
          {...empty, w: waitGapW, label: 'No playback — stopped'},
          {...rec, w: 100 - waitRecW - graceW - waitGapW, label: 'Recording resumes'},
        ]
      : m === 'KEEP'
        ? [
            {...rec, w: keepRecW, label: 'Recording'},
            {...empty, w: keepPausedW, label: 'Paused — still recording'},
            {...rec, w: 100 - keepRecW - keepPausedW, label: 'Recording resumes'},
          ]
        : [
            {...rec, w: 26, label: 'Recording'},
            {...waiting, id: 'promptTimeoutSec', w: 74, label: `Ask — auto-keep in ${promptSec}s`},
          ];
  const markers = m === 'STOP_NOW'
    ? [{pct: 32, label: 'pause → stop'}]
    : m === 'WAIT_X'
      ? [
          {pct: waitRecW, label: 'pause'},
          {pct: waitRecW + graceW + waitGapW, label: 'You resume'},
        ]
      : m === 'KEEP'
        ? [
            {pct: keepRecW, label: 'pause'},
            {pct: keepRecW + keepPausedW, label: 'You resume'},
          ]
        : [{pct: 26, label: 'pause → ask'}];
  const caption = focusField === 'pauseGraceSec' && m === 'WAIT_X'
    ? `Wait before stopping ${grace}s — the yellow segment is exactly this long; recording rolls through it and stops only if nothing resumes by its end. Raise it and yellow grows.`
    : focusField === 'promptTimeoutSec' && m === 'PROMPT'
      ? `Prompt auto-keep delay ${promptSec}s — an unanswered prompt keeps recording after this long.`
      : m === 'STOP_NOW'
        ? `Recording stops as soon as playback pauses (red segment) — resuming playback later starts a new recording.`
        : m === 'WAIT_X'
          ? `Recording keeps rolling for ${grace}s of pause — you may resume any time during the wait and the same recording continues. If the wait runs out, the solid pointer stops and recording stops; the ghost pointer shows time passing with no playback until you resume at the end of the grey gap.`
          : m === 'KEEP'
            ? 'Recording keeps rolling straight through the pause — the grey segment is video paused but still recording. Resume any time; the same file never breaks.'
            : `A prompt appears when playback pauses and recording continues awaiting your answer; if nobody answers, it auto-keeps recording after ${promptSec}s. The timeline ends on the prompt — there is no resume segment.`;
  const playAnim = m === 'STOP_NOW'
    ? 'pmStopSweep 6s linear infinite'
    : m === 'PROMPT'
      ? 'pmPromptSweep 6s linear infinite'
      : m === 'WAIT_X'
        ? 'pmWaitSweep 6s linear infinite'
        : 'pmSweep 6s linear infinite';
  // WAIT_X pointers: solid pointer stops when the wait runs out; a ghost
  // pointer traverses the no-playback gap, vanishes at 'You resume', and
  // the solid pointer warps to the Recording-resumes start. Percentages
  // are dynamic because the wait segment width scales with graceSec.
  const waitEndPct = waitRecW + graceW;
  const gapEndPct = waitEndPct + waitGapW;
  const tPause = (20 / waitTotalU) * 100;
  const tWaitEnd = ((20 + grace) / waitTotalU) * 100;
  const tGapEnd = ((40 + grace) / waitTotalU) * 100;
  const waitKeyframes = `
    @keyframes pmWaitSweep {0%{left:0;opacity:1}${tPause}%{left:calc(${waitRecW}% - 3px);opacity:1}${tWaitEnd}%{left:calc(${waitEndPct}% - 3px);opacity:1}${tGapEnd}%{left:calc(${waitEndPct}% - 3px);opacity:1}${Math.min(100, tGapEnd + 0.8)}%{left:calc(${gapEndPct}% - 3px);opacity:1}95%{left:calc(100% - 3px);opacity:1}98%{left:calc(100% - 3px);opacity:0}100%{left:0;opacity:0}}
    @keyframes pmWaitGhost {0%{left:calc(${waitEndPct}% - 3px);opacity:0}${tWaitEnd}%{left:calc(${waitEndPct}% - 3px);opacity:0}${Math.min(100, tWaitEnd + 2)}%{left:calc(${waitEndPct}% - 3px);opacity:.55}${tGapEnd}%{left:calc(${gapEndPct}% - 3px);opacity:.55}${Math.min(100, tGapEnd + 3)}%{left:calc(${gapEndPct}% - 3px);opacity:0}100%{left:calc(${gapEndPct}% - 3px);opacity:0}}`;
  
  return (
    <div style={{pointerEvents: 'none'}}>
      <style>{`
        @keyframes pmSweep {0%{left:0;opacity:1}92%{left:calc(100% - 3px);opacity:1}97%{left:calc(100% - 3px);opacity:0}100%{left:0;opacity:0}}
        @keyframes pmStopSweep {0%{left:0;opacity:1}26%{left:calc(32% - 3px);opacity:1}68%{left:calc(32% - 3px);opacity:1}78%{left:calc(32% - 3px);opacity:0}100%{left:0;opacity:0}}
        @keyframes pmPromptSweep {0%{left:0;opacity:1}24%{left:calc(26% - 3px);opacity:1}88%{left:calc(100% - 3px);opacity:1}94%{left:calc(100% - 3px);opacity:0}100%{left:0;opacity:0}}
        @media (prefers-reduced-motion: reduce) {.pm-anim{animation:none !important}}
        ${waitKeyframes}
      `}</style>
      <VStack gap={1}>
        <Text type="label">Pause timeline preview</Text>
        <div style={{position: 'relative', display: 'flex', height: 30, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--color-border)'}}>
          {segments.map((s, i) => (
            <div key={i} style={{width: `${s.w}%`, backgroundColor: s.bg, backgroundImage: s.bgImage || 'none', color: s.fg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: focusField === s.id ? 700 : 600, whiteSpace: 'nowrap', overflow: 'hidden', opacity: focusField && s.id && focusField !== s.id ? 0.4 : 1, boxShadow: focusField === s.id ? 'inset 0 0 0 2px var(--color-border-success)' : 'none', transition: 'width .25s ease, opacity .15s ease'}}>
              {s.w >= 8 ? s.label : (s.id === 'pauseGraceSec' ? `${grace}s` : '')}
            </div>
          ))}
          <div className="pm-anim" style={{position: 'absolute', top: 0, bottom: 0, width: 3, background: 'var(--color-text-primary)', borderRadius: 2, animation: playAnim}} />
          {m === 'WAIT_X' && (
            <div className="pm-anim" style={{position: 'absolute', top: 0, bottom: 0, width: 3, background: 'var(--color-text-secondary)', borderRadius: 2, animation: 'pmWaitGhost 6s linear infinite'}} />
          )}
        </div>
        <div style={{position: 'relative', height: 34}}>
          {markers.map((mk) => (
            <div key={`${mk.pct}-${mk.label}`} style={{position: 'absolute', left: `${mk.pct}%`, top: 0, transform: 'translateX(-50%)', textAlign: 'center'}}>
              <div style={{width: 2, height: 8, margin: '0 auto', background: 'var(--color-success)'}} />
              <Text type="supporting" size="xsm" weight="bold">{mk.label}</Text>
            </div>
          ))}
        </div>
        <Text type="supporting">{caption}</Text>
      </VStack>
    </div>
  );
}

const TEST_SAMPLES = [
  // MDN first: reliably reachable; the Google bucket can be blocked by
  // network filters / Brave Shields, which silently dead-ends playback.
  'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
  'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
  'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4',
  'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4',
];
const TEST_CAP_SEC = 240; // ~4 minutes, same synthetic-end cap as test-page.js

// Inline mockup test player (General tab): plays sample videos and drives
// the background automation with OBS-AUTO events for real, like test-page.
function InlineTestPlayer({locked = false}) {
  const videoRef = useRef(null);
  const capFiredRef = useRef(false);
  const adTimerRef = useRef(null);
  const [sampleIdx, setSampleIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [adRemaining, setAdRemaining] = useState(null);
  const [evlog, setEvlog] = useState([]);
  const [bgStatus, setBgStatus] = useState(null);

  function sendBg(msg) {
    if (!HAS_CHROME) return;
    try {
      const p = chrome.runtime.sendMessage(msg);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* context gone; ignore */ }
  }
  function sendEvent(eventName, extra) {
    if (locked) return; // offline: native controls may play, automation stays silent
    sendBg({type: 'OBS-AUTO', event: eventName, videoId: 'test-player', ...(extra || {})});
  }
  function log(msg) {
    setEvlog((prev) => [`${new Date().toLocaleTimeString()} ${msg}`, ...prev].slice(0, 30));
  }
  function timePos() {
    const v = videoRef.current;
    if (!v) return '';
    const d = Number.isFinite(v.duration) ? v.duration.toFixed(0) : '?';
    return ` t=${v.currentTime.toFixed(1)}s / ${d}s`;
  }

  // Shared by the native ended event, the 4-minute cap and Simulate end.
  function handleEnded() {
    try { videoRef.current?.pause(); } catch { /* ignore */ }
    setIsPlaying(false);
    log(`ended${timePos()}`);
    sendEvent('ENDED');
  }
  function handlePlay() {
    setIsPlaying(true);
    log(`play${timePos()}`);
    sendEvent('PLAY');
  }
  function handlePause() {
    setIsPlaying(false);
    log(`pause${timePos()}`);
    sendEvent('PAUSE');
  }
  function handleTimeUpdate() {
    const v = videoRef.current;
    if (!capFiredRef.current && v && v.currentTime >= TEST_CAP_SEC) {
      capFiredRef.current = true;
      log('cap: synthetic ENDED @4:00 (simulated true end for long videos)');
      handleEnded();
    }
  }
  function playOrLog(v) {
    const p = v.play();
    if (p && typeof p.catch === 'function') {
      p.catch((e) => log(`play failed: ${e?.name || ''} ${e?.message || e} — try Next sample`));
    }
  }
  function handleError() {
    const err = videoRef.current?.error;
    log(`video error (code ${err?.code ?? '?'}): ${err?.message || 'failed to load'} — try Next sample`);
  }
  function togglePlay() {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused || v.ended) {
      playOrLog(v);
    } else {
      v.pause();
    }
  }
  function simulateAd() {
    if (adTimerRef.current) return;
    let remaining = 5;
    setAdRemaining(remaining);
    log('simulate ad: started (5s)');
    sendEvent('AD_START');
    adTimerRef.current = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(adTimerRef.current);
        adTimerRef.current = null;
        setAdRemaining(null);
        log('simulate ad: ended');
        sendEvent('AD_END');
        return;
      }
      setAdRemaining(remaining);
      sendEvent('AD_TICK', {remainingSec: remaining});
    }, 1000);
  }
  function nextSample() {
    const next = (sampleIdx + 1) % TEST_SAMPLES.length;
    setSampleIdx(next);
    capFiredRef.current = false;
    const v = videoRef.current;
    if (v) {
      v.src = TEST_SAMPLES[next];
      playOrLog(v);
    }
    log(`next: ${TEST_SAMPLES[next]}`);
  }
  function resetPlayer() {
    capFiredRef.current = false;
    if (adTimerRef.current) {
      clearInterval(adTimerRef.current);
      adTimerRef.current = null;
      setAdRemaining(null);
      sendEvent('AD_END');
    }
    sendBg({type: 'OBS-AUTO-REARM'});
    log('reset: re-arm requested, cap reset');
  }
  function simulateEnd() {
    log('simulate end: synthetic ENDED');
    handleEnded();
  }

  // Automation status poll (same shape test-page bglogRender renders).
  useEffect(() => {
    let alive = true;
    async function poll() {
      const res = await send('OBS-AUTO-STATUS');
      if (alive) setBgStatus(res ?? null);
    }
    poll();
    const id = setInterval(poll, 2000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  // Stop a running simulated ad if the player unmounts mid-break.
  useEffect(() => () => {
    if (adTimerRef.current) clearInterval(adTimerRef.current);
  }, []);

  const statusLines = !bgStatus
    ? ['(no automation status — is the extension loaded with background running?)']
    : [
        `phase=${bgStatus.phase} owned=${bgStatus.owned} foreign=${bgStatus.foreign}`,
        `obs=${JSON.stringify(bgStatus.status)}`,
        '--- automation decisions (newest last) ---',
        ...(bgStatus.dryLog || []).map((e) => `${new Date(e.ts).toLocaleTimeString()} ${e.event} -> ${e.decision}`),
      ];
  const monoStyle = {
    fontFamily: 'monospace',
    fontSize: 12,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    background: 'var(--color-background-muted)',
    border: '1px solid var(--color-border)',
    borderRadius: 8,
    padding: 8,
    maxHeight: 220,
    overflow: 'auto',
  };

  return (
    <VStack gap={2}>
      <div style={{position: 'relative'}}>
        <video
          ref={videoRef}
          src={TEST_SAMPLES[sampleIdx]}
          controls
          preload="auto"
          width="100%"
          style={{width: '100%', display: 'block', borderRadius: 8, background: 'var(--color-background-muted)'}}
          onPlay={handlePlay}
          onPause={handlePause}
          onEnded={handleEnded}
          onError={handleError}
          onTimeUpdate={handleTimeUpdate}
        />
        {adRemaining != null && (
          <div style={{position: 'absolute', top: 8, right: 8, padding: '2px 8px', borderRadius: 999, background: 'var(--color-background)', border: '1px solid var(--color-border)', color: 'var(--color-text-primary)', fontSize: 12, pointerEvents: 'none'}}>
            {`Simulated ad 0:0${adRemaining}`}
          </div>
        )}
      </div>
      <HStack gap={2} wrap="wrap">
        <Button label={isPlaying ? 'Pause' : 'Play'} isDisabled={locked} onClick={togglePlay} />
        <Button label="Simulate Ad" isDisabled={locked || adRemaining != null} onClick={simulateAd} />
        <Button label="Next sample" isDisabled={locked} onClick={nextSample} />
        <Button label="Simulate end" isDisabled={locked} onClick={simulateEnd} />
        <Button label="Reset" isDisabled={locked} onClick={resetPlayer} />
      </HStack>
      <Text type="label">Player events</Text>
      <div style={monoStyle}>{evlog.length > 0 ? evlog.join('\n') : '(no player events yet — press Play)'}</div>
      <Text type="label">Automation status</Text>
      <div style={monoStyle}>{statusLines.join('\n')}</div>
    </VStack>
  );
}

function Options() {
  const showToast = useToast();
  const {slug, setSlug} = useTheme();
  const [settings, setSettingsState] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [tab, setTab] = useState('general');
  const [focusField, setFocusField] = useState(null); // ad-timing field being edited
  // null = not tested yet; otherwise checking | connected | offline | dry
  const [connStatus, setConnStatus] = useState(null);
  const [connText, setConnText] = useState('');
  const [busy, setBusy] = useState(false);
  const [diagSteps, setDiagSteps] = useState(null);
  const [guide, setGuide] = useState([]);
  const [headline, setHeadline] = useState('');
  const settingsRef = useRef(null);
  settingsRef.current = settings;
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;

  async function runTest() {
    setConnStatus('checking');
    const res = await send('OBS-AUTO-TEST');
    if (res?.dry) {
      setConnStatus('dry');
      setConnText('Dry-run: no OBS call made.');
    } else if (res?.ok) {
      setConnStatus('connected');
      setConnText('Connected to OBS.');
    } else {
      setConnStatus('offline');
      setConnText(`Failed: ${res?.error ?? 'unknown error'}`);
    }
    return res;
  }

  async function save(key, value) {
    try {
      await setSettings({[key]: value}, SETTINGS_STORE);
      setSettingsState((s) => ({...s, [key]: value}));
      showToast({body: 'Settings saved', uniqueID: `save-${key}`});
      // Auto-connect: retest right after connection fields change.
      if (key === 'obsUrl' || key === 'obsPassword') await runTest();
    } catch (e) {
      showToast({body: `Save failed: ${e?.message ?? e}`, uniqueID: `save-${key}`});
    }
  }

  // Auto-connect on page open.
  useEffect(() => {
    getSettings(SETTINGS_STORE).then((s) => {
      setSettingsState(s);
      runTest();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Live lock/unlock: poll STATUS so closing/opening OBS while this page
  // stays open flips the lock within seconds (no badge flicker: STATUS
  // snapshot, not a fresh test).
  useEffect(() => {
    const id = setInterval(async () => {
      const res = await send('OBS-AUTO-STATUS');
      if (!res?.status) return;
      if (settingsRef.current?.dryRun === true) setConnStatus('dry');
      else if (!busy) setConnStatus(res.status.connected ? 'connected' : 'offline');
    }, 5000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  async function runDiagnostics(knownTestRes) {
    const eff = (key) => draftsRef.current[key] ?? settingsRef.current?.[key] ?? '';
    const steps = [
      {id: 'url', label: 'WebSocket URL format', status: 'checking', detail: ''},
      {id: 'reachable', label: 'OBS WebSocket server reachable', status: 'pending', detail: ''},
      {id: 'password', label: 'Password saved', status: 'pending', detail: ''},
      {id: 'extension', label: 'Extension handshake (auth)', status: 'pending', detail: ''},
    ];
    const publish = () => setDiagSteps(steps.map((s) => ({...s})));
    publish();
    const setStep = (id, patch) => {
      Object.assign(steps.find((s) => s.id === id), patch);
      publish();
    };
    const guides = [];

    // 1. URL format
    let parsed = null;
    try {
      parsed = new URL(eff('obsUrl'));
      if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') parsed = null;
    } catch { parsed = null; }
    if (parsed) {
      setStep('url', {status: 'pass', detail: parsed.toString()});
    } else {
      setStep('url', {status: 'fail', detail: `“${eff('obsUrl')}” is not a ws:// or wss:// URL`});
      guides.push('Fix the URL format — default is ws://127.0.0.1:4455 (OBS default port 4455).');
    }

    // 2. Reachable?
    if (!parsed) {
      setStep('reachable', {status: 'warn', detail: 'Skipped — fix the URL first'});
    } else {
      setStep('reachable', {status: 'checking'});
      const probe = await probeWebSocket(parsed.toString());
      if (probe.ok) {
        setStep('reachable', {status: 'pass', detail: 'OBS answered on this address'});
      } else {
        setStep('reachable', {status: 'fail', detail: probe.detail});
        guides.push('Fastest fix: download the auto-fix script below, close OBS, run it (choose Y), restart OBS, then Connect OBS. Manual way: In OBS Studio: Tools → WebSocket Server Settings → tick “Enable WebSocket server”, port 4455 → OK. Then restart OBS if you just enabled it for the first time, and allow OBS through any firewall prompt. Use ws://127.0.0.1:4455 rather than localhost — localhost can resolve to IPv6 ::1 first, which OBS does not listen on.');
      }
    }

    // 3. Password present?
    if (String(eff('obsPassword')).length > 0) {
      setStep('password', {status: 'pass', detail: 'A password is saved'});
    } else {
      setStep('password', {status: 'warn', detail: 'No password saved — fill this if OBS has one set'});
    }

    // 4. Extension handshake
    setStep('extension', {status: 'checking'});
    const res = knownTestRes ?? (await send('OBS-AUTO-TEST'));
    if (res?.dry) {
      setStep('extension', {status: 'warn', detail: 'Dry-run is on — no real OBS call was made'});
      guides.push('Turn Dry-run off, then press Connect OBS again.');
    } else if (res?.ok) {
      setStep('extension', {status: 'pass', detail: 'Authenticated and connected'});
    } else {
      const reachable = steps.find((s) => s.id === 'reachable');
      const suffix = reachable?.status === 'fail' ? ' — expected while OBS is unreachable, fix that first' : '';
      setStep('extension', {status: 'fail', detail: `${res?.error ?? 'unknown error'}${suffix}`});
      if (reachable?.status === 'pass') {
        guides.push('OBS answered but the handshake failed — almost always a password mismatch. Copy the password again from OBS → Tools → WebSocket Server Settings (exact characters, no trailing spaces), paste it above, and press Connect OBS. OBS 28 or newer is required (obs-websocket v5).');
      }
    }

    setGuide(guides);
    const firstFail = steps.find((s) => s.status === 'fail');
    const headlines = {
      url: 'Likely cause: the URL itself is malformed — fix it first, everything else depends on it.',
      reachable: 'Likely cause: OBS is not answering on this address at all. Until this passes, no password or login check can run — your saved password is not the problem yet.',
      extension: 'Likely cause: OBS answers, but the login handshake fails — follow the fix steps below.',
    };
    setHeadline(
      firstFail
        ? headlines[firstFail.id]
        : steps.some((s) => s.status === 'warn')
          ? 'Connection path is mostly OK — fix the warnings below.'
          : 'All checks passed.',
    );
    return res;
  }

  // Persist typed-but-unsaved connection fields before testing, so the
  // background never tests a stale URL/password from storage.
  async function commitConnectionDrafts() {
    const pending = ['obsUrl', 'obsPassword'].filter((k) => draftsRef.current[k] !== undefined);
    for (const key of pending) {
      await setSettings({[key]: draftsRef.current[key]}, SETTINGS_STORE);
      setSettingsState((s) => ({...s, [key]: draftsRef.current[key]}));
    }
  }

  // One click: commit typed connection fields, test, auto-diagnose on failure.
  async function connectObs() {
    setBusy(true);
    setDiagSteps(null);
    setGuide([]);
    try {
      await commitConnectionDrafts();
      const res = await runTest();
      if (res?.ok) {
        showToast({body: 'Connected to OBS', uniqueID: 'obs-connect'});
      } else {
        await runDiagnostics(res);
      }
    } finally {
      setBusy(false);
    }
  }

  async function diagnoseOnly() {
    setBusy(true);
    try {
      await commitConnectionDrafts();
      await runDiagnostics();
    } finally {
      setBusy(false);
    }
  }

  // Browser pages cannot run scripts or write OBS config files, so the
  // auto-fix lives in diagnose.cmd; this downloads that packaged script.
  async function downloadFixScript() {
    if (!HAS_CHROME) {
      showToast({body: 'Auto-fix script download is available in the installed extension', uniqueID: 'fixdl'});
      return;
    }
    try {
      const res = await fetch(chrome.runtime.getURL('diagnose.cmd'));
      const text = await res.text();
      const blob = new Blob([text], {type: 'text/plain'});
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'diagnose.cmd';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      showToast({body: 'diagnose.cmd downloaded — close OBS, run it, choose Y, restart OBS', uniqueID: 'fixdl'});
    } catch (e) {
      showToast({body: `Download failed: ${e?.message ?? e}`, uniqueID: 'fixdl'});
    }
  }

  if (!settings) return null;

  const activeTab = TABS.find((t) => t.value === tab);
  // Locked when OBS is offline, or when the popup toggle is off (unless
  // dry-run rehearsal). Connection fields stay editable — they are how the
  // user reconnects.
  const locked = connStatus === 'offline' || (settings.enabled === false && !settings.dryRun);
  const connBadge = {
    checking: ['info', 'Checking…'],
    connected: ['success', 'Connected'],
    offline: ['error', 'Offline'],
    dry: ['warning', 'Dry-run'],
  }[connStatus];

  return (
    <VStack gap={4} padding={4} style={{maxWidth: 760, marginInline: 'auto'}}>
      <VStack gap={1}>
        <HStack gap={2} vAlign="center">
          {LOGO_URL && <img src={LOGO_URL} alt="" width={40} height={40} style={{borderRadius: 8}} />}
          <Heading level={1}>OBS Reel Sync — Settings</Heading>
          <Badge variant="info" label={`v${VERSION}`} />
        </HStack>
        <Text type="supporting">
          Changes save immediately (text fields save on Enter) and apply to the popup and
          background automation right away.
        </Text>
        {locked && (
          <Text type="supporting">
            {connStatus === 'offline'
              ? 'OBS is offline — settings are locked until it reconnects. Open the Connection tab, fix the URL/password if needed, and press Connect OBS.'
              : 'OBS Reel Sync is turned off in the popup — settings are locked until it is turned back on (enabling Dry-run also unlocks them).'}
          </Text>
        )}
      </VStack>

      <HStack gap={2} vAlign="end" wrap="wrap">
        <Selector
          label="Theme"
          options={Object.keys(themes).map((s) => ({value: s, label: THEME_LABELS[s] ?? s}))}
          value={slug}
          onChange={setSlug}
          isDisabled={locked}
          disabledMessage="Settings locked — reconnect OBS or re-enable OBS Reel Sync in the popup"
          width={240}
        />
      </HStack>

      <TabList
        role="tablist"
        value={tab}
        onChange={setTab}
        hasDivider
      >
        {TABS.map((t) => (
          <Tab
            key={t.value}
            value={t.value}
            label={t.label}
            icon={<Icon icon={t.icon} size="sm" />}
            panelId={`panel-${t.value}`}
            endContent={
              t.value === 'connection' && connStatus === 'connected' ? (
                <Badge variant="success" label="Connected" />
              ) : t.value === 'connection' && connStatus === 'offline' ? (
                <Badge variant="error" label="Offline" />
              ) : undefined
            }
          />
        ))}
      </TabList>

      <div id={`panel-${tab}`} role="tabpanel">
        <VStack gap={4}>
          {tab === 'connection' && (
            <VStack gap={3}>
              <Heading level={2}>OBS WebSocket</Heading>
              <Text type="supporting">
                In OBS: Tools → WebSocket Server Settings → enable the server and set a
                password, then match URL + password here. Connect OBS runs the full check:
                save, test, and — on failure — automatic diagnosis with fix steps.
              </Text>
              {OBS_FIELDS.map((field) => (
                <Field
                  key={field[0]}
                  field={field}
                  settings={settings}
                  drafts={drafts}
                  setDrafts={setDrafts}
                  save={save}
                />
              ))}
              <HStack gap={2} vAlign="center" wrap="wrap">
                <Button label="Connect OBS" variant="primary" isLoading={busy} onClick={connectObs} />
                <Button label="Run diagnostics" isDisabled={busy} onClick={diagnoseOnly} />
                {connBadge && <Badge variant={connBadge[0]} label={connBadge[1]} />}
              </HStack>
              <div role="status" aria-live="polite">
                {connText && <Text type="supporting">{connText}</Text>}
              </div>

              {diagSteps && (
                <VStack gap={2}>
                  <Text type="label">Diagnostics</Text>
                  {headline && <Text weight="semibold">{headline}</Text>}
                  {guide.length > 0 && (
                    <Card padding={3}>
                      <VStack gap={2}>
                        <Text weight="semibold">How to fix</Text>
                        {guide.map((line, i) => (
                          <Text key={i} type="supporting">{line}</Text>
                        ))}
                        {diagSteps.find((s) => s.id === 'reachable')?.status === 'fail' && (
                          <Button label="Download auto-fix script" onClick={downloadFixScript} />
                        )}
                      </VStack>
                    </Card>
                  )}
                  {diagSteps.map((step) => (
                    <HStack key={step.id} gap={2} vAlign="start">
                      <Badge variant={STEP_BADGE[step.status][0]} label={STEP_BADGE[step.status][1]} />
                      <VStack gap={0}>
                        <Text weight="medium">{step.label}</Text>
                        {step.detail && <Text type="supporting">{step.detail}</Text>}
                      </VStack>
                    </HStack>
                  ))}
                </VStack>
              )}
            </VStack>
          )}

          {activeTab.sections.map((title, i) => (
            <span key={title}>
              <SectionBlock
                section={SECTIONS.find((s) => s.title === title)}
                settings={settings}
                drafts={drafts}
                setDrafts={setDrafts}
                save={save}
                onFieldFocus={setFocusField}
                onFieldBlur={() => setFocusField(null)}
                locked={locked}
                header={
                  title === 'On Start' ? (
                    <StartModeMockup
                      delaySec={settings.startDelaySec}
                      holdSec={settings.playbackHoldSec}
                      scope={settings.startScope}
                      minSec={settings.minDurationSec}
                      focusField={focusField}
                    />
                  ) : title === 'On End' ? (
                    <EndModeMockup
                      mode={settings.endScope}
                      loops={settings.oneOnlyLoops}
                      bufferSec={settings.oneOnlyBufferSec}
                      segmentMinutes={settings.segmentMinutes}
                      timedTotalMinutes={settings.timedTotalMinutes}
                      focusField={focusField}
                    />
                  ) : title === 'On Pause' ? (
                    <PauseModeMockup
                      mode={settings.pauseMode}
                      graceSec={settings.pauseGraceSec}
                      promptTimeoutSec={settings.promptTimeoutSec}
                      focusField={focusField}
                    />
                  ) : null
                }
                footer={
                  title === 'Ads' ? (
                    <AdTimelineMockup
                      pauseDelay={settings.adPauseDelaySec}
                      resumeEarly={settings.resumeEarlySec}
                      mode={settings.adsMode}
                      focusField={focusField}
                    />
                  ) : title === 'Test player' ? (
                    <InlineTestPlayer locked={locked} />
                  ) : null
                }
              />
            </span>
          ))}
        </VStack>
      </div>

      <Divider />
      <Card padding={3}>
        <VStack gap={2}>
          <HStack gap={1} vAlign="center">
            <Icon icon="info" size="sm" />
            <Heading level={2}>About</Heading>
          </HStack>
          <HStack gap={3} vAlign="center">
            {LOGO_URL && <img src={LOGO_URL} alt="" width={48} height={48} style={{borderRadius: 8}} />}
            <VStack gap={0}>
              <Text weight="semibold">OBS Reel Sync</Text>
              <Text type="supporting">Version {VERSION}</Text>
              <Text type="supporting">Author: OBS Reel Sync Project</Text>
              <Text type="supporting">Starts and stops OBS Studio recording from browser video playback (OBS WebSocket v5).</Text>
            </VStack>
          </HStack>
        </VStack>
      </Card>
    </VStack>
  );
}

createRoot(document.getElementById('root')).render(
  <ThemeProvider>
    <Options />
  </ThemeProvider>,
);
