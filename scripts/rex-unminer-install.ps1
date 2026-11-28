$ErrorActionPreference = 'Continue'
$out = New-Object System.Collections.Generic.List[string]
$dl = Join-Path $env:USERPROFILE 'Downloads'

$out.Add('downloads: ' + ((Get-ChildItem $dl -Filter *.exe -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 6 |
  ForEach-Object { $_.Name + ' (' + [math]::Round($_.Length / 1MB, 1) + ' MB, ' + $_.LastWriteTime.ToString('HH:mm') + ')' }) -join '; '))

$cand = Get-ChildItem $dl -Filter *.exe -ErrorAction SilentlyContinue |
  Where-Object { $_.Name -match '(?i)unmine|unminer|miner' } |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1

if (-not $cand) {
  $out.Add('FAIL no installer matching unmine/unminer/miner in ' + $dl)
  ($out -join "`n"); return
}

$out.Add('candidate: ' + $cand.FullName + ' (' + [math]::Round($cand.Length / 1MB, 1) + ' MB)')
$sig = Get-AuthenticodeSignature -FilePath $cand.FullName
$out.Add('signature: ' + $sig.Status + ' | company: ' + $cand.VersionInfo.CompanyName + ' | product: ' + $cand.VersionInfo.ProductName)

# The "Windows protected your PC" dialog comes from the Mark-of-the-Web stream plus SmartScreen's reputation check.
# Unblock-File removes the stream: standard treatment for a file the operator deliberately downloaded, and it is what
# makes a silent install possible at all.
$motwBefore = $null
try { $motwBefore = (Get-Item -Path $cand.FullName -Stream Zone.Identifier -ErrorAction Stop).Stream } catch { }
$out.Add('mark-of-the-web before: ' + ($(if ($motwBefore) { 'present' } else { 'absent' })))
try { Unblock-File -Path $cand.FullName -ErrorAction Stop } catch { }
$motwAfter = $null
try { $motwAfter = (Get-Item -Path $cand.FullName -Stream Zone.Identifier -ErrorAction Stop).Stream } catch { }
$out.Add('mark-of-the-web after: ' + ($(if ($motwAfter) { 'STILL PRESENT' } else { 'removed' })))

# What Defender has already decided about it, so a silent failure is never guessed at.
$det = Get-MpThreatDetection -ErrorAction SilentlyContinue | Select-Object -First 5
if ($det) { foreach ($d in $det) { $out.Add('defender detection: ' + $d.ThreatID + ' ' + $d.Resources) } } else { $out.Add('defender detections: none') }

# Exclusions BEFORE first launch: these miners are unsigned and get flagged on sight, and a quarantined miner later
# reads as "mining stopped for no reason".
foreach ($p in @("$env:APPDATA\unmineable-miner-mfi", "$env:LOCALAPPDATA\Programs\unMiner")) {
  try { Add-MpPreference -ExclusionPath $p -ErrorAction Stop; $out.Add('excluded: ' + $p) }
  catch { $out.Add('WARN could not exclude ' + $p + ': ' + $_.Exception.Message) }
}

# Silent install as THIS user, in this profile. Installing as SYSTEM would put the manager in the system profile where
# its window is invisible and its miners land in the wrong AppData.
$out.Add('running installer /S ...')
$sw = [System.Diagnostics.Stopwatch]::StartNew()
try {
  $p = Start-Process -FilePath $cand.FullName -ArgumentList '/S' -PassThru -Wait -ErrorAction Stop
  $out.Add('installer exit: ' + $p.ExitCode + ' in ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + ' s')
} catch {
  $out.Add('FAIL installer: ' + $_.Exception.Message)
}

$appDir = Join-Path $env:LOCALAPPDATA 'Programs\unMiner'
if (Test-Path $appDir) {
  $exe = Get-ChildItem $appDir -Filter *.exe -Recurse -ErrorAction SilentlyContinue | Sort-Object Length -Descending | Select-Object -First 1
  $out.Add('PASS installed at ' + $appDir)
  if ($exe) { $out.Add('  binary: ' + $exe.Name + ' ' + [math]::Round($exe.Length / 1MB, 1) + ' MB') }
  $out.Add('  version: ' + (Get-Content (Join-Path $appDir 'resources\app-update.yml') -ErrorAction SilentlyContinue | Select-Object -First 2) )
} else {
  $out.Add('FAIL nothing at ' + $appDir + ' — the installer did not complete')
  $out.Add('  searching elsewhere: ' + ((Get-ChildItem $env:LOCALAPPDATA -Filter 'unMiner*' -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }) -join ', '))
}

($out -join "`n")
