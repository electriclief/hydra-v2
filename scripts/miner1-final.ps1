$ErrorActionPreference = 'SilentlyContinue'
Write-Output ("now={0}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))
Write-Output "== visible-supervisor.txt tail 8"
Get-Content 'C:\AI\logs\visible-supervisor.txt' -Tail 8
Write-Output ""
Write-Output "== E1008 lines with timestamps (last 4)"
Select-String -Path 'C:\AI\logs\miner-pearl.txt' -Pattern 'E1008' | ForEach-Object { $_.Line } | Select-Object -Last 4
Write-Output ""
Write-Output "== miner process now"
Get-CimInstance Win32_Process -Filter "Name='SRBMiner-MULTI.exe'" | ForEach-Object { Write-Output ("pid={0} ppid={1} started={2}" -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate) }
Write-Output ""
Write-Output "== leftovers from probes? (any powershell running a miner1-*.ps1 from C:\Users\User)"
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -match 'C:/Users/User/miner1-|C:\\Users\\User\\miner1-' } | ForEach-Object { Write-Output ("LEFTOVER pid={0} {1}" -f $_.ProcessId, $_.CommandLine) }
Write-Output "done"
