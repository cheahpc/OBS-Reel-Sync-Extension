# Release checklist (Task 9 test)

Sign off on a real machine with Chrome + Brave + OBS Studio.

1. Fresh Chrome profile → `chrome://extensions` → Developer mode → Load unpacked → zero errors/warnings.
2. Fresh Brave profile → same → zero errors.
3. OBS: Tools → WebSocket Server Settings → enable, set password → extension Test connection green.
4. DRY_RUN walkthrough on `chrome-extension://<id>/test-page.html` → all 7 test-page checks pass, zero OBS traffic.
5. AUTO walkthrough with OBS on → one real file starts on Play, stops at true end.
6. Kill OBS mid-recording → one notification, auto-reconnect, queued action replays.
7. README install steps work verbatim on a clean machine.

Headless env: automated suite + manifest/icons presence verified here; items 1–7 need the owner machine.
