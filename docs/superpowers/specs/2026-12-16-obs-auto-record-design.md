# OBS Auto Start/Stop Recording — Design (Way A)

Date: 2026-12-16. Status: awaiting owner approval. Nothing gets built until approved.

## 1. Intent and why

Local-install Chrome/Brave extension (unpacked, Manifest V3) that starts and stops
OBS Studio recording automatically, driven by video playback in the browser.

Owner's core need: recording should follow what the viewer actually watches.
True finish (video reaches the end) stops recording. Mid-way pause/stop is
treated per user setting, not mistaken for a finish. Everything is adjustable;
there is no fixed behavior.

## 2. Goals

- Watch `<video>` playback on any website (generic detection, not YouTube-only).
- Tell "truly finished" apart from "paused/stopped in the middle":
  `ended` event (or time ≈ duration) = finished; `pause` with time < duration
  = mid-way; tab closed/navigated = abandoned.
- On play: start (or resume) OBS recording. On finish/pause/abandon: act per settings.
- Talk to OBS on the same PC via obs-websocket (OBS 28+ has it built in;
  user enables WebSocket server + sets password).
- Settings page holds every behavior choice (pause, playlist, ads, master mode).
- Popup shows status + master switch + connection test.
- Dry-run test mode + bundled test page with ~4-minute sample video that waits
  for the user to press play. No real OBS calls in dry-run; it logs
  "WOULD start/stop/pause/resume" with timestamps.

## 3. Non-goals / anti-goals

- No cloud, no account, no second PC. Localhost only.
- No video editing, no file naming magic beyond OBS defaults (v1).
- No Firefox/Safari, no mobile.
- No downloading or bypassing DRM (Netflix etc. detection is best-effort).
- No fixed-behavior build (Way B rejected by owner) and no extra PC helper
  program (Way C rejected as overkill for v1).
- Failure = mistaking a toilet-break pause for a finish and killing footage,
  or stopping a manually started recording the user wanted to keep.

## 4. Constraints

- OBS must be running with Tools → WebSocket Server Settings enabled
  (default `ws://localhost:4455` + password). Extension stores URL/password in
  `chrome.storage.local`.
- MV3 background service worker can sleep: all wait-timers (pause grace,
  playlist gap, ad buffers, max-file cut) must use `chrome.alarms`, not
  `setTimeout` alone.
- Content scripts observe dynamically added videos (`MutationObserver`) and
  throttle `timeupdate`.
- YouTube ad detection is reliable (`.ad-showing` / ad countdown). Non-YouTube
  ad detection is best-effort; default ad-pause logic only guarantees YouTube.
- Test video: remote public sample capped at 4:00 by script (keeps extension
  small; needs internet for the test page). Random pick from 2–3 sample URLs.

## 5. Approaches considered

- **Way A — one extension + settings page (PICKED).** Content script watches
  videos, background runs rules engine, talks to OBS. All pause/playlist/ad
  choices are settings. Cause: covers every "let user choose" answer in one
  install. Trade-off: biggest settings UI (~5 groups), longer build.
- **Way B — fixed behavior, no settings.** Play = start, true end = stop.
  Rejected: ignores everything the owner asked to be configurable.
- **Way C — extension + PC helper program.** More power (file naming, etc.).
  Rejected: two installs, double bugs, not needed for v1.

## 6. How it works (builder contract)

Parts: `manifest.json` (MV3) · content script (`watcher.js`) · background
service worker (`rules.js` + minimal obs-websocket client, SHA-256 via
SubtleCrypto, no npm deps) · popup · settings page · test page
(`test-page.html`, packaged in extension).

Event flow: content script → message (`PLAY/PAUSE/ENDED/AD_START/AD_END/TIME`)
→ background rules engine → OBS request or dry-run log.

State: `IDLE → ARMED → RECORDING(owned|foreign) → RECORD-PAUSED(ad)`.
Ownership: if OBS is already recording when automation wants to start, mark
`foreign`: never stop/pause it; only observe. Only recordings the extension
started may be stopped/paused by it.

Settings model (all user-adjustable, defaults are builder's calls to confirm):

| Group | Options | Default |
|---|---|---|
| Master mode | `AUTO / OFF / DRY_RUN` | `AUTO` |
| Trigger filter | `STRICT / LOOSE` (strict ignores muted autoplay, tiny players, clips under 30 s) | `STRICT` (owner-confirmed) |
| Pause mid-way | `STOP_NOW / WAIT_X / KEEP / PROMPT` + `pauseGraceSec` | `WAIT_X`, 30 s |
| Prompt action | notification buttons Keep/Stop + auto-action after `promptTimeoutSec` | auto = Keep, 60 s |
| Video scope end | `ONE_ONLY / CONTINUOUS` + `gapWindowSec` + `maxFileMinutes` (0 = never cut) | `CONTINUOUS`, gap 60 s, cut 0 = no limit (owner-confirmed; live streams stop only via pause rule, tab close, popup Stop, or OBS) |
| Ads | `INCLUDE / PAUSE_WITH_BUFFER` + `adPauseDelaySec` + `resumeEarlySec` | `PAUSE_WITH_BUFFER`, 2 s / 2 s |
| OBS link | url, password, auto-reconnect | `ws://localhost:4455` |
| Test | `Test connection` button (real ping) + dry-run uses test page | — |

Rule details:

- `PLAY` (non-ad, scope armed): if not recording → `StartRecord`, mark owned.
  If `ONE_ONLY` already fired this arm-cycle → ignore.
- `PAUSE` mid-way: `STOP_NOW` → `StopRecord` (owned only). `WAIT_X` → alarm;
  resume cancels, expiry stops. `KEEP` → nothing. `PROMPT` → notification with
  Keep/Stop + timeout defaulting to Keep.
- `ENDED` (true finish): `ONE_ONLY` → stop + disarm until re-arm (new play
  after 5 min idle, tab reload, or user presses Test page Reset). `CONTINUOUS`
  → stop only if no new `PLAY` within `gapWindowSec`; else keep one file.
  If `maxFileMinutes > 0` and recording exceeds it → stop + immediate start
  (file split).
- Ads (`PAUSE_WITH_BUFFER`, YouTube): on `AD_START` wait `adPauseDelaySec`,
  then pause recording (see OBS call note); poll ad remaining; resume when
  remaining ≤ `resumeEarlySec`; fallback resume on `AD_END`. `INCLUDE` → ignore ads.
- Abandoned (tab close/navigate while owned recording): treat as mid-way pause
  rule, except `PROMPT` degrades to `WAIT_X` (no user to click).
- Multi-tab: last-playing tab wins; a second tab's `PLAY` does not restart an
  owned recording, but its `ENDED` never stops a recording owned while another
  tab is still playing (track playing-tab set).
- Test page (`test-page.html`): starts paused with big Play overlay ("press
  play to arm"); random video each load; script treats 4:00 as `ENDED`;
  buttons: Play/Pause, Simulate Ad, Next (playlist gap demo), Reset arm, event
  + dry-run decision log overlay.

OBS calls (builder: verify names against obs-websocket 5.x at build time):
`GetRecordStatus`, `StartRecord`, `StopRecord`, pause via `PauseRecord` /
`ResumeRecord` (or `ToggleRecordPause` if that is what the schema exposes).
If no pause request exists, ads `PAUSE_WITH_BUFFER` falls back to
stop-on-ad / start-after-ad and the settings label must say
"pause (or split if OBS lacks pause)". Auth: OpCode-2 + SHA-256 challenge.

## 7. Builder-check resolutions (reviewer questions, resolved 2026-12-16)

- **What counts as recordable PLAY (reviewer Q1) — OWNER DECIDES strict vs loose (see §8).**
  Builder implements whichever filter is picked; thresholds are settings.
- **Arming on real sites (Q2) — answered already:** any website, always watching
  while master = AUTO. Plus builder's call: per-site blocklist setting
  (default empty) + popup shows current site with a Mute/Unmute button.
- **Live / infinite-duration / DRM with no ENDED (Q3) — rule:** pause/close
  still follows the pause rule; plus safety `maxFileMinutes` always applies to
  live (never infinite). OWNER confirms the max length number (see §8).
- **OBS offline / auth fail / mid-recording drop (Q4) — builder's call:**
  notify once, keep retrying with backoff, queue the pending start/stop intent
  and apply it on reconnect; never pretend to record. Dry-run logs instead.
- **User presses buttons in OBS mid-owned-recording (Q5) — builder's call:**
  human at OBS wins. Automation disarms for that session + notifies
  ("you took over, automation stepped back"). Re-arm via popup or next play.
- **Many videos in one tab (Q6) — builder's call:** per-tab aggregation.
  Driver = largest audible playing element; ad element tracked separately;
  previews stay filtered per the §8 strict/loose pick.

## 8. Owner answers (confirmed 2026-12-16)

1. Trigger filter: STRICT (ignore muted autoplay, tiny players, clips under 30 s).
2. Max file length: NO LIMIT (`maxFileMinutes = 0`). Accepted risk: a forgotten
   live tab records until pause rule, tab close, popup Stop, or manual OBS stop —
   disk can fill. Mitigation: popup always shows recording state + Stop button.
3. Defaults stand unless owner objects at approval: 30 s pause grace, 60 s
   playlist gap, 2 s ad buffers, prompt auto-Keep after 60 s.
4. Prompt style: browser notification with Keep/Stop buttons — accepted.
5. `ONE_ONLY` re-arm (new play after 5 min idle / reload / Reset) — stands
   unless owner objects at approval.
6. Ad-pause outside YouTube is best-effort for v1 — stands unless owner
   objects at approval.

Design is written. Awaiting explicit owner approval before any plan or code.

## 9. Calls the builder may make without asking

- Exact file layout, message shapes, log wording, popup styling.
- Test sample URL shortlist and 4:00 cap implementation.
- Reconnect backoff and alarm names.
