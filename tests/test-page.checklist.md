# Test-page walkthrough (Task 8 test — the page is its own harness)

Mode DRY_RUN, test page open, overlay visible:

1. Page loads paused behind Play overlay, random video each load.
2. Press Play → dry-run log shows WOULD-START (armed).
3. Pause 10 s → resume → log shows resumed/kept, single WOULD-START total.
4. Simulate Ad → log shows WOULD-PAUSE then WOULD-RESUME.
5. Next → new sample plays, no WOULD-STOP between (gap continue).
6. Seek to 3:59, play through 4:00 cap → log shows WOULD-STOP (simulated true end).
7. Reset → re-arms; background status shows IDLE, log keeps history.

Then repeat in AUTO with OBS on: one real file starts/stops.

Headless env: pure-logic tests automated; walkthrough verified at Task 9 sign-off.
