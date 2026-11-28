$ErrorActionPreference = 'Continue'
Write-Output "=== report head (60 lines) ==="
Get-Content C:\AI\report-miner1.md -TotalCount 60
Write-Output ""
Write-Output "=== grep install/version lines in report ==="
Select-String -Path C:\AI\report-miner1.md -Pattern 'b12|llama|SRBMiner|srbminer|lolMiner|version|C:\\AI' -SimpleMatch:$false | Select-Object -First 40 | ForEach-Object { Write-Output ($_.LineNumber.ToString() + ": " + $_.Line) }
Write-Output ""
Write-Output "=== llama build check (llama-bench --version) ==="
$o = Join-Path $env:TEMP 'llv.txt'
$e = Join-Path $env:TEMP 'llv.err.txt'
Remove-Item $o,$e -Force -ErrorAction SilentlyContinue
$p = Start-Process -FilePath 'C:\AI\llama\llama-bench.exe' -ArgumentList '--version' -WorkingDirectory 'C:\AI\llama' -RedirectStandardOutput $o -RedirectStandardError $e -WindowStyle Hidden -PassThru
$done = $p.WaitForExit(15000)
if (-not $done) { try { $p.Kill() } catch {} ; Write-Output "TIMEOUT on --version" } else { Write-Output ("exit=" + $p.ExitCode) }
Write-Output ("OUT: " + ((Get-Content $o -Raw -ErrorAction SilentlyContinue) -replace "`r",''))
Write-Output ("ERR: " + ((Get-Content $e -Raw -ErrorAction SilentlyContinue) -replace "`r",''))
Write-Output ""
Write-Output "=== launcher contents ==="
Get-ChildItem 'C:\Users\User\Desktop' -Filter *.cmd | ForEach-Object { Write-Output ("--- " + $_.Name); Get-Content $_.FullName | ForEach-Object { Write-Output ("    " + $_) } }
Write-Output "=== end ==="
