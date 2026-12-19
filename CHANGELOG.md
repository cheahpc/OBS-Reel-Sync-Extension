# Changelog

## 0.3.0 — 2026-12-19

- On Start section: delayed recording start, delayed video playback (play intercepted,
  recording rolls first, then playback released), fullscreen-only and minimum-length gates.
  Pausing mid-delay aborts: recording stops immediately, delay cancelled.
- Timed segments mode (was Continuous): ignores video ends, cuts a new file every
  Segment length minutes, optional Total time limit stops recording for good.
- Countdown/prompt overlays now visible in fullscreen (re-parented to the fullscreen element).
- Timeline previews: Buffer/Wait segments true-proportion to their seconds, loop pointer
  jumps back per repeat, Video 1/2 labels, focus highlights the edited segment.
- Popup: Backend/Readiness status rows (label left, status right), Actions section,
  Arm/Disarm recording toggle. Removed Mute this site, Test page button, Ready tag.
- Settings: Nexus-style section headers (gap above, divider below). Removed Trigger filter;
  minimum clip length moved to On Start. Stored settings migrate automatically
  (maxFileMinutes → segmentMinutes, minClipSec → minDurationSec).

## 0.1.0 — 2026-12-16

- Initial release.
- Auto start/stop OBS Studio recording from browser video playback (any site).
- True-end vs mid-pause detection; configurable pause (stop now / wait / keep / prompt),
  playlist (one-only / continuous + gap), ads (include / pause with buffer), master AUTO/OFF/DRY_RUN.
- Ownership guard: never stops recordings it didn't start; manual OBS use wins.
- Dry-run test page with ~4-minute cap and simulated ad/end/gap controls.
