$ErrorActionPreference = 'SilentlyContinue'
$log = 'C:\AI\version-probe.txt'
Remove-Item $log -Force -ErrorAction SilentlyContinue

function Probe([string]$exe, [string]$wd) {
  $o = Join-Path $env:TEMP ('probe_' + [IO.Path]::GetFileNameWithoutExtension($exe) + '.txt')
  Remove-Item $o -Force -ErrorAction SilentlyContinue
  $p = Start-Process -FilePath $exe -ArgumentList '--version' -WorkingDirectory $wd -RedirectStandardOutput $o -RedirectStandardError ($o + '.err') -WindowStyle Hidden -PassThru
  $done = $p.WaitForExit(20000)
  if (-not $done) { try { $p.Kill() } catch {} }
  $so = (Get-Content $o -Raw -ErrorAction SilentlyContinue)
  $se = (Get-Content ($o + '.err') -Raw -ErrorAction SilentlyContinue)
  Add-Content $log ('=== ' + $exe + ' exited=' + $done + ' code=' + $(if ($done) { $p.ExitCode } else { 'timeout' }))
  Add-Content $log (($so + $se) -replace "`r", '' )
  Add-Content $log ''
}

Probe 'C:\AI\llama\llama-cli.exe' 'C:\AI\llama'
Probe 'C:\AI\miners\lolminer\lolMiner.exe' 'C:\AI\miners\lolminer'
Probe 'C:\AI\miners\srbminer\SRBMiner-MULTI.exe' 'C:\AI\miners\srbminer'

Add-Content $log '=== file dates'
Add-Content $log ('llama-cli.exe  ' + (Get-Item C:\AI\llama\llama-cli.exe).LastWriteTime.ToString('yyyy-MM-dd HH:mm'))
Add-Content $log ('lolMiner.exe   ' + (Get-Item C:\AI\miners\lolminer\lolMiner.exe).LastWriteTime.ToString('yyyy-MM-dd HH:mm'))
Add-Content $log ('SRBMiner srbminer ' + (Get-Item C:\AI\miners\srbminer\SRBMiner-MULTI.exe).LastWriteTime.ToString('yyyy-MM-dd HH:mm'))
Add-Content $log ('SRBMiner srb380    ' + (Get-Item C:\AI\miners\srb380\SRBMiner-MULTI.exe).LastWriteTime.ToString('yyyy-MM-dd HH:mm'))

Get-Content $log -Raw
