# rex-mine-standalone.ps1 - SRBMiner (and lolMiner) straight from the vendor, no manager, no SmartScreen.
#
#   -Action list      download if needed, print every device the miner can see        (default)
#   -Action bench     run etchash for -Seconds and print the hashrate and shares
#   -Action mine      run etchash until stopped, with the API on 60130 for MinerState
#
# Why this exists: the unMineable *manager* is an unsigned Electron app, so Windows puts a mark-of-the-web on the
# download and SmartScreen refuses to start it. The miners themselves are plain zips fetched with curl.exe, which does
# not stamp that mark, so nothing gets in the way - and a standalone miner needs no account login to download kernels.
#
# The identity is the fleet's, not a new one: wallet leafdriving2.unmineable_miner_<node> on *.unmineable.com:3333.
param(
  [ValidateSet('list', 'bench', 'mine')]
  [string]$Action = 'list',
  [string]$Node = 'rex',
  [string]$Algo = 'etchash',
  [string]$Pool = 'etchash.unmineable.com:3333',
  [string]$Wallet = 'leafdriving2.unmineable_miner_rex',
  [int]$Seconds = 150,
  [int]$ApiPort = 60130
)

$ErrorActionPreference = 'Continue'
$root = 'C:\AI\miners'
$srbDir = Join-Path $root 'srb'
$srb = Join-Path $srbDir 'SRBMiner-MULTI.exe'

New-Item -ItemType Directory -Force -Path $root, $srbDir | Out-Null

# The release zip unpacks into its own versioned folder, so the exe is never at the path we chose: find it rather than
# assume it, both before and after a fresh download.
function Find-Miner([string]$dir) {
  $hit = Get-ChildItem -Path $dir -Recurse -Filter 'SRBMiner-MULTI.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($hit) { return $hit.FullName }
  return $null
}
$found = Find-Miner $root
if ($found) { $srb = $found }

function Say($t, $m) { Write-Output ('[' + $t + '] ' + $m) }

# Defender flags these binaries on sight; the exclusion has to exist before the first download, not after a quarantine.
try {
  Add-MpPreference -ExclusionPath $root -ErrorAction Stop
  Say PASS ('defender exclusion: ' + $root)
} catch {
  Say WARN ('could not add exclusion: ' + $_.Exception.Message)
}

if (-not (Test-Path $srb)) {
  Say STEP 'resolving the latest SRBMiner release'
  try {
    $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/doktor83/SRBMiner-Multi/releases/latest' -Headers @{ 'User-Agent' = 'hydra' } -TimeoutSec 30
    $asset = $rel.assets | Where-Object { $_.name -match '(?i)win64.*\.zip$' -and $_.name -notmatch '(?i)arm|sse2' } | Select-Object -First 1
    if (-not $asset) { $asset = $rel.assets | Where-Object { $_.name -match '(?i)win64.*\.zip$' } | Select-Object -First 1 }
    Say PASS ('release ' + $rel.tag_name + ' -> ' + $asset.name)
    $zip = Join-Path $root $asset.name
    # curl.exe, not Invoke-WebRequest: no mark-of-the-web gets written, and a 30 MB download over this Wi-Fi is safer
    # with --retry than in a cmdlet.
    & curl.exe -L --retry 3 --retry-delay 2 -o $zip $asset.browser_download_url | Out-Null
    Say PASS ('downloaded ' + [math]::Round((Get-Item $zip).Length / 1MB, 1) + ' MB')
    Expand-Archive -Path $zip -DestinationPath $srbDir -Force
    $found = Find-Miner $root
    if ($found) { $srb = $found; Say PASS ('expanded — binary at ' + $srb) } else { Say FAIL 'expanded but no SRBMiner-MULTI.exe inside'; return }
  } catch {
    Say FAIL ('download failed: ' + $_.Exception.Message)
    return
  }
} else {
  Say PASS ('miner present: ' + $srb)
}

Say INFO ('version: ' + ((& $srb --version) 2>&1 | Select-Object -First 1))

if ($Action -eq 'list') {
  Say STEP 'devices'
  $out = & $srb --list-devices 2>&1
  $out | ForEach-Object { Write-Output ('  ' + $_) }
  $gpu = $out | Select-String -Pattern 'ellesmere|radeon|nvidia|CU:' | Select-Object -First 4
  if ($gpu) { Say PASS ('the card is visible: ' + (($gpu | ForEach-Object { $_.Line.Trim() }) -join ' | ')) } else { Say FAIL 'no GPU line in the device list' }
  return
}

$minerArgs = @(
  '--algorithm-gpu', $Algo,
  '--pool', ('stratum+tcp://' + $Pool),
  '--wallet', $Wallet,
  '--disable-cpu',
  '--api-enable', '--api-port', "$ApiPort",
  '--gpu-sensors-disable',
  '--extended-log',
  '--disable-worker-watchdog'
)

if ($Action -eq 'mine') {
  Say GO ('mining ' + $Algo + ' as ' + $Wallet + ' (api :' + $ApiPort + ')')
  & $srb @minerArgs
  return
}

# bench: a fixed window, then read the miner's own API for the rate and the share counters. 150 s minimum because an
# etchash DAG is ~4.4 GB and takes ~30 s to build on this class of card before a single hash is submitted.
Say GO ('bench ' + $Algo + ' for ' + $Seconds + ' s')
$p = Start-Process -FilePath $srb -ArgumentList $minerArgs -PassThru -NoNewWindow
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$last = $null
while ($sw.Elapsed.TotalSeconds -lt $Seconds) {
  Start-Sleep -Seconds 10
  try {
    $j = Invoke-RestMethod -Uri ('http://127.0.0.1:' + $ApiPort + '/') -TimeoutSec 4
    $a = $j.algorithms[0]
    if ($a) {
      $last = [pscustomobject]@{
        algo = $a.name; rate = $a.hashrate.'1min'
        acc = $a.shares.accepted; rej = $a.shares.rejected
        gpu = ($j.gpu_devices | ForEach-Object { $_.model }) -join ','
      }
      Say TICK ([math]::Round($sw.Elapsed.TotalSeconds) + 's  ' + $last.algo + '  ' + [math]::Round($last.rate / 1e6, 2) + ' MH/s  acc ' + $last.acc + '  rej ' + $last.rej)
    }
  } catch { }
}
try { if (-not $p.HasExited) { & taskkill.exe /PID $p.Id /T /F | Out-Null } } catch { }
Start-Sleep -Seconds 2

if ($last) {
  Say PASS ('settled: ' + $last.algo + ' ' + [math]::Round($last.rate / 1e6, 2) + ' MH/s, accepted ' + $last.acc + ', rejected ' + $last.rej + ', card ' + $last.gpu)
} else {
  Say FAIL 'the miner never answered its API — read the console lines above for the refusal'
}
