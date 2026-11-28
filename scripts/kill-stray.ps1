$ErrorActionPreference = 'SilentlyContinue'
Stop-Process -Id 8052 -ErrorAction SilentlyContinue
Start-Sleep -Seconds 5
'--- SRBMiner processes now'
Get-Process -Name 'SRBMiner-MULTI' -ErrorAction SilentlyContinue | ForEach-Object {
  'PID={0} SESSION={1} WS_MB={2} START={3}' -f $_.Id, $_.SessionId, [math]::Round($_.WorkingSet64/1MB,0), $_.StartTime
}
if (-not (Get-Process -Name 'SRBMiner-MULTI' -ErrorAction SilentlyContinue)) { 'none' }
'--- live api'
try {
  $a = Invoke-RestMethod 'http://127.0.0.1:60220/' -TimeoutSec 8
  $g = @($a.algorithms)[0]
  'rate15m={0} A={1} R={2}' -f $g.hashrate.'15min', $g.shares.accepted, $g.shares.rejected
} catch { 'API_FAIL ' + $_.Exception.Message }
