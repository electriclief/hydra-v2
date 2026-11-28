$ErrorActionPreference = 'SilentlyContinue'

'== versions from binary metadata'
foreach ($e in @('C:\AI\llama\llama-cli.exe','C:\AI\llama\llama-server.exe','C:\AI\miners\srbminer\SRBMiner-MULTI.exe','C:\AI\miners\lolminer\lolMiner.exe')) {
  $v = (Get-Item $e).VersionInfo
  '{0}' -f $e
  '   file={0}  product={1}  desc={2}' -f $v.FileVersion, $v.ProductVersion, $v.FileDescription
}

'== llama.cpp device enumeration (the Vulkan test)'
$o = Join-Path $env:TEMP 'llama-devices.txt'
Remove-Item $o -Force
$p = Start-Process -FilePath 'C:\AI\llama\llama-cli.exe' -ArgumentList '--list-devices' -WorkingDirectory 'C:\AI\llama' -RedirectStandardOutput $o -RedirectStandardError ($o + '.e') -WindowStyle Hidden -PassThru
if (-not $p.WaitForExit(45000)) { $p.Kill(); 'TIMEOUT listing devices' }
((Get-Content $o -Raw) + (Get-Content ($o + '.e') -Raw))

'== llama.cpp files on disk'
Get-ChildItem 'C:\AI\llama' -File | Where-Object { $_.Name -match 'llama-cli|llama-server|ggml|llama\.dll' } | ForEach-Object { '{0,-24} {1,12:N0}  {2:yyyy-MM-dd HH:mm}' -f $_.Name, $_.Length, $_.LastWriteTime }

'== desktop launchers'
Get-ChildItem 'C:\Users\User\Desktop\*.cmd' | ForEach-Object {
  '--- {0}  ({1:N0} bytes)' -f $_.Name, $_.Length
  Get-Content $_.FullName
  ''
}

'== defender'
'antivirus {0}  realtime {1}' -f (Get-MpComputerStatus).AntivirusEnabled, (Get-MpComputerStatus).RealTimeProtectionEnabled
(Get-MpPreference).ExclusionPath | ForEach-Object { 'exclusion {0}' -f $_ }

'== vc++ runtime'
$k = 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64'
if (Test-Path $k) { $r = Get-ItemProperty $k; 'VC++ 2015-2022 x64 installed={0} version={1}' -f $r.Installed, $r.Version } else { 'vc_redist x64 registry key MISSING' }

'== anything already running'
Get-Process | Where-Object { $_.Name -match 'llama|SRBMiner|lolMiner|xmrig|ccminer|miner|phoenix' } | ForEach-Object { '{0,-20} pid {1}' -f $_.Name, $_.Id }
'-- end running check'

'== scheduled tasks that would launch miners/llama'
Get-ScheduledTask | Where-Object { $_.TaskName -match 'miner|llama|srb|lol' } | ForEach-Object { '{0}  state={1}  exec={2}' -f $_.TaskName, $_.State, ($_.Actions.Execute -join ';') }
'-- end tasks'

'== startup folder'
foreach ($d in @("$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup", "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\Startup")) {
  Get-ChildItem $d -File | ForEach-Object { 'startup {0}' -f $_.FullName }
}
'-- end startup'

'== recent logs'
Get-ChildItem 'C:\AI\logs' -File | Sort-Object LastWriteTime -Descending | Select-Object -First 6 | ForEach-Object { '{0}  {1:yyyy-MM-dd HH:mm}  {2:N0} bytes' -f $_.Name, $_.LastWriteTime, $_.Length }
