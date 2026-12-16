# Popup manual checklist (Task 7 test — DOM-only, no unit suite)

Run against an unpacked load with OBS on and off. All five must pass.

1. Status shows Connected / Recording / Mode live (via OBS-AUTO-STATUS).
2. AUTO / OFF / DRY_RUN switch persists (reload popup, value kept).
3. Test-connection reports success with OBS on, failure with OBS off.
4. Current-site Mute/Unmute updates siteBlocklist (check options page).
5. Stop button ends an owned recording; state returns to IDLE.

Headless env: verified by code read only (see ledger). Live sign-off at Task 9.
