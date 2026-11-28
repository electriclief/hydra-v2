$ErrorActionPreference = 'SilentlyContinue'
Write-Output ("now={0}" -f (Get-Date).ToString('HH:mm:ss'))
Write-Output "== report tail 6 (verify append landed)"
Get-Content 'C:\AI\report-miner1.md' -Tail 6
Write-Output ""
Write-Output "== report section headers added today"
Select-String -Path 'C:\AI\report-miner1.md' -Pattern '^## run log' | ForEach-Object { $_.Line }
Write-Output ""
Write-Output "== miner health now"
$d = Invoke-RestMethod 'http://127.0.0.1:60232/' -TimeoutSec 8
$a = @($d.algorithms)[0]
Write-Output ("ver={0} mining_time={1}s total={2:N0} H/s gpu0={3:N0} gpu1={4} gpu2={5} A{6} R{7}" -f $d.miner_version, $d.mining_time, $a.hashrate.'1min', $a.hashrate.gpu.gpu0, $a.hashrate.gpu.gpu1, $a.hashrate.gpu.gpu2, $a.shares.accepted, $a.shares.rejected)
Write-Output ("miner pid={0}" -f (Get-CimInstance Win32_Process -Filter "Name='SRBMiner-MULTI.exe'").ProcessId)
