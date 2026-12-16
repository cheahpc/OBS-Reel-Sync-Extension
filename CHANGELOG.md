# Changelog

## 0.1.0 — 2026-12-16

- Initial release.
- Auto start/stop OBS Studio recording from browser video playback (any site).
- True-end vs mid-pause detection; configurable pause (stop now / wait / keep / prompt),
  playlist (one-only / continuous + gap), ads (include / pause with buffer), master AUTO/OFF/DRY_RUN.
- Ownership guard: never stops recordings it didn't start; manual OBS use wins.
- Dry-run test page with ~4-minute cap and simulated ad/end/gap controls.
