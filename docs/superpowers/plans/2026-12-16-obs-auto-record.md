# OBS Auto Start/Stop Recording Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Way-A Chrome/Brave MV3 extension that starts/stops OBS recording from video playback with user-configurable pause, playlist, ad, and master-mode behavior plus a dry-run test page.

**Architecture:** Classic-script content watcher plus ES-module background (rules engine + minimal obs-websocket client over raw WebSocket, auth via SubtleCrypto SHA-256, no npm dependencies). All wait-timers use `chrome.alarms`.

**Tech Stack:** Chrome Extensions Manifest V3, vanilla JS, `node --test` for pure-logic tests, manual unpacked-load verification for browser parts.

**Spec:** `docs/superpowers/specs/2026-12-16-obs-auto-record-design.md`

## Global Constraints

- Manifest V3, Chrome + Brave (unpacked local install, no store).
- Zero npm dependencies; WebCrypto SubtleCrypto only for the OBS auth hash.
- Every wait-timer (pause grace, playlist gap, ad buffers, prompt timeout) uses `chrome.alarms`, never bare `setTimeout` in the service worker.
- OBS URL/password live only in `chrome.storage.local`; localhost only, default `ws://localhost:4455`.
- Trigger filter default STRICT (ignore muted autoplay, players under ~200px, clips under 30 s); thresholds are settings.
- Timing defaults verbatim: pause grace 30 s, playlist gap 60 s, ad pause-delay 2 s, resume-early 2 s, prompt auto-Keep 60 s, ONE_ONLY re-arm after 5 min idle / reload / Reset.
- Prompt = browser notification with Keep/Stop buttons; PROMPT degrades to WAIT_X when no user can click (tab закрыт/closed, navigate).
- Ownership: only recordings the extension started may be stopped/paused; pre-existing recordings are foreign and never touched.
- Human-at-OBS wins: any manual OBS record-state change mid-owned-session disarms automation for that session + notifies.
- DRY_RUN makes zero WebSocket connections and zero OBS calls; it logs decisions with timestamps.

## Review Focus

1. Muted-autoplay preview storm (e.g. video grid hover) must never start a recording — Task 3 test pins the STRICT filter.
2. Pause-then-resume at 29 s vs 31 s must keep vs stop under WAIT_X/30 s — Task 4 test pins the boundary.
3. Next video starting 59 s vs 61 s after ENDED must continue vs stop under gap 60 s — Task 4 test pins the boundary.
4. Pressing play while OBS is already (manually) recording must mark foreign and never stop it — Task 6 test pins ownership.
5. OBS disconnecting mid-owned-recording must notify once, reconnect with backoff, and apply the queued stop — Task 5/6 tests pin fail-safe.

---

### Task 1: Scaffold, manifest, placeholder surfaces

**Files:**
- Create: `manifest.json`, `background.js`, `content-watcher.js`, `rules.js`, `obs-client.js`, `popup.html`, `popup.js`, `options.html`, `options.js`, `test-page.html`, `test-page.js`
- Test: `tests/scaffold.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: file layout + module names every later task imports (`rules.js` exports pure functions; `obs-client.js` exports `ObsClient`; `background.js` is the MV3 module service worker).

- [ ] **Step 1: Write the failing test** — `tests/scaffold.test.js` asserts all 11 files exist and `manifest.json` parses with `manifest_version === 3`:

```js
test('scaffold exists and manifest is MV3', () => {
  for (const f of FILES) assert.ok(existsSync(f), f);
  assert.equal(JSON.parse(readFileSync('manifest.json')).manifest_version, 3);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/`
Expected: FAIL (files do not exist yet)

- [ ] **Step 3: Create the 11 files** — `manifest.json` pins: `manifest_version 3`; `permissions: ["storage", "notifications", "alarms"]`; `host_permissions: ["<all_urls>"]`; content script `content-watcher.js` on `<all_urls>` at `document_idle`; `background: {service_worker: "background.js", type: "module"}`; `action` → `popup.html`; `options_page` → `options.html`. All JS/HTML files are stubs with a `// TODO(Task N)` marker except `rules.js`/`obs-client.js` export empty objects.

- [ ] **Step 4: Verify** — run `node --test tests/` (PASS) and load unpacked in Chrome via `chrome://extensions` → Developer mode → Load unpacked → expect zero manifest errors.

- [ ] **Step 5: Commit**

```bash
git add manifest.json background.js content-watcher.js rules.js obs-client.js popup.html popup.js options.html options.js test-page.html test-page.js tests/scaffold.test.js
git commit -m "feat: scaffold MV3 extension shell"
```

### Task 2: Settings store and options page

**Files:**
- Modify: `options.html`, `options.js`, new shared `settings.js` (imported by options, popup, background)
- Test: `tests/settings.test.js`

**Interfaces:**
- Consumes: file layout from Task 1.
- Produces: `settings.js` exports `DEFAULTS`, `getSettings() -> Promise<object>`, `setSettings(patch) -> Promise<object>`; storage key `obs-auto-record:v1`. Every later task reads settings only through `getSettings()`.

- [ ] **Step 1: Write the failing test** — defaults equal the spec verbatim, and a round-trip persists:

```js
test('defaults match spec', async () => {
  const s = await getSettings();
  assert.equal(s.masterMode, 'AUTO');
  assert.equal(s.pauseMode, 'WAIT_X');
  assert.equal(s.pauseGraceSec, 30);
  assert.equal(s.endScope, 'CONTINUOUS');
  assert.equal(s.gapWindowSec, 60);
  assert.equal(s.maxFileMinutes, 0);
  assert.equal(s.adsMode, 'PAUSE_WITH_BUFFER');
  assert.equal(s.adPauseDelaySec, 2);
  assert.equal(s.resumeEarlySec, 2);
  assert.equal(s.promptTimeoutSec, 60);
  assert.equal(s.triggerStrictness, 'STRICT');
  assert.equal(s.obsUrl, 'ws://localhost:4455');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/settings.test.js`
Expected: FAIL (`getSettings` not defined)

- [ ] **Step 3: Implement `settings.js`** — `DEFAULTS` with the exact values above plus `obsPassword: ''`, `minClipSec: 30`, `oneOnlyRearmMin: 5`, `siteBlocklist: []`. `getSettings()` merges `chrome.storage.local` over `DEFAULTS`; in tests, accept an injected store so `node --test` runs without Chrome APIs.

- [ ] **Step 4: Build `options.html/options.js`** — one grouped control per setting (master, pause, playlist, ads, trigger, OBS link, blocklist, test-connection button); save on change; show save status. Verify: `node --test tests/` PASS + open options page, change pause grace to 45, reload, value persists.

- [ ] **Step 5: Commit**

```bash
git add settings.js options.html options.js tests/settings.test.js
git commit -m "feat: settings store and options page"
```

### Task 3: Content watcher (video detection, STRICT filter, events)

**Files:**
- Modify: `content-watcher.js`
- Test: `tests/watcher.test.js`

**Interfaces:**
- Consumes: `getSettings()` for `triggerStrictness`, `minClipSec`, `siteBlocklist`.
- Produces: message protocol background relies on — `{type:'OBS-AUTO', event:'PLAY'|'PAUSE'|'ENDED'|'AD_START'|'AD_END', tabId?, videoId, currentTime, duration, audible, visible}` sent via `chrome.runtime.sendMessage`; YouTube ad sensing via `.ad-showing`.

- [ ] **Step 1: Write the failing tests** — pure `classifyVideo(el) -> 'recordable'|'ignored:muted-autoplay'|'ignored:tiny'|'ignored:short'` plus Review Focus #1:

```js
test('preview storm never triggers', () => {
  assert.equal(classifyVideo({muted: true, autoplay: true, width: 160, duration: 8}), 'ignored:muted-autoplay');
  assert.equal(classifyVideo({muted: false, width: 640, duration: 240}), 'recordable');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/watcher.test.js`
Expected: FAIL (`classifyVideo` not defined)

- [ ] **Step 3: Implement watcher** — `MutationObserver` picks up added `<video>`; per-element listeners on `play/pause/ended`; `AD_START/AD_END` from YouTube `.ad-showing` class transitions (other sites: no ad events, v1 best-effort per spec); throttle `timeupdate`; `pagehide` sends final PAUSE; blocklisted hosts bail before observing. Keep `classifyVideo` importable for tests.

- [ ] **Step 4: Verify** — `node --test tests/` PASS; load unpacked, open the test page (Task 8 stub counts: overlay shows PLAY/PAUSE events firing), hover a video grid site and confirm no PLAY message for muted previews.

- [ ] **Step 5: Commit**

```bash
git add content-watcher.js tests/watcher.test.js
git commit -m "feat: content watcher with strict filter"
```

### Task 4: Rules engine (pause, playlist, ads, re-arm — pure logic)

**Files:**
- Modify: `rules.js`
- Test: `tests/rules.test.js`

**Interfaces:**
- Consumes: settings object, watcher events, record status.
- Produces: `decide(state, event, settings, nowMs) -> {action:'NONE'|'START'|'STOP'|'PAUSE'|'RESUME'|'PROMPT'|'SCHEDULE', alarmMs?...}` and `reduce(state, decision)`; background (Task 6) executes decisions and owns alarms. State shape: `{phase, owned, playingTabs:Set, lastEndMs, oneOnlyFired, armId}`.

- [ ] **Step 1: Write the failing tests** — boundaries from the spec plus Review Focus #2/#3:

```js
test('WAIT_X boundary: resume at 29s keeps, at 31s stops', () => {
  assert.equal(decide(pausedAt(0), resumeAt(29_000), S).action, 'NONE');
  assert.equal(decide(pausedAt(0), tickAt(31_000), S).action, 'STOP');
});
test('gap boundary: next play at 59s continues, at 61s stops', () => {
  assert.equal(decide(endedAt(0), playAt(59_000), S).action, 'NONE');
  assert.equal(decide(endedAt(0), playAt(61_000), S).action, 'STOP');
});
test('ENDED under ONE_ONLY stops and disarms until re-arm', () => { /* ... */ });
test('ad pause delayed 2s, resume when remaining <= 2s', () => { /* ... */ });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/rules.test.js`
Expected: FAIL (`decide` not defined)

- [ ] **Step 3: Implement `decide`/`reduce`** — encode the spec's rule details verbatim (STOP_NOW/WAIT_X/KEEP/PROMPT incl. PROMPT→WAIT_X degradation when no user clickable; ONE_ONLY disarm + 5-min/reload/Reset re-arm; CONTINUOUS gap window; maxFileMinutes split when > 0; ad delay/resume-early with AD_END fallback). No Chrome APIs in this file.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/`
Expected: PASS, all suites green

- [ ] **Step 5: Commit**

```bash
git add rules.js tests/rules.test.js
git commit -m "feat: rules engine for pause playlist ads"
```

### Task 5: OBS client (auth, record calls, reconnect, intent queue)

**Files:**
- Modify: `obs-client.js`
- Test: `tests/obs-client.test.js`

**Interfaces:**
- Consumes: `obsUrl`, `obsPassword` from settings.
- Produces: `ObsClient` with `connect()`, `disconnect()`, `getStatus() -> {connected, recording, paused}`, `startRecord()`, `stopRecord()`, `pauseRecord()`, `resumeRecord()`, `supportsPause: boolean`, `onEvent(cb)`; background uses only these methods.

- [ ] **Step 1: Write the failing tests** — auth vector per obs-websocket OpCode 2 (`secret = base64(sha256(password + salt))`, `response = base64(sha256(secret + challenge))`) against a fixed salt/challenge, plus queue behavior:

```js
test('auth response matches known vector', async () => {
  assert.equal(await buildAuthResponse('pw', SALT, CHALLENGE), EXPECTED);
});
test('action while offline queues exactly one intent', () => { /* ... */ });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/obs-client.test.js`
Expected: FAIL (no exports)

- [ ] **Step 3: Implement `ObsClient`** — raw WebSocket, OpCode 1 Hello → OpCode 2 Identify (auth when challenged), request batch with `requestId`; Review Focus #5: on unexpected close, single reconnect loop with backoff, queue at most one pending start/stop intent, replay on reconnect. Detect pause support at runtime (builder verifies `PauseRecord`/`ResumeRecord` vs `ToggleRecordPause` names against obs-websocket 5.x; absent → `supportsPause=false` and ads fall back to stop/start with the options-page label saying so).

- [ ] **Step 4: Verify** — `node --test tests/` PASS; with OBS running (WebSocket server on, password set), Test-connection succeeds and `GetRecordStatus` round-trips; kill OBS mid-session and confirm one notification + reconnect + queued intent applied.

- [ ] **Step 5: Commit**

```bash
git add obs-client.js tests/obs-client.test.js
git commit -m "feat: obs-websocket client with reconnect queue"
```

### Task 6: Background wiring (messages, alarms, ownership, dry-run)

**Files:**
- Modify: `background.js`
- Test: `tests/background.test.js` (drives `decide` + a fake `ObsClient`)

**Interfaces:**
- Consumes: `getSettings()`, `decide/reduce` from `rules.js`, `ObsClient`, watcher messages.
- Produces: executed behavior the popup/test page observe: badge text, notification actions, dry-run log entries `{ts, event, decision}`.

- [ ] **Step 1: Write the failing tests** — Review Focus #4 plus dry-run silence:

```js
test('pre-existing recording is foreign and never stopped', async () => {
  /* fake client already recording at PLAY; expect no stopRecord call on ENDED */
});
test('dry-run opens zero sockets', async () => { /* expect WebSocket constructor never called */ });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/background.test.js`
Expected: FAIL (wiring not implemented)

- [ ] **Step 3: Implement `background.js`** — message router (PLAY/PAUSE/ENDED/AD_* → settings → `decide` → execute or dry-run log); `chrome.alarms` for pause-grace/gap/ad-delay/prompt-timeout; multi-tab playing-set (second tab PLAY never restarts, ENDED never stops while another tab plays); ownership marking at START (foreign if already recording); human-wins via status polling (manual change → disarm + notify); notification Keep/Stop buttons; DRY_RUN path that skips `ObsClient` entirely.

- [ ] **Step 4: Verify** — `node --test tests/` PASS; manual: unpacked load, DRY_RUN on test page, full play→pause→resume→end walkthrough shows correct log lines and zero OBS traffic.

- [ ] **Step 5: Commit**

```bash
git add background.js tests/background.test.js
git commit -m "feat: background rules wiring with dry-run"
```

### Task 7: Popup (status, master switch, site mute, test)

**Files:**
- Modify: `popup.html`, `popup.js`
- Test: manual checklist in step 4 (DOM-only, no unit suite)

**Interfaces:**
- Consumes: `getSettings()/setSettings()`, background status query message.
- Produces: popup UI other tasks don't depend on.

- [ ] **Step 1: Write the manual checklist** (paste into the task as the test): shows Connected/Recording/Mode; AUTO/OFF/DRY_RUN switch persists; Test-connection reports success/fail; current-site Mute/Unmute updates blocklist; Stop button ends owned recording.

- [ ] **Step 2: Confirm checklist fails** — open popup on the Task 1 stub: status fields static, buttons do nothing.

- [ ] **Step 3: Implement popup** — live status via background query, master switch, Test-connection button (real ping through `ObsClient`), per-site mute toggle, owned-recording Stop; surfaces the no-limit live risk note from the spec.

- [ ] **Step 4: Run the checklist against live OBS on and off** — all five checks pass; DRY_RUN shows "dry-run — OBS untouched".

- [ ] **Step 5: Commit**

```bash
git add popup.html popup.js
git commit -m "feat: popup status and controls"
```

### Task 8: Dry-run test page (~4-min video, waits for Play)

**Files:**
- Modify: `test-page.html`, `test-page.js`
- Test: scripted walkthrough in step 4 (the page is its own harness)

**Interfaces:**
- Consumes: watcher events (page must trigger real PLAY/PAUSE/ENDED), background dry-run log.
- Produces: `chrome-extension://<id>/test-page.html` demo + verification rig for every rule.

- [ ] **Step 1: Write the walkthrough script** (the test): page loads paused behind a Play overlay → press Play arms and (in DRY_RUN) logs WOULD-START → Pause 10 s → resume (log: kept) → Simulate Ad (log: WOULD-PAUSE then WOULD-RESUME) → Next (gap demo) → seek to 3:59 and play through 4:00 cap (log: WOULD-STOP, true-end) → Reset re-arms.

- [ ] **Step 2: Confirm it fails** — Task 1 stub page has no overlay, no log, no 4:00 cap.

- [ ] **Step 3: Implement the page** — random video each load from 2–3 public sample URLs; script treats 4:00 as ENDED regardless of source length; buttons: Play/Pause, Simulate Ad (2 s delay/early-resume demo), Next (playlist), Reset arm; split overlay shows raw video events + background dry-run decisions with timestamps.

- [ ] **Step 4: Run the full walkthrough in DRY_RUN and in AUTO with OBS on** — dry-run log lines match each step with zero OBS traffic; AUTO run starts/stops a real recording.

- [ ] **Step 5: Commit**

```bash
git add test-page.html test-page.js
git commit -m "feat: dry-run test page with 4-minute cap"
```

### Task 9: Unpacked packaging, cross-browser check, README

**Files:**
- Create: `README.md`, `icons/` (3 PNG sizes); Modify: `manifest.json` (icons, version `0.1.0`)
- Test: release checklist in step 4

**Interfaces:**
- Consumes: everything above.
- Produces: installable folder a user can load in Chrome and Brave.

- [ ] **Step 1: Write the checklist** (the test): fresh Chrome profile + fresh Brave profile → Load unpacked → zero errors; enable OBS WebSocket server + password → Test-connection green; DRY_RUN walkthrough on test page passes; AUTO walkthrough records one real file; README install steps work verbatim on a clean machine.

- [ ] **Step 2: Confirm it fails** — no README/icons; options labels may still say "pause" unconditionally (Task 5 fallback label).

- [ ] **Step 3: Implement** — `README.md` (OBS setup with screenshots-described steps, password config, master modes, settings table, troubleshooting: port, firewall, wrong password, SW sleep, DRM limits); icons; fallback label fix ("pause (or split if OBS lacks pause)" when `supportsPause=false`); bump version.

- [ ] **Step 4: Run the full checklist on Chrome and Brave, keep the signed-off copy in the plan PR/commit message.**

- [ ] **Step 5: Commit**

```bash
git add README.md icons manifest.json options.html
git commit -m "docs: packaging, icons, install guide"
```

## Self-Review

1. **Spec coverage:** scaffold (§6 parts), settings table incl. STRICT + no-limit (§6/§8), watcher + YouTube ads (§6), rules engine incl. PROMPT degradation + re-arm + gap + split (§6/§7), OBS auth + pause fallback (§6), background ownership/human-wins/multi-tab/fail-safe (§6/§7), popup (§2/§5), test page with Play-wait + 4:00 cap + random video (§6), README/packaging. No orphan requirement found; DRM best-effort limit is documented in README (Task 9), not code.
2. **Step scan:** each test step names exact assertions with spec values; each code step names exact signatures/files; verification steps name exact commands and expected outputs. No TBDs.
3. **Type consistency:** `decide/reduce`, `getSettings/setSettings`, `ObsClient` method names, and the `OBS-AUTO` message shape are defined once (Tasks 2–5) and referenced identically later.
4. **Review Focus:** all five lines have owning-task tests (Tasks 3, 4, 4, 6, 5/6).
5. **Proportion:** plan is detailed but each task's code is one focused file; code blocks are assertions/signatures only, bodies left to implementers.
