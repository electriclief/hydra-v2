$ErrorActionPreference = 'Continue'
Write-Output "--- parent chain of pid 9648 ---"
$cur = 9648
for ($i = 0; $i -lt 5; $i++) {
  $pp = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $cur) -ErrorAction SilentlyContinue
  if (-not $pp) { Write-Output ("pid " + $cur + " not found"); break }
  Write-Output ("pid=" + $pp.ProcessId + " name=" + $pp.Name + " parent=" + $pp.ParentProcessId + " session=" + $pp.SessionId + " created=" + $pp.CreationDate + " cmd=" + ($pp.CommandLine -replace "`r?`n",' '))
  if (-not $pp.ParentProcessId -or $pp.ParentProcessId -eq 0) { break }
  $cur = $pp.ParentProcessId
}
Write-Output "--- special windows / visible sessions ---"
Write-Output ("session id of this ssh session procs: " + (Get-Process -Id $PID).SessionId)
query session 2>&1 | ForEach-Object { Write-Output ("QS " + $_) }
Write-Output "--- nvidia-smi ---"
$nsm = 'C:\Windows\System32\nvidia-smi.exe'
if (Test-Path $nsm) {
  & $nsm --query-gpu=index,name,pci.bus_id,driver_version,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv 2>&1 | ForEach-Object { Write-Output ("SMI " + $_) }
} else { Write-Output "nvidia-smi not at system32" ; Get-ChildItem 'C:\Program Files\NVIDIA Corporation\NVSMI' -ErrorAction SilentlyContinue | ForEach-Object { Write-Output $_.Name } }
Write-Output "--- miner log tail ---"
if (Test-Path 'C:\AI\logs\miner-pearl.txt') {
  Write-Output ("log_size=" + (Get-Item 'C:\AI\logs\miner-pearl.txt').Length + " mtime=" + (Get-Item 'C:\AI\logs\miner-pearl.txt').LastWriteTime)
  Get-Content 'C:\AI\logs\miner-pearl.txt' -Tail 30
} else { Write-Output "miner-pearl.txt MISSING (log may be elsewhere: check C:\AI\miners\logs)" }
Write-Output "--- srbminer own log dir ---"
Get-ChildItem 'C:\AI\miners\srbminer' -Filter '*.txt' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 3 | ForEach-Object { Write-Output ($_.Name + " " + $_.Length + " " + $_.LastWriteTime) }
Write-Output "--- end ---"
