# Is the running miner attached to a visible console? Plus its live log tail.
$ErrorActionPreference = 'Continue'

'== parent powershell 8476'
$pp = Get-CimInstance Win32_Process -Filter "ProcessId=8476" -ErrorAction SilentlyContinue
if ($pp) {
  'name     : {0}' -f $pp.Name
  'cmdline  : {0}' -f $pp.CommandLine
  'started  : {0}' -f $pp.CreationDate
} else { '  parent 8476 is gone (miner orphaned)' }

''
'== console windows on this session'
Get-Process conhost,WindowsTerminal -ErrorAction SilentlyContinue | Select-Object Id, ProcessName, MainWindowHandle, MainWindowTitle | Format-Table -AutoSize | Out-String -Width 120

''
'== any scheduled tasks that relaunch mining'
Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskName -match 'mine|miner|srb|lol|llama' } | ForEach-Object {
  '  {0,-32} state={1}' -f $_.TaskName, $_.State
}

''
'== startup folder entries'
$su = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup"
Get-ChildItem $su -ErrorAction SilentlyContinue | ForEach-Object { '  {0}' -f $_.Name }

''
'== last 25 lines of miner log'
$log = 'C:\AI\logs\miner-pearl.txt'
if (Test-Path $log) {
  '  file: {0} bytes, written {1}' -f (Get-Item $log).Length, (Get-Item $log).LastWriteTime
  Get-Content $log -Tail 25
} else { '  no log at ' + $log }
