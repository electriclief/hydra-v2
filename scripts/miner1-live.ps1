$ErrorActionPreference = 'SilentlyContinue'

'== uptime'
$os = Get-CimInstance Win32_OperatingSystem
$boot = $os.LastBootUpTime
'last boot {0:yyyy-MM-dd HH:mm:ss}   uptime {1:N2} h' -f $boot, ((Get-Date) - $boot).TotalHours
'now       {0:yyyy-MM-dd HH:mm:ss}' -f (Get-Date)

'== miner + supervisor processes'
Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'SRBMiner|powershell' -and $_.CommandLine -match 'mine-pearl|SRBMiner' } | ForEach-Object {
  'pid {0}  parent {1}  session {2}  started {3:HH:mm:ss}' -f $_.ProcessId, $_.ParentProcessId, $_.SessionId, $_.CreationDate
  '   {0}' -f $_.CommandLine
}

'== nvidia-smi live'
& nvidia-smi --query-gpu=index,name,pci.bus_id,utilization.gpu,temperature.gpu,power.draw,memory.used,clocks.sm --format=csv,noheader 2>&1

'== SRBMiner API 60232'
try {
  $r = Invoke-RestMethod -Uri 'http://127.0.0.1:60232/' -TimeoutSec 10
  'algorithm        {0}' -f $r.algorithm
  'pool             {0}' -f $r.pool
  'shares           accepted={0} rejected={1} invalid={2}' -f $r.shares_accepted, $r.shares_rejected, $r.shares_invalid
  'hashrate total   {0:N0} H/s' -f $r.hashrate_total[0]
  'uptime           {0} s' -f $r.uptime
  'miner version    {0}' -f $r.miner_version
  $r.gpus | ForEach-Object { 'gpu{0} {1}  hash {2:N0} H/s  temp {3}C  fan {4}%' -f $_.device_id, $_.device_name, $_.hashrate, $_.temperature, $_.fan_speed }
} catch { 'API error: {0}' -f $_.Exception.Message }

'== listening 60232'
Get-NetTCPConnection -LocalPort 60232 -State Listen | ForEach-Object { '{0}:{1} listening, owning pid {2}' -f $_.LocalAddress, $_.LocalPort, $_.OwningProcess }

'== supervisor tail'
Get-Content 'C:\AI\logs\visible-supervisor.txt' -Tail 6

'== miner console output tail (mine-pearl.txt)'
$mp = 'C:\AI\logs\miner-pearl.txt'
if ((Get-Item $mp).Length -gt 0) { Get-Content $mp -Tail 25 } else { 'file is 0 bytes' }
