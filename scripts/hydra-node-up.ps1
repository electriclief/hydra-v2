# hydra-node-up.ps1 — bring ONE node's doors up, in the house order, with nothing invisible.
#
# Two things this script exists to get right, both learned the hard way:
#
#   1. A process started from an ssh session DIES when that session closes (it inherits the session's job). Every
#      door is therefore created through Win32_Process.Create, which detaches it from the caller.
#   2. ProcessWrapper cannot launch itself — the circle is broken exactly once, here. After that the shelf is a ROW
#      and every other door on the node is a row in the Process tab: visible, killable, with output.
#
#   powershell -ExecutionPolicy Bypass -File hydra-node-up.ps1 [-Root C:\AI\hydra-local] [-NoFirewall]
#
param([string]$Root = "C:\AI\hydra-local", [switch]$NoFirewall)

$ErrorActionPreference = 'Continue'
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Error "node.exe not found on this box"; exit 1 }

function Port-Up([int]$port) {
  $c = New-Object Net.Sockets.TcpClient
  try { $null = $c.BeginConnect('127.0.0.1', $port, $null, $null); Start-Sleep -Milliseconds 250; return $c.Connected }
  catch { return $false } finally { $c.Close() }
}

function Spawn-Detached([string]$exe, [string[]]$argv, [string]$cwd) {
  $line = '"' + $exe + '" ' + (($argv | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' ')
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $line; CurrentDirectory = $cwd }
  if (-not $r.ProcessId) { throw "Win32_Process.Create refused: $($r.ReturnValue)" }
  return $r.ProcessId
}

# --- 1. the LAN must be able to reach the doors ---------------------------------------------------------------
if (-not $NoFirewall) {
  $rule = Get-NetFirewallRule -DisplayName 'Hydra doors 8100-8200' -ErrorAction SilentlyContinue
  if (-not $rule) {
    try {
      New-NetFirewallRule -DisplayName 'Hydra doors 8100-8200' -Direction Inbound -Action Allow -Protocol TCP `
        -LocalPort 8100-8200 -Profile Any | Out-Null
      Write-Host "firewall: opened inbound TCP 8100-8200 (zero security inside the LAN is the house rule)"
    } catch {
      Write-Host "firewall: could not add the rule ($($_.Exception.Message)) - an elevated shell is needed ONCE"
    }
  } else { Write-Host "firewall: rule 'Hydra doors 8100-8200' already present" }
}

# --- 2. ProcessWrapper: the one bootstrap that cannot be a row ------------------------------------------------
$pwDir = Join-Path $Root 'module\ProcessWrapper'
if (Port-Up 8125) {
  Write-Host "ProcessWrapper already answers on 8125"
} else {
  $newPid = Spawn-Detached $node @((Join-Path $pwDir 'public\js\main.js'), '--port', '8125', '--host', '0.0.0.0') $pwDir
  Write-Host "ProcessWrapper spawned detached (pid $newPid)"
  for ($i = 0; $i -lt 25 -and -not (Port-Up 8125); $i++) { Start-Sleep -Milliseconds 400 }
  if (-not (Port-Up 8125)) { Write-Error "ProcessWrapper did not answer on 8125"; exit 1 }
}

# --- 3. the shelf is a ROW; it launches every other door through the same table --------------------------------
$body = @{ name = 'shelf'; command = $node; args = @('shelf-headless.mjs'); cwd = $Root; tag = 'shelf' } | ConvertTo-Json -Compress
try {
  $rec = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8125/api/processes' -ContentType 'application/json' -Body $body
  Write-Host ("shelf row: {0} ({1})" -f $rec.process.id, $rec.process.life)
} catch {
  Write-Error "could not raise the shelf as a row: $($_.Exception.Message)"
  exit 1
}

Write-Host "the shelf is launching the rest of the doors - watch the Process tab"
