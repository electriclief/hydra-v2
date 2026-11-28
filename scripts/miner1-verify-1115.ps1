$ErrorActionPreference = 'Continue'
$env:PATH = 'C:\AI\llama;' + $env:PATH

'== llama.cpp version'
& 'C:\AI\llama\llama-cli.exe' --version 2>&1 | Select-Object -First 12

''
'== llama.cpp devices (Vulkan enumeration)'
& 'C:\AI\llama\llama-cli.exe' --list-devices 2>&1 | Select-Object -First 40

''
'== llama-server present'
foreach ($e in @('C:\AI\llama\llama-server.exe','C:\AI\llama\llama-server-impl.dll','C:\AI\llama\ggml-vulkan.dll')) {
  if (Test-Path $e) { '{0}  {1:N0} bytes' -f $e, (Get-Item $e).Length } else { '{0}  MISSING' -f $e }
}

''
'== SRBMiner version'
& 'C:\AI\miners\srbminer\SRBMiner-MULTI.exe' --version 2>&1 | Select-Object -First 15

''
'== lolMiner version'
& 'C:\AI\miners\lolminer\lolMiner.exe' --version 2>&1 | Select-Object -First 15

''
'== desktop launchers'
Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Filter *.cmd | ForEach-Object { 'launcher  {0}' -f $_.Name }

''
'== existing report'
if (Test-Path 'C:\AI\report-miner1.md') { 'lines: ' + (Get-Content 'C:\AI\report-miner1.md').Count } else { 'no report' }

''
'== any miner/llama already running'
Get-Process | Where-Object { $_.ProcessName -match 'SRBMiner|lolMiner|llama|XMRig|PhoenixMiner' } | ForEach-Object { '{0} pid={1}' -f $_.ProcessName, $_.Id }
