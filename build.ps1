#Requires -Version 5.1
<#
.SYNOPSIS
  Maintainer build: validate, test, package the distribution ZIP.
.DESCRIPTION
  Run from the project root. Produces release\OBS-Auto-Record-v<VERSION>.zip
  with top-level folder OBS-Auto-Record\. Version comes from manifest.json.
  No admin required.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$PkgName = 'OBS-Auto-Record'
$ReleaseDir = Join-Path $Root 'release'

function Step($t) { Write-Host ''; Write-Host "== $t" -ForegroundColor Cyan }
function Fail($t) { Write-Host "XX $t" -ForegroundColor Red; exit 1 }

Step 'Read version'
$Manifest = Get-Content (Join-Path $Root 'manifest.json') -Raw | ConvertFrom-Json
$Version = $Manifest.version
if (-not $Version) { Fail 'manifest.json has no version.' }
$ZipName = "$PkgName-v$Version.zip"
Write-Host "   $PkgName v$Version"

Step 'Validate package'
$required = @('manifest.json', 'background.js', 'content-watcher.js', 'rules.js',
  'obs-client.js', 'settings.js', 'test-page.html', 'test-page.js',
  'icons\icon16.png', 'icons\icon48.png', 'icons\icon128.png',
  'icons\icon16-grey.png', 'icons\icon48-grey.png', 'icons\icon128-grey.png',
  'icons\logo.png', 'icons\logo.svg',
  'README.md', 'CHANGELOG.md', 'install.cmd', 'diagnose.cmd')
foreach ($rel in $required) {
  if (-not (Test-Path (Join-Path $Root $rel))) { Fail "missing: $rel" }
}
Write-Host '   all required files present'
foreach ($jsf in @('background.js', 'content-watcher.js', 'rules.js', 'obs-client.js',
    'settings.js', 'test-page.js')) {
  node --check (Join-Path $Root $jsf)
  if ($LASTEXITCODE -ne 0) { Fail "syntax error: $jsf" }
}
Write-Host '   JS syntax OK'

Step 'Run tests'
node --test (Join-Path $Root 'tests')
if ($LASTEXITCODE -ne 0) { Fail 'tests failed.' }

Step 'Build Astryx UI (popup + options)'
if (-not (Test-Path (Join-Path $Root 'node_modules'))) { Fail 'node_modules missing: run npm install once.' }
npm run build
if ($LASTEXITCODE -ne 0) { Fail 'UI build failed.' }
if (-not (Test-Path (Join-Path $Root 'dist-ui\popup.html'))) { Fail 'dist-ui\popup.html missing after build.' }
Write-Host '   dist-ui built (popup.html, options.html, assets\)'

Step "Create $ZipName"
New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null
$stage = Join-Path ([IO.Path]::GetTempPath()) 'obs-auto-record-stage'
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
$pkgDir = Join-Path $stage $PkgName
New-Item -ItemType Directory -Force -Path (Join-Path $pkgDir 'icons') | Out-Null
foreach ($rel in $required) {
  Copy-Item -Force (Join-Path $Root $rel) (Join-Path $pkgDir $rel)
}
Copy-Item -Recurse -Force (Join-Path $Root 'dist-ui\*') $pkgDir
$pkgCopy = Join-Path $ReleaseDir $PkgName
if (Test-Path $pkgCopy) { Remove-Item -Recurse -Force $pkgCopy }
Copy-Item -Recurse -Force $pkgDir $pkgCopy
$zipPath = Join-Path $ReleaseDir $ZipName
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }
Compress-Archive -Path $pkgCopy -DestinationPath $zipPath
Remove-Item -Recurse -Force $stage
Write-Host ("   unpacked copy at {0} (Load unpacked -> this folder)" -f $pkgCopy)
$size = (Get-Item $zipPath).Length
Write-Host ("   wrote {0} ({1:N0} bytes)" -f $zipPath, $size)
Write-Host ''
Write-Host 'Build OK.' -ForegroundColor Green
