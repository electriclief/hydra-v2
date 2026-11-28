$ErrorActionPreference = 'Continue'
Write-Output "--- any hydra / ProcessWrapper on this box ---"
$h = Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'node|python|ProcessWrapper' -and $_.CommandLine -match 'hydra|ProcessWrapper|wrapper' }
if ($h) { $h | ForEach-Object { Write-Output ($_.Name + " pid=" + $_.ProcessId + " | " + $_.CommandLine) } } else { Write-Output "none - no hydra ProcessWrapper process on miner1" }
Write-Output "--- all powershell/cmd processes and their command lines ---"
Get-CimInstance Win32_Process -Filter "Name='powershell.exe' OR Name='cmd.exe' OR Name='conhost.exe'" | ForEach-Object { Write-Output ($_.Name + " pid=" + $_.ProcessId + " ppid=" + $_.ParentProcessId + " created=" + $_.CreationDate + " | " + $_.CommandLine) }
Write-Output "--- free ram / uptime now ---"
$os = Get-CimInstance Win32_OperatingSystem
Write-Output ("free_mb=" + [math]::Round($os.FreePhysicalMemory/1KB,0) + " uptime_h=" + [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours,1))
Write-Output "--- end ---"
