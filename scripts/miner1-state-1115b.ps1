$ErrorActionPreference = 'Continue'
Write-Output "--- SRBMiner process detail ---"
$p = Get-Process -Id 9648 -ErrorAction SilentlyContinue
if ($p) {
  Write-Output ("name=" + $p.ProcessName + " pid=" + $p.Id)
  Write-Output ("start=" + $p.StartTime + "  cpu_s=" + [math]::Round($p.CPU,1))
  Write-Output ("ws_mb=" + [math]::Round($p.WorkingSet64/1MB,1) + " threads=" + $p.Threads.Count)
  Write-Output ("mainWindowTitle='" + $p.MainWindowTitle + "'  handle=" + $p.MainWindowHandle)
  Write-Output ("sessionId=" + $p.SessionId)
} else { Write-Output "pid 9648 gone" }
Write-Output "--- command line of miner procs ---"
Get-CimInstance Win32_Process -Filter "Name LIKE '%SRBMiner%' OR Name LIKE '%lolMiner%' OR Name LIKE '%llama%'" | ForEach-Object {
  Write-Output ("cmd: " + $_.Name + " | " + $_.CommandLine)
  Write-Output ("  started=" + $_.CreationDate + " session=" + $_.SessionId)
}
Write-Output "--- who has windows (visible consoles) ---"
Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | ForEach-Object { Write-Output ("WIN [" + $_.ProcessName + ":" + $_.Id + "] " + $_.MainWindowTitle) }
Write-Output "--- llama build marker ---"
foreach ($f in @('C:\AI\llama\llama-bench.exe','C:\AI\llama\ggml-vulkan.dll','C:\AI\llama\llama-server.exe')) { if (Test-Path $f) { Write-Output ($f + " mtime=" + (Get-Item $f).LastWriteTime.ToString('yyyy-MM-dd HH:mm')) } }
Write-Output ("llama_dir_mtime=" + (Get-Item 'C:\AI\llama').LastWriteTime.ToString('yyyy-MM-dd HH:mm'))
Get-ChildItem 'C:\AI\llama' -Filter '*.txt' -ErrorAction SilentlyContinue | ForEach-Object { Write-Output ("txt " + $_.Name + " = " + ((Get-Content $_.FullName -Raw) -replace "`r?`n",' | ').Substring(0,[math]::Min(300,((Get-Content $_.FullName -Raw)).Length))) }
Write-Output "--- known version files ---"
foreach ($f in @('C:\AI\logs\lolminer-ver.txt','C:\AI\logs\ver-final.txt','C:\AI\logs\probe_llama-cli_out.txt','C:\AI\logs\probe_lolMiner_out.txt','C:\AI\logs\llama-devices.txt')) {
  if (Test-Path $f) { Write-Output ("== " + $f); Get-Content $f -Raw | ForEach-Object { Write-Output ($_ -replace "`r",'') } }
}
Write-Output "--- video controllers + driver dates ---"
Get-CimInstance Win32_VideoController | ForEach-Object { Write-Output ($_.Name + " | drv=" + $_.DriverVersion + " | drvdate=" + $_.DriverDate + " | status=" + $_.Status + " | cfgmgr=" + $_.ConfigManagerErrorCode + " | pnp=" + $_.PNPDeviceID) }
Write-Output "--- report tail ---"
if (Test-Path C:\AI\report-miner1.md) { Write-Output ("report_mtime=" + (Get-Item C:\AI\report-miner1.md).LastWriteTime); Get-Content C:\AI\report-miner1.md -Tail 25 }
Write-Output "--- end ---"
