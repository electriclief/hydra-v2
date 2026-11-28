# Launcher contents + what llama.cpp's Vulkan backend can actually see.
$ErrorActionPreference = 'Continue'

'== desktop launcher contents'
$d = [Environment]::GetFolderPath('Desktop')
Get-ChildItem $d -Filter *.cmd | ForEach-Object {
  '--- {0}' -f $_.Name
  Get-Content $_.FullName | ForEach-Object { '    {0}' -f $_ }
}

''
'== llama.cpp devices (Vulkan enumeration)'
Push-Location 'C:\AI\llama'
$out = & '.\llama-cli.exe' --list-devices 2>&1 | Out-String
Pop-Location
$out

''
'== models on disk'
if (Test-Path 'C:\AI\models') {
  Get-ChildItem 'C:\AI\models' -Recurse -File -ErrorAction SilentlyContinue | Select-Object Name, @{n='GB';e={[math]::Round($_.Length/1GB,2)}}, LastWriteTime | Format-Table -AutoSize | Out-String -Width 120
} else { '  no model dir' }
