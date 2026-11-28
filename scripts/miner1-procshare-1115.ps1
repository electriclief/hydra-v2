$ErrorActionPreference = 'Continue'
'== miner / llama processes on this box'
Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'SRBMiner|lolMiner|llama|powershell' } | ForEach-Object {
  $st = $null
  try { $st = $_.CreationDate } catch {}
  '{0,-22} pid={1,-7} ppid={2,-7} start={3}' -f $_.Name, $_.ProcessId, $_.ParentProcessId, $st
}

''
'== parent chains'
foreach ($p in @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'SRBMiner' })) {
  'miner pid {0} cmd: {1}' -f $p.ProcessId, $p.CommandLine
  $par = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $p.ParentProcessId) -ErrorAction SilentlyContinue
  if ($par) { '  parent pid {0} {1}: {2}' -f $par.ProcessId, $par.Name, $par.CommandLine }
  $sid = (Get-Process -Id $p.ProcessId).SessionId
  '  session id: {0}' -f $sid
}

''
'== nvidia-smi utilization + clocks (is the GPU actually busy?)'
& nvidia-smi --query-gpu=index,name,utilization.gpu,utilization.memory,temperature.gpu,power.draw,clocks.sm,memory.used --format=csv 2>&1

''
'== share-expectation arithmetic for pearlhash'
$H = 673908513038.77
$D = 2097152.0
$perShare = ($D * [math]::Pow(2,32)) / $H
'hashrate_Hs   = {0:N0}' -f $H
'difficulty    = {0:N0}' -f $D
'expected_s    = {0:N0} seconds = {1:N2} hours (assuming D*2^32/H)' -f $perShare, ($perShare/3600)
'expected_min  = {0:N1}' -f ($perShare/60)
