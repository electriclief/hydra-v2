$ErrorActionPreference = 'SilentlyContinue'
"BOX_TIME=" + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')

'--- llama.cpp version'
Push-Location C:\AI\llama
$out = & .\llama-cli.exe --version 2>&1 | Out-String
$out.Trim()
Pop-Location

'--- srbminer version (inactive copy)'
Push-Location C:\AI\miners\srbminer
(& .\SRBMiner-MULTI.exe --version 2>&1 | Out-String).Trim()
Pop-Location

'--- srbminer version (running copy)'
(Get-Item C:\AI\miners\srb380\SRBMiner-MULTI.exe).LastWriteTime.ToString('yyyy-MM-dd HH:mm')

'--- lolminer version'
Push-Location C:\AI\miners\lolminer
(& .\lolMiner.exe --version 2>&1 | Out-String).Trim()
Pop-Location

'--- desktop launcher contents'
Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Filter *.cmd | ForEach-Object {
  "=== $($_.Name) ($($_.Length) bytes)"
  (Get-Content $_.FullName -Raw).Trim()
  ''
}

'--- report file'
"REPORT_EXISTS=" + (Test-Path C:\AI\report-miner1.md)
if (Test-Path C:\AI\report-miner1.md) { 'MTIME=' + (Get-Item C:\AI\report-miner1.md).LastWriteTime }

'--- internet check'
try { $r = Invoke-WebRequest -Uri 'https://api.github.com/repos/ggml-org/llama.cpp/releases/latest' -UseBasicParsing -TimeoutSec 20; 'GITHUB_OK latest=' + ($r.Content | ConvertFrom-Json).tag_name } catch { 'GITHUB_FAIL: ' + $_.Exception.Message }
