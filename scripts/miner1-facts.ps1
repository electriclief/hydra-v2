$ErrorActionPreference = 'SilentlyContinue'
$os  = Get-CimInstance Win32_OperatingSystem
$cs  = Get-CimInstance Win32_ComputerSystem
$cpu = Get-CimInstance Win32_Processor

"HOST=$env:COMPUTERNAME"
"OS=$($os.Caption) build $($os.BuildNumber) version $($os.Version)"
$ips = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' } |
  ForEach-Object { '{0}/{1}' -f $_.IPAddress, $_.InterfaceAlias }
"IPs=$($ips -join ', ')"
"CPU=$($cpu.Name.Trim()) cores=$($cpu.NumberOfCores) threads=$($cpu.NumberOfLogicalProcessors)"
"RAM_GB=$([math]::Round($cs.TotalPhysicalMemory/1GB,1))"
"MFG=$($cs.Manufacturer) MODEL=$($cs.Model)"

'--- disks'
Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
  'DISK {0} free={1}GB total={2}GB' -f $_.DeviceID, [math]::Round($_.FreeSpace/1GB,1), [math]::Round($_.Size/1GB,1)
}

'--- existing paths'
foreach ($p in 'C:\AI','C:\AI\llama','C:\AI\miners','C:\AI\miners\srbminer','C:\AI\miners\lolminer') {
  '{0} exists={1}' -f $p, (Test-Path $p)
}

'--- miner / llama processes'
$pr = Get-Process | Where-Object { $_.ProcessName -match 'srbminer|lolminer|^llama|ggml' }
if ($pr) { $pr | ForEach-Object { 'PROC {0} pid={1}' -f $_.ProcessName, $_.Id } } else { 'none running' }

'--- vc_redist present'
$vcr = Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\VisualStudio\14.0\VC\Runtimes\x64'
if ($vcr) { "VCRUNTIME installed=$($vcr.Installed) version=$($vcr.Version)" } else { 'VCRUNTIME not installed' }

'--- desktop path'
"DESKTOP=$([Environment]::GetFolderPath('Desktop'))"
"IS_ADMIN=" + ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
