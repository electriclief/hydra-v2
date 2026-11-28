$ErrorActionPreference = 'SilentlyContinue'
$log = 'C:\AI\logs\miner-pearl.txt'
Write-Output ("log={0} size_kb={1} mtime={2}" -f $log, [math]::Round((Get-Item $log).Length/1KB,1), (Get-Item $log).LastWriteTime)
Write-Output ""
Write-Output "== every E1008 / backend error line in current log"
Select-String -Path $log -Pattern 'E1008|backend error|failed' | ForEach-Object { $_.Line } | Select-Object -Last 15
Write-Output ""
Write-Output "== init / device enumeration block of the running instance"
$lines = Get-Content $log
$idx = ($lines | Select-String -Pattern 'starting miner|SRBMiner-MULTI 3\.|Devices' | Select-Object -Last 1)
Write-Output ("lines total={0}" -f $lines.Count)
$lines | Where-Object { $_ -match 'Pearl GPU\d init|reported total memory|reported free memory|algorithm pear' } | Select-Object -Last 10
Write-Output ""
Write-Output "== llama.cpp vulkan artefacts"
Get-ChildItem 'C:\AI\llama' -Filter '*vulkan*' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 5 -Expand Name
Write-Output ("ggml-vulkan.dll present={0}" -f (Test-Path 'C:\AI\llama\ggml-vulkan.dll'))
Write-Output ("build-info: " + ((Get-ChildItem 'C:\AI\llama' -Filter '*build-info*' | Select-Object -First 1 -Expand Name)))
Write-Output ""
Write-Output "== llama dir top"
Get-ChildItem 'C:\AI\llama' -File | Select-Object -First 12 Name, Length | Format-Table -AutoSize | Out-String -Width 120
Write-Output "== lolMiner version string"
$p = Start-Process -FilePath 'C:\AI\miners\lolminer\lolMiner.exe' -ArgumentList '--version' -WorkingDirectory 'C:\AI\miners\lolminer' -RedirectStandardOutput 'C:\Users\User\lm.txt' -RedirectStandardError 'C:\Users\User\lm.err' -WindowStyle Hidden -PassThru
$p.WaitForExit(15000) | Out-Null
if (-not $p.HasExited) { $p.Kill() }
(Get-Content 'C:\Users\User\lm.txt' -Raw) + (Get-Content 'C:\Users\User\lm.err' -Raw)
