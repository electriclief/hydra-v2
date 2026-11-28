# Runtime state (fresh probe): stray processes, VC++ redist version, existing report file, launchers.
$ErrorActionPreference = 'Continue'

'== running processes of interest'
$p = Get-Process -Name SRBMiner-MULTI,lolMiner,llama-server,llama-cli,ggml-rpc-server -ErrorAction SilentlyContinue
if ($p) { $p | Select-Object Id, ProcessName, StartTime | Format-Table -AutoSize | Out-String -Width 100 } else { '  none running' }

''
'== VC++ 2015-2022 redist installed'
$keys = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
$found = Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like '*Visual C++*' }
if ($found) { $found | Select-Object DisplayName, DisplayVersion | Sort-Object DisplayName -Unique | Format-Table -AutoSize | Out-String -Width 110 } else { '  no VC++ entries in uninstall registry' }
'vcruntime140.dll : {0}' -f (Get-Item 'C:\Windows\System32\vcruntime140.dll' -ErrorAction SilentlyContinue).VersionInfo.FileVersion
'msvcp140.dll     : {0}' -f (Get-Item 'C:\Windows\System32\msvcp140.dll' -ErrorAction SilentlyContinue).VersionInfo.FileVersion
'vcruntime140_1   : {0}' -f (Get-Item 'C:\Windows\System32\vcruntime140_1.dll' -ErrorAction SilentlyContinue).VersionInfo.FileVersion

''
'== existing report file'
$r = 'C:\AI\report-miner1.md'
if (Test-Path $r) { '  {0} bytes, last written {1}' -f (Get-Item $r).Length, (Get-Item $r).LastWriteTime } else { '  MISSING' }

''
'== desktop launchers'
$d = [Environment]::GetFolderPath('Desktop')
Get-ChildItem $d -Filter *.cmd | ForEach-Object { '  {0,-38} {1} bytes  {2:yyyy-MM-dd HH:mm}' -f $_.Name, $_.Length, $_.LastWriteTime }
