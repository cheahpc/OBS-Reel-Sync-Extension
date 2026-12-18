@echo off
REM ============================================================
REM  OBS Reel Sync -- Repack release (double-click launcher)
REM  Runs build.ps1: validate + test + Vite build, then writes
REM  release\OBS-Auto-Record\ (unpacked) and
REM  release\OBS-Auto-Record-v<version>.zip (version from
REM  manifest.json). release\ is gitignored -- nothing to commit.
REM ============================================================
setlocal
title OBS Reel Sync -- Repack release
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build.ps1"
echo.
echo Repack finished. Output in release\ (see above for zip path).
pause
endlocal
