$ErrorActionPreference = 'SilentlyContinue'

'--- versions (FileVersion, not --version)'
foreach ($p in 'C:\AI\miners\srbminer\SRBMiner-MULTI.exe','C:\AI\miners\srb380\SRBMiner-MULTI.exe','C:\AI\miners\lolminer\lolMiner.exe') {
  $f = (Get-Item $p).VersionInfo
  'VER {0} file={1} product={2} mtime={3}' -f $p, $f.FileVersion, $f.ProductVersion, (Get-Item $p).LastWriteTime.ToString('yyyy-MM-dd HH:mm')
}
'llama build: ' + (& C:\AI\llama\llama-cli.exe --version 2>&1 | Select-Object -First 1)

'--- running miner'
Get-CimInstance Win32_Process -Filter "Name='SRBMiner-MULTI.exe'" | ForEach-Object {
  $pr = Get-Process -Id $_.ProcessId
  'PID={0} EXE={1} SESSION={2} START={3}' -f $_.ProcessId, $_.ExecutablePath, $pr.SessionId, $pr.StartTime
  'PARENT=' + (Get-CimInstance Win32_Process -Filter ("ProcessId=" + $_.ParentProcessId)).Name
}

'--- live api'
try {
  $a = Invoke-RestMethod 'http://127.0.0.1:60220/' -TimeoutSec 8
  $g = @($a.algorithms)[0]
  'ALGO={0} rate15m={1} A={2} R={3}' -f $g.name, $g.hashrate.'15min', $g.shares.accepted, $g.shares.rejected
} catch { 'API_FAIL ' + $_.Exception.Message }

'--- supervisor tail'
Get-Content 'C:\AI\logs\supervisor.txt' -Tail 6

'--- task state'
Get-ScheduledTask -TaskName 'HydraMine1' | ForEach-Object { 'TASK {0} state={1}' -f $_.TaskName, $_.State }
