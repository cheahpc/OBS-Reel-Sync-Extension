@echo off
REM ============================================================
REM  OBS Auto Start/Stop Recording -- Setup (batch)
REM  User-local install. No administrator rights required.
REM  Copies the extension to %LOCALAPPDATA%\OBS-Auto-Record,
REM  then guides the manual Developer mode + Load unpacked steps
REM  in the browser - that part cannot be scripted. Re-running
REM  on an update just replaces files -- then click Reload.
REM ============================================================
setlocal
title OBS Auto Start/Stop Recording -- Setup

set "PKG=%~dp0"
set "DEST=%LOCALAPPDATA%\OBS-Auto-Record"

echo.
echo ============================================================
echo   OBS Auto Start/Stop Recording -- Setup
echo   Local / user installation. No admin rights required.
echo ============================================================
echo.

REM ---- verify package ----
REM Layouts: extracted ZIP has assets\ + built html beside this script.
REM Project root has dist-ui\assets + dist-ui html instead - support both.
set "ASSETS=%PKG%assets"
set "HTMLSRC=%PKG%"
if not exist "%ASSETS%" if exist "%PKG%dist-ui\assets" (
  set "ASSETS=%PKG%dist-ui\assets"
  set "HTMLSRC=%PKG%dist-ui\"
  echo   [OK] Project root detected - using dist-ui build.
)
if not exist "%PKG%manifest.json" (
  echo   [XX] Package broken: manifest.json not found under:
  echo        %PKG%
  echo        Re-extract the ZIP and retry.
  goto :endfail
)
for %%F in (manifest.json background.js content-watcher.js rules.js obs-client.js settings.js test-page.html test-page.js) do (
  if not exist "%PKG%%%~F" (
    echo   [XX] Missing file: %%~F
    goto :endfail
  )
)
if not exist "%HTMLSRC%popup.html" (
  echo   [XX] Missing file: popup.html
  goto :endfail
)
if not exist "%HTMLSRC%options.html" (
  echo   [XX] Missing file: options.html
  goto :endfail
)
if not exist "%PKG%icons\icon128.png" (
  echo   [XX] Missing file: icons\icon128.png
  goto :endfail
)
if not exist "%ASSETS%" (
  echo   [XX] Missing folder: assets - popup/settings bundle
  echo        Re-extract the ZIP and retry.
  goto :endfail
)
echo   [OK] Package files verified.

REM ---- copy user-local ----
echo.
echo   Installing files (user-local, no admin)...
if exist "%DEST%" rmdir /S /Q "%DEST%"
mkdir "%DEST%\icons"
for %%F in (manifest.json background.js content-watcher.js rules.js obs-client.js settings.js test-page.html test-page.js) do copy /Y "%PKG%%%~F" "%DEST%\" >nul
copy /Y "%HTMLSRC%popup.html" "%DEST%\" >nul
copy /Y "%HTMLSRC%options.html" "%DEST%\" >nul
xcopy "%PKG%icons\*" "%DEST%\icons\" /E /I /Y >nul
xcopy "%ASSETS%\*" "%DEST%\assets\" /E /I /Y >nul
if errorlevel 1 (
  echo   [XX] Copy failed. Check disk space and retry.
  goto :endfail
)
echo   [OK] Copied to %DEST%
echo %DEST%| clip
echo   [OK] Folder path copied to clipboard.

REM ---- manual steps guide ----
echo.
echo   Next steps in your browser - one-time, about 1 minute:
echo     1. Open the extensions page for your browser manually:
echo        chrome://extensions   or   brave://extensions   or   edge://extensions
echo     2. Turn ON  "Developer mode" - corner of the page.
echo     3. Click   "Load unpacked".
echo     4. Paste the folder path - already in clipboard - and click Select Folder:
echo        %DEST%
echo     5. Confirm the "OBS Auto Start/Stop Recording" card appears.
echo   Updating later? Re-run this script, then click "Reload" on the card.
echo.
echo   [OK] Setup finished. The manual browser step above completes installation.
echo   Then pin the extension and connect OBS (see README section 2).
goto :end

:endfail
echo.
echo   Setup did NOT complete.
:end
echo.
pause
endlocal
