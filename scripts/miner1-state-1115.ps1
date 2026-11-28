$ErrorActionPreference = 'Continue'
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
Write-Output ("hostname=" + $env:COMPUTERNAME)
Write-Output ("os=" + $os.Caption + " build=" + $os.BuildNumber + " ver=" + $os.Version)
Write-Output ("arch=" + $os.OSArchitecture)
Write-Output ("logical_cpus=" + $cs.NumberOfLogicalProcessors + " sockets=" + $cs.NumberOfProcessors)
Write-Output ("ram_gb=" + [math]::Round($cs.TotalPhysicalMemory/1GB,2))
Write-Output ("ram_free_gb=" + [math]::Round($os.FreePhysicalMemory/1MB,2))
Write-Output ("c_free_gb=" + [math]::Round((Get-PSDrive C).Free/1GB,2) + " c_used_gb=" + [math]::Round((Get-PSDrive C).Used/1GB,2))
Write-Output ("whoami=" + (whoami))
Write-Output ("psver=" + $PSVersionTable.PSVersion.ToString())
Write-Output ("lastboot=" + $os.LastBootUpTime)

Write-Output "--- C:\AI depth 2 ---"
if (Test-Path C:\AI) {
  Get-ChildItem C:\AI -Depth 1 -ErrorAction SilentlyContinue | ForEach-Object { Write-Output ($_.FullName + $(if ($_.PSIsContainer) { "\" } else { "  " + $_.Length })) }
} else { Write-Output "NO_C_AI" }

Write-Output "--- desktop ---"
$dt = [Environment]::GetFolderPath('Desktop')
Write-Output ("desktop=" + $dt)
Get-ChildItem $dt -Filter *.cmd -ErrorAction SilentlyContinue | ForEach-Object { Write-Output ("LAUNCHER " + $_.Name) }

Write-Output "--- tool presence ---"
foreach ($p in @('C:\AI\llama','C:\AI\miners\srbminer','C:\AI\miners\lolminer','C:\AI\report-miner1.md')) {
  Write-Output ($p + " exists=" + (Test-Path $p))
}
foreach ($e in @('C:\AI\llama\llama-server.exe','C:\AI\llama\llama-cli.exe','C:\AI\llama\llama-bench.exe','C:\AI\miners\srbminer\SRBMiner-MULTI.exe','C:\AI\miners\lolminer\lolMiner.exe')) {
  if (Test-Path $e) { Write-Output ($e + "  ver=" + (Get-Item $e).VersionInfo.FileVersion + "  size=" + (Get-Item $e).Length) } else { Write-Output ($e + " MISSING") }
}
foreach ($d0 in @('C:\AI\miners\srbminer','C:\AI\miners\lolminer','C:\AI\llama')) {
  if (Test-Path $d0) { $v = Get-ChildItem $d0 -Filter *.json -ErrorAction SilentlyContinue | Select-Object -First 1; Write-Output ("dirfiles " + $d0 + " count=" + (Get-ChildItem $d0 -File -ErrorAction SilentlyContinue).Count) }
}

Write-Output "--- vc runtime dlls ---"
foreach ($d in @('C:\Windows\System32\vcruntime140.dll','C:\Windows\System32\vcruntime140_1.dll','C:\Windows\System32\msvcp140.dll')) {
  if (Test-Path $d) { Write-Output ($d + " " + (Get-Item $d).VersionInfo.FileVersion) } else { Write-Output ($d + " MISSING") }
}

Write-Output "--- defender exclusions ---"
try { $x = (Get-MpPreference).ExclusionPath; if ($x) { $x | ForEach-Object { Write-Output ("EXCL " + $_) } } else { Write-Output "EXCL none" } } catch { Write-Output ("defender_query_failed: " + $_.Exception.Message) }

Write-Output "--- running procs of interest ---"
$procs = Get-Process | Where-Object { $_.ProcessName -match 'llama|srbminer|lolminer' }
if ($procs) { $procs | ForEach-Object { Write-Output ($_.ProcessName + " pid=" + $_.Id) } } else { Write-Output "none running" }
Write-Output "--- end ---"
