$ErrorActionPreference = 'SilentlyContinue'

'--- SRBMiner version from ReadMe'
(Get-Content 'C:\AI\miners\srbminer\ReadMe.txt' -TotalCount 6) -join ' || '

'--- desktop launchers'
Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Filter *.cmd | ForEach-Object {
  "=== $($_.Name) ($($_.Length) bytes)"
  ((Get-Content $_.FullName -Raw) -replace "`r", '').TrimEnd()
  '---'
}

'--- report file'
"EXISTS=" + (Test-Path 'C:\AI\report-miner1.md')
if (Test-Path 'C:\AI\report-miner1.md') { 'MTIME=' + (Get-Item 'C:\AI\report-miner1.md').LastWriteTime }

'--- who starts the running miner'
if (Test-Path 'C:\AI\tools\mine-overnight.ps1') {
  'MINE_OVERNIGHT:'
  ((Get-Content 'C:\AI\tools\mine-overnight.ps1' -Raw) -replace "`r", '').TrimEnd()
} else { 'no mine-overnight.ps1' }

'--- internet'
$c = & curl.exe -s -m 25 https://api.github.com/repos/ggml-org/llama.cpp/releases/latest 2>&1
if ($LASTEXITCODE -eq 0 -and $c) {
  $j = $c | ConvertFrom-Json
  'GITHUB_OK tag=' + $j.tag_name
  ($j.assets | Where-Object { $_.name -match 'vulkan' } | ForEach-Object { 'ASSET ' + $_.name + ' ' + [math]::Round($_.size/1MB,1) + 'MB' }) -join "`n"
} else { 'GITHUB_FAIL rc=' + $LASTEXITCODE }
