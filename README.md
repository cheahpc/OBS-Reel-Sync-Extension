# OBS Auto Start/Stop Recording

A local Chrome/Brave extension (unpacked, Manifest V3) that starts and stops
**OBS Studio** recording automatically from browser video playback.

- Play a video → recording starts (clicking play starts OBS recording); already recording in OBS? The extension hooks onto it instead. True end (video reaches the end) → recording stops.
- Mid-way pause → follows your rule: stop now, wait X seconds, keep recording, or ask you.
- Playlists/autoplay → one continuous file or one file per video, your choice.
- YouTube ads → include, or pause around them with a small buffer.
- Everything is a setting. A dry-run mode + test page let you rehearse with zero OBS calls.

## 1. Install

Chrome and Brave use the same steps (Brave: `brave://extensions`).

0. **Windows (easiest):** double-click **`install.cmd`** in this folder. It
   copies the extension to `%LOCALAPPDATA%\OBS-Auto-Record`, opens your
   browser's extensions page, and walks you through steps 1–3 below.
   Re-run it to update, then click **Reload** on the extension card.
   No admin rights needed.
1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked** → pick this folder.
3. Pin the extension, open its **Test page** from the popup once to confirm it loads.

## 2. Connect OBS (once)

1. OBS Studio 28 or newer → **Tools → WebSocket Server Settings**.
2. Check **Enable WebSocket server**. Port default `4455`. Set a **password**.
3. Extension popup → **Test connection** → expect `Connected.`
   (Or open Settings → Test connection.)
4. In Settings → OBS connection, check the URL (`ws://localhost:4455`) and
   paste the same password.

## 3. Settings (defaults)

| Group | Options | Default |
|---|---|---|
| Hook model | No Mode setting — play autostarts recording, or hooks onto a recording already running in OBS; `dryRun` = log-only, no OBS calls | — |
| Pause mid-video | STOP_NOW / WAIT_X / KEEP / PROMPT | WAIT_X, wait 30 s |
| Prompt | auto-Keep after 60 s | 60 s |
| Playlist scope | ONE_ONLY / CONTINUOUS, gap 60 s | CONTINUOUS, 60 s |
| Max file | split every N min, 0 = no limit | 0 (no limit) |
| Ads | INCLUDE / PAUSE_WITH_BUFFER, delay 2 s, resume 2 s early | PAUSE_WITH_BUFFER |
| Trigger | STRICT (ignores muted autoplay, tiny players, clips < 30 s) / LOOSE | STRICT, 30 s |
| OBS | URL + password | ws://localhost:4455 |
| Sites | blocklist (extension never watches these) | empty |

Ad pause needs OBS recording-pause support; if your OBS lacks it, the
extension falls back to a stop/start split for ads (the file gets cut there).

ONE_ONLY gates only the video that ended: a different video (next feed) records immediately. The same video re-arms after the idle minutes, tab reload, Test-page Reset, or the popup **Reset one-video gate** button.

## 4. Safety rules (read once)

- Only recordings the extension **started** can be stopped/paused by it.
  A recording already running when a video plays is left alone.
- If you press Stop/Start in OBS mid-session, **you win**: automation steps
  back for that session and tells you.
- If OBS is unreachable, it notifies once, retries, and runs the pending
  action on reconnect. It never pretends to record.
- **No file limit is the default**: a forgotten live tab records until the
  pause rule, tab close, popup Stop, or manual OBS stop. Watch disk space;
  the popup always shows recording state + a Stop button.

## 5. Test page (rehearse safely)

Popup → **Test page**, or open `chrome-extension://<extension-id>/test-page.html`.

1. Use the mockup test player in Settings → General; pressing play there starts OBS recording for real (or hooks one already running).
2. Page loads paused behind a Play overlay (random sample video each load).
3. Press Play → decisions panel shows WOULD-START.
4. Pause 10 s → resume → kept, still one WOULD-START.
5. **Simulate Ad** → WOULD-PAUSE then WOULD-RESUME.
6. **Next** → new sample, no WOULD-STOP between (gap continue).
7. Seek to 3:59, play through the 4:00 cap → WOULD-STOP (simulated true end;
   short samples end naturally instead).
8. **Reset** → re-arms.

Then play the mockup video: one real file records and stops at the end (or on pause, per On Pause).
videos need internet (public sample files).

## 6. Troubleshooting

| Symptom | Fix |
|---|---|
| Test connection fails | OBS running? WebSocket server enabled? Same port/password? `ws://localhost:4455` correct? |
| Nothing happens on play | OBS connected (popup badge)? Site muted/blocklisted? STRICT filter ignoring a tiny/muted/short clip — try LOOSE. |
| Recording stops on pause | Pause mode is STOP_NOW or grace expired — set WAIT_X/KEEP/PROMPT. |
| Split files per ad | OBS lacks pause support — expected fallback; or set ads INCLUDE. |
| Previews start recording | STRICT is the default guard; blocklist the site if needed. |
| Netflix/DRM quirks | Detection is best-effort there; pause/close rules still apply. |

## 7. Files

`manifest.json` · `background.js` (module service worker) · `content-watcher.js`
(video detection) · `rules.js` (pure rules) · `obs-client.js` (obs-websocket)
· `settings.js` · `popup.*` · `options.*` · `test-page.*` · `tests/`
(`node --test tests/`).
