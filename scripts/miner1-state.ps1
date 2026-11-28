$ErrorActionPreference = 'SilentlyContinue'

'--- existing report'
if (Test-Path 'C:\AI\report-miner1.md') { (Get-Content 'C:\AI\report-miner1.md' -Raw) } else { 'MISSING' }

'--- tools targets'
foreach ($f in 'llama-server.cmd','lolminer-console.cmd','mine-miner1.cmd','mine-1650.cmd','srbminer-console.cmd','start-mine-visible.cmd') {
  $p = "C:\AI\tools\$f"
  'TOOL {0} exists={1}' -f $f, (Test-Path $p)
}

'--- process ancestry of running miner'
$p = Get-CimInstance Win32_Process -Filter "Name='SRBMiner-MULTI.exe'"
$id = $p.ProcessId; $depth = 0
while ($id -and $depth -lt 6) {
  $q = Get-CimInstance Win32_Process -Filter "ProcessId=$id"
  if (-not $q) { break }
  $gp = Get-Process -Id $id
  'LVL{0} {1} pid={2} ppid={3} win={4} title="{5}"' -f $depth, $q.Name, $q.ProcessId, $q.ParentProcessId, $gp.MainWindowHandle, $gp.MainWindowTitle
  $id = $q.ParentProcessId; $depth++
}
'--- scheduled tasks that could own it'
Get-ScheduledTask | Where-Object { $_.Actions.Arguments -match 'mine|miner|llama' -or $_.Actions.Execute -match 'mine|miner' } |
  ForEach-Object { 'TASK {0} state={1} exec={2} args={3}' -f $_.TaskName, $_.State, $_.Actions.Execute, $_.Actions.Arguments }

'--- miner live stats'
try {
  $a = Invoke-RestMethod 'http://127.0.0.1:60220/' -TimeoutSec 8
  $alg = @($a.algorithms)[0]
  'ALGO={0} rate15m={1} accepted={2} rejected={3}' -f $alg.name, $alg.hashrate.'15min', $alg.shares.accepted, $alg.shares.rejected
  foreach ($g in $a.gpus) { 'GPU {0} {1} temp={2}C fan={3}% rate={4}' -f $g.dev_id, $g.name, $g.temperature, $g.fan, $g.hashrate.'15min' }
} catch { 'API_FAIL: ' + $_.Exception.Message }

'--- nvidia-smi'
$ns = 'C:\Windows\System32\nvidia-smi.exe'
if (Test-Path $ns) { (& $ns --query-gpu=index,name,pci.device_id,driver_version,memory.total --format=csv 2>&1) -join "`n" } else { 'no nvidia-smi' }
