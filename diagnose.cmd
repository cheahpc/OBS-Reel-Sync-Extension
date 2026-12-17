@echo off
REM ============================================================
REM  OBS Auto Record -- Diagnose and auto-fix (OBS socket)
REM  A browser page cannot see processes or listening ports;
REM  this script can. It also auto-fixes the OBS WebSocket
REM  config: backup, enable server, set port, keep password
REM  - or generate one and print it for the extension field.
REM  Usage: diagnose.cmd [port]     Default port: 4455
REM ============================================================
setlocal
title OBS Auto Record -- Diagnose

set "PORT=%~1"
if "%PORT%"=="" set "PORT=4455"

echo.
echo ============================================================
echo   OBS Auto Record -- Diagnose
echo   Port being checked: %PORT%
echo ============================================================
echo.

echo --- 1. Is OBS Studio running? ---
set "OBSFOUND="
tasklist /FI "IMAGENAME eq obs64.exe" 2>nul | find /I "obs64.exe" >nul && set "OBSFOUND=1" && echo   [OK] OBS is running - obs64.exe
tasklist /FI "IMAGENAME eq obs.exe" 2>nul | find /I "obs.exe" >nul && set "OBSFOUND=1" && echo   [OK] OBS is running - obs.exe
if not defined OBSFOUND echo   [XX] OBS Studio is not running

echo.
echo --- 2. Is anything listening on port %PORT%? ---
netstat -ano -p TCP | findstr /I /C:":%PORT% " | findstr /I "LISTENING"
if errorlevel 1 echo   [XX] Nothing is listening on port %PORT% - the OBS WebSocket server is off, or OBS is on a different port
if not errorlevel 1 echo   [OK] Something listens on port %PORT% - last number on the line is its PID, check Task Manager Details tab to confirm it is OBS

echo.
echo --- 3. OBS WebSocket config present? ---
set "CFGG=%APPDATA%\obs-studio\plugin_config\obs-websocket\config.json"
if exist "%CFGG%" goto cfgfound
echo   [XX] No config at: %CFGG%
echo        OBS 28 or newer bundles the WebSocket server. Older OBS needs the obs-websocket plugin, or update OBS.
goto cfgdone
:cfgfound
echo   [OK] OBS WebSocket config found: %CFGG%
echo        The server enable/port settings live in this file.
:cfgdone

echo.
echo --- 4. Auto-fix OBS config ---
echo   Auto-fix will back up config.json, set server_enabled true
echo   and server_port %PORT%, and keep your existing password.
echo   If no password is configured, one is generated and printed.
echo   OBS must be closed, or it overwrites the config on exit.
if not exist "%CFGG%" goto nofix
if defined OBSFOUND goto obsrunning
set /p FIX=Apply auto-fix now? [Y/N]: 
if /i "%FIX%"=="Y" goto dofix
echo   Skipped auto-fix.
goto fixdone
:obsrunning
echo   [XX] OBS is currently running. Close OBS first, then run
echo        diagnose.cmd again and choose Y at the prompt.
goto fixdone
:nofix
echo   [XX] No config to fix. Install OBS 28 or newer first, open
echo        it once, close it, then run diagnose.cmd again.
goto fixdone
:dofix
copy /Y "%CFGG%" "%CFGG%.bak%RANDOM%" >nul
echo   Backup saved next to config.json with a .bak suffix.
set "OBS_PORT=%PORT%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p=Join-Path $env:APPDATA 'obs-studio\plugin_config\obs-websocket\config.json'; if($env:OBS_CFG){$p=$env:OBS_CFG}; $j=Get-Content -LiteralPath $p -Raw | ConvertFrom-Json; $j.server_enabled=$true; $j.server_port=[int]$env:OBS_PORT; if([string]::IsNullOrEmpty([string]$j.server_password)){ $pw=-join ((48..57)+(97..122) | Get-Random -Count 16 | ForEach-Object {[char]$_}); $j.server_password=$pw; Write-Host ('NEW_PASSWORD=' + $pw) } else { Write-Host 'PASSWORD=kept-existing' }; $j | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $p -Encoding UTF8; $v=Get-Content -LiteralPath $p -Raw | ConvertFrom-Json; Write-Host ('VERIFY server_enabled=' + $v.server_enabled + ' server_port=' + $v.server_port)"
echo   Auto-fix applied. Start OBS, then press Connect OBS.
echo   If a NEW_PASSWORD line printed above, paste it into the
echo   extension Password field first.
:fixdone

echo.
echo ============================================================
echo   Manual fix steps, in order:
echo     1. Start OBS Studio.
echo     2. Tools - WebSocket Server Settings.
echo     3. Tick Enable WebSocket server. Port 4455.
echo     4. Set a password, press OK / Apply.
echo     5. If you just enabled it for the first time, restart OBS.
echo     6. Allow OBS through any firewall prompt.
echo     7. Back in the extension settings, press Connect OBS.
echo   Tip: if port 4455 stays empty while OBS runs, your OBS uses
echo   a different port - copy the port from step 3 into the URL.
echo ============================================================
echo.
pause
endlocal
