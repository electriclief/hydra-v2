# Who is that SRBMiner process? Visible window or loose background process?
$ErrorActionPreference = 'Continue'

'== process detail'
Get-CimInstance Win32_Process -Filter "Name='SRBMiner-MULTI.exe'" | ForEach-Object {
  'pid        : {0}' -f $_.ProcessId
  'parent pid : {0} ({1})' -f $_.ParentProcessId, (Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue).ProcessName
  'started    : {0}' -f $_.CreationDate
  'cmdline    : {0}' -f $_.CommandLine
  'workdir    : {0}' -f (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ProcessId)" | Select-Object -ExpandProperty ExecutablePath)
}
''
'== window visibility'
Get-Process -Id 1456 -ErrorAction SilentlyContinue | ForEach-Object {
  'MainWindowHandle : {0}' -f $_.MainWindowHandle
  'MainWindowTitle  : [{0}]' -f $_.MainWindowTitle
  'SessionId        : {0}' -f $_.SessionId
  'Threads          : {0}' -f $_.Threads.Count
  'CPU seconds      : {0:N1}' -f $_.CPU
}
''
'== who owns this console (conhost / windows terminal / sshd)'
$pp = (Get-CimInstance Win32_Process -Filter "ProcessId=1456").ParentProcessId
$chain = @()
$cur = $pp
for ($i = 0; $i -lt 6 -and $cur -gt 0; $i++) {
  $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$cur" -ErrorAction SilentlyContinue
  if (-not $proc) { break }
  $chain += ('{0} ({1})' -f $proc.ProcessId, $proc.Name)
  $cur = $proc.ParentProcessId
}
'parent chain: {0}' -f ($chain -join ' <- ')

''
'== GPU state right now'
& 'C:\Windows\System32\nvidia-smi.exe' --query-gpu=index,name,utilization.gpu,memory.used,temperature.gpu,power.draw --format=csv 2>&1

''
'== established outbound connections from pid 1456'
Get-NetTCPConnection -OwningProcess 1456 -ErrorAction SilentlyContinue | Where-Object State -eq 'Established' | Select-Object RemoteAddress, RemotePort, State | Format-Table -AutoSize | Out-String -Width 100
