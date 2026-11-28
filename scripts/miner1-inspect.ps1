$ErrorActionPreference = 'SilentlyContinue'

'--- llama dir'
if (Test-Path C:\AI\llama) {
  Get-ChildItem C:\AI\llama -Recurse -Depth 1 -File | Select-Object -First 40 |
    ForEach-Object { '{0,10}  {1}' -f $_.Length, $_.FullName }
  $ll = Get-ChildItem C:\AI\llama -Recurse -Include 'llama-cli.exe','llama-server.exe','llama-bench.exe' -File
  foreach ($f in $ll) { 'EXE {0}  {1}  ver={2}' -f $f.FullName, $f.LastWriteTime, $f.VersionInfo.FileVersion }
} else { 'no C:\AI\llama' }

'--- srbminer dir'
if (Test-Path C:\AI\miners\srbminer) {
  Get-ChildItem C:\AI\miners\srbminer -File | ForEach-Object { '{0,10}  {1}  {2}' -f $_.Length, $_.Name, $_.LastWriteTime }
}

'--- lolminer dir'
if (Test-Path C:\AI\miners\lolminer) {
  Get-ChildItem C:\AI\miners\lolminer -Recurse -Depth 1 -File | Select-Object -First 25 |
    ForEach-Object { '{0,10}  {1}' -f $_.Length, $_.FullName }
}

'--- running SRBMiner detail'
Get-CimInstance Win32_Process -Filter "Name='SRBMiner-MULTI.exe'" | ForEach-Object {
  'PID={0} PPID={1} EXE={2}' -f $_.ProcessId, $_.ParentProcessId, $_.ExecutablePath
  'CMDLINE={0}' -f $_.CommandLine
  $p = Get-Process -Id $_.ProcessId
  'START={0} WS_MB={1}' -f $p.StartTime, [math]::Round($p.WorkingSet64/1MB,0)
  'MAINWINDOW={0} TITLE={1}' -f $p.MainWindowHandle, $p.MainWindowTitle
}
$ppid = (Get-CimInstance Win32_Process -Filter "Name='SRBMiner-MULTI.exe'").ParentProcessId
if ($ppid) { Get-CimInstance Win32_Process -Filter "ProcessId=$ppid" | ForEach-Object { 'PARENT={0} pid={1} cmd={2}' -f $_.Name, $_.ProcessId, $_.CommandLine } }

'--- desktop contents'
Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -File | ForEach-Object { 'DESK {0}  {1}' -f $_.Name, $_.Length }

'--- defender exclusions'
$mp = Get-MpPreference
'EXCL_PATHS=' + ($mp.ExclusionPath -join ' | ')
'REALTIME=' + (Get-MpComputerStatus).RealTimeProtectionEnabled
