# disable-fleetwatchdog.ps1 — one UAC prompt to retire the last invisible raiser.
#
# WHY: FleetWatchdog ran wscript.exe (window style 0) -> fleet-watchdog.cmd -> fleet_watchdog.py ->
# phoenix_cycle.Phoenix().cycle() every 10 minutes, from logon, whether or not the Hydra window was open.
# The operator's rule (2026-11-05, restated 2026-12-10) is that nothing runs while the app is closed and every
# long-running thing is a ProcessWrapper row. The repair beat now lives in module/Basic_App/electron/main.cjs
# as the `hydra-watchdog` row, which exists only while the window exists.
#
# The task carries a non-administrator principal, but its XML was written by an elevated context, so
# Disable-ScheduledTask answers "Access is denied" unelevated. This script is the elevation.
#
# Run:  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\disable-fleetwatchdog.ps1
# Or approve one prompt:  Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','C:\AI\hydra-local\scripts\disable-fleetwatchdog.ps1'

$ErrorActionPreference = 'Stop'
$log = 'C:\AI\hydra-local\logs\autostart-retire.log'
function Note($m) {
  $line = (Get-Date).ToString('s') + ' ' + $m
  Write-Host $line
  try { Add-Content -Path $log -Value $line -Encoding utf8 } catch { }
}

$task = 'FleetWatchdog'
try {
  $t = Get-ScheduledTask -TaskName $task -ErrorAction Stop
} catch {
  Note "$task not found — nothing to retire"
  exit 0
}

if ($t.State -eq 'Disabled') {
  Note "$task already disabled"
} else {
  # Order matters (house rule): stop the instance first, then disable it, then kill the leftover process.
  # Killing the child while the instance is still registered as running lets restart-on-failure relaunch it.
  try { Stop-ScheduledTask -TaskName $task -ErrorAction Stop; Note "$task stopped" } catch { Note "$task stop: $($_.Exception.Message)" }
  try { Disable-ScheduledTask -TaskName $task -ErrorAction Stop | Out-Null; Note "$task disabled" } catch { Note "$task disable FAILED: $($_.Exception.Message)"; exit 1 }
}

# A tick that was already in flight survives the disable: wscript -> cmd -> venv python.
$strays = Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -match 'fleet-watchdog|fleet_watchdog\.py' }
foreach ($p in $strays) {
  try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop; Note "killed in-flight tick pid $($p.ProcessId) ($($p.Name))" }
  catch { Note "could not kill pid $($p.ProcessId): $($_.Exception.Message)" }
}
if (-not $strays) { Note 'no in-flight tick' }

Note "verify: (Get-ScheduledTask -TaskName $task).State  ->  Disabled"
