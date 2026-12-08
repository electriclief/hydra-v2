# disable-autostart.ps1 — one-time, elevated. Makes a clean reboot quiet.
#
# What it does (all reversible, XML exported first):
#   Hydra-Stack-Autostart      logon: started the LLM + hermes desktop agent at every logon
#   Hydra-YueStudio-Logon      logon: started YuE studio
#   Hydra-YueStudio-Watchdog   repeating: restarted YuE studio if it died
#   Hydra-YueStudio            one-shot time trigger (inert, but named auto-launch)
#   Hydra-YuE-DeckBedB         one-shot time trigger (inert)
#   Hydra-YueMirror            one-shot time trigger (inert)
#
# After this: nothing Hydra-related starts at boot. The desktop "Hydra V2" icon arms the watchdog,
# which then keeps the shelf up until the next reboot (or hydra-off.cmd).
$ErrorActionPreference = 'Continue'
$backup = 'C:\AI\hydra-local\data\task-backups-2026-12-06'
$result = 'C:\AI\hydra-local\data\task-disable-result.txt'
$names = 'Hydra-Stack-Autostart','Hydra-YueStudio-Logon','Hydra-YueStudio-Watchdog','Hydra-YueStudio','Hydra-YuE-DeckBedB','Hydra-YueMirror'

New-Item -ItemType Directory -Path $backup -Force | Out-Null
$lines = @()
$lines += "run $(Get-Date -Format s) elevated=$([bool]([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"

foreach ($n in $names) {
  $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
  if (-not $t) { $lines += "MISSING  $n"; continue }
  $xml = Join-Path $backup "$n.xml"
  if (-not (Test-Path $xml)) { schtasks /query /tn $n /xml > $xml 2>$null }
  try {
    Disable-ScheduledTask -TaskName $n -ErrorAction Stop | Out-Null
    $state = (Get-ScheduledTask -TaskName $n).State
    $lines += "DISABLED $n -> $state"
  } catch {
    $lines += "FAILED   $n -> $($_.Exception.Message)"
  }
}

$lines | Set-Content -Path $result -Encoding utf8
$lines | ForEach-Object { Write-Host $_ }
Start-Sleep -Seconds 3
