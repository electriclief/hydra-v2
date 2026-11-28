<#
  miner-agent.ps1 - one mining box's State wrapper.

  It runs ON the mining box, reads that box's OWN miner API on 127.0.0.1 (so a miner bound to loopback
  is fine), and registers into the LAN controller's State:

      node.<ref>.id      { ref, name, ip, hostname, door:'miner', at }
      node.<ref>.cycle   { at }                                   the heartbeat that makes "up" mean something
      node.<ref>.miner   { readable, node, host/ip, algo, hashrate, accepted, rejected, pool, cards, why, at,
                           source:'agent' }

  Two rules it exists to keep:

    1. The box says its OWN ip every cycle. Addresses move (DHCP); a roster entry goes stale silently, but a
       self-report is a fact with a timestamp. Reading `host` from the entry is how the fleet finds it again.
    2. An unreadable miner is reported with the reason, never as zero hashes - "nothing answering on
       127.0.0.1:60130 (SRBMiner exited?)" is a diagnosis; 0 H/s would read as "mining fine, earning nothing".

  Run it from a scheduled task at start (SYSTEM or the miner's user). It logs one line per cycle to
  C:\AI\logs\miner-agent-<ref>.log, and --Once runs a single cycle for a test.
#>
param(
  [string]$Ref = '',
  [string]$StateUrl = 'http://192.168.1.123:8127',
  [int]$ApiPort = 60160,
  [int]$Every = 15,
  [switch]$Once
)

$ErrorActionPreference = 'Continue'
if (-not $Ref) { $Ref = ($env:COMPUTERNAME).ToLower() }
$LogDir = 'C:\AI\logs'
$LogFile = Join-Path $LogDir ("miner-agent-{0}.log" -f $Ref)
New-Item -ItemType Directory -Force $LogDir | Out-Null

function Log($msg) {
  $line = ('{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg)
  Write-Host $line
  $line | Out-File -FilePath $LogFile -Append -Encoding utf8
}

function Local-Ip {
  try {
    $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
             Sort-Object RouteMetric | Select-Object -First 1
    if ($route) {
      $a = Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $route.InterfaceIndex -ErrorAction SilentlyContinue |
           Where-Object { $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -ne '127.0.0.1' } |
           Select-Object -First 1
      if ($a) { return $a.IPAddress }
    }
  } catch { }
  try {
    return ([System.Net.Dns]::GetHostAddresses($env:COMPUTERNAME) |
            Where-Object { $_.AddressFamily -eq 'InterNetwork' -and $_.ToString() -notlike '169.254.*' } |
            Select-Object -First 1).ToString()
  } catch { return $null }
}

function Fmt-Rate($hs) {
  if ($null -eq $hs) { return $null }
  $v = [double]$hs
  if ($v -ge 1e9) { return ('{0:n2} GH/s' -f ($v / 1e9)) }
  if ($v -ge 1e6) { return ('{0:n2} MH/s' -f ($v / 1e6)) }
  if ($v -ge 1e3) { return ('{0:n2} kH/s' -f ($v / 1e3)) }
  return ('{0:n0} H/s' -f $v)
}

function Read-Miner($port) {
  $j = $null
  try { $j = Invoke-RestMethod -Uri ('http://127.0.0.1:{0}/' -f $port) -TimeoutSec 5 -ErrorAction Stop }
  catch { return [pscustomobject]@{ readable = $false; why = ('nothing answering on 127.0.0.1:{0} - {1}' -f $port, $_.Exception.Message) } }

  $sb = $null
  if ($j.algorithms -and $j.algorithms.Count -gt 0) { $sb = $j.algorithms[0] }
  if ($sb) {
    $raw = $null
    if ($sb.hashrate) { $raw = $sb.hashrate.'1min'; if ($null -eq $raw) { $raw = $sb.hashrate.'15min' } }
    $hs = if ($null -eq $raw) { $null } else { [double]$raw }
    $tc = $null; if ($sb.pool) { $tc = $sb.pool.time_connected }
    $connected = (($tc -is [string]) -and $tc.Trim() -ne '' -and $tc.Trim() -ne '0') -or ([int]($sb.pool.uptime) -gt 0)
    return [pscustomobject]@{
      readable = $true; miner = 'SRBMiner'; algo = $sb.name
      hashrate_hs = $hs; hashrate = (Fmt-Rate $hs); rate_known = ($null -ne $hs)
      accepted = [int]($sb.shares.accepted); rejected = [int]($sb.shares.rejected)
      pool = $sb.pool.pool; pool_connected = $connected
      miner_uptime_s = $j.mining_time; version = $j.miner_version
      cards = @($j.gpu_devices | ForEach-Object { [pscustomobject]@{ name = $_.model; bus = $_.bus_id; rate = $_.hashrate } })
    }
  }

  $lm = $null
  if ($j.Algorithms -and $j.Algorithms.Count -gt 0) { $lm = $j.Algorithms[0] }
  if ($lm -or $j.Session) {
    $a = $lm; if (-not $a) { $a = [pscustomobject]@{} }
    $hs = [double]($a.Total_Performance) * [double]([math]::Max(1, $a.Performance_Factor))
    return [pscustomobject]@{
      readable = $true; miner = 'lolMiner'; algo = $a.Algorithm
      hashrate_hs = $hs; hashrate = (Fmt-Rate $hs); rate_known = $true
      accepted = [int]($a.Total_Accepted); rejected = [int]($a.Total_Rejected)
      pool = $(if ($j.Pool) { $j.Pool.Host } else { $null }); pool_connected = $true
      miner_uptime_s = $(if ($j.Session) { $j.Session.Uptime } else { $null }); version = $j.Software
      cards = @($j.Workers | ForEach-Object { [pscustomobject]@{ name = $_.Name; bus = $_.PCIE_Address; temp_c = $_.Core_Temp; power_w = $_.Power } })
    }
  }

  $keys = ($j.PSObject.Properties | Select-Object -First 6 -ExpandProperty Name) -join ', '
  return [pscustomobject]@{ readable = $false; why = ('unrecognised miner API on 127.0.0.1:{0} (keys: {1})' -f $port, $keys) }
}

function Put($name, $content) {
  $body = @{ name = $name; content = $content } | ConvertTo-Json -Depth 8 -Compress
  Invoke-RestMethod -Uri ('{0}/api/state/register' -f $StateUrl) -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 6 | Out-Null
}

Log ("agent start - ref {0}, state {1}, miner api 127.0.0.1:{2}, every {3}s" -f $Ref, $StateUrl, $ApiPort, $Every)

while ($true) {
  $at = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
  $ip = Local-Ip
  $host_ = $env:COMPUTERNAME
  $m = Read-Miner $ApiPort

  $miner = [ordered]@{
    node = $Ref; host = $ip; ip = $ip; hostname = $host_
    readable = $m.readable; source = 'agent'; at = $at
  }
  if ($m.readable) {
    $miner.miner = $m.miner; $miner.algo = $m.algo
    $miner.hashrate_hs = $m.hashrate_hs; $miner.hashrate = $m.hashrate; $miner.rate_known = $m.rate_known
    $miner.accepted = $m.accepted; $miner.rejected = $m.rejected
    $miner.pool = $m.pool; $miner.pool_connected = $m.pool_connected
    $miner.miner_uptime_s = $m.miner_uptime_s; $miner.version = $m.version
    $miner.cards = @($m.cards)
  } else {
    $miner.why = $m.why
  }

  try {
    Put ('node.{0}.id' -f $Ref) ([ordered]@{ ref = $Ref; name = $host_; ip = $ip; door = 'miner'; at = $at })
    Put ('node.{0}.cycle' -f $Ref) ([ordered]@{ at = $at })
    Put ('node.{0}.miner' -f $Ref) $miner
    if ($m.readable) { Log ("{0} {1} {2} accepted {3}/{4} -> {5}" -f $Ref, $ip, $m.algo, $m.accepted, $m.rejected, $m.hashrate) }
    else { Log ("{0} {1} NOT readable: {2}" -f $Ref, $ip, $m.why) }
  } catch {
    Log ("publish FAILED: {0}" -f $_.Exception.Message)
  }

  if ($Once) { break }
  Start-Sleep -Seconds $Every
}
