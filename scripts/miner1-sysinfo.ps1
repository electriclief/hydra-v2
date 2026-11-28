$ErrorActionPreference = 'SilentlyContinue'
'== identity'
'hostname   {0}' -f $env:COMPUTERNAME
'user       {0}' -f (whoami)
$cs = Get-CimInstance Win32_ComputerSystem
'vendor     {0}' -f $cs.Manufacturer
'model      {0}' -f $cs.Model
'cores(phys){0}' -f (Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfCores -Sum).Sum
'threads    {0}' -f (Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum
'cpu        {0}' -f (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
'ram GB     {0:N1}' -f ($cs.TotalPhysicalMemory / 1GB)
$os = Get-CimInstance Win32_OperatingSystem
'os         {0} build {1}' -f $os.Caption, $os.BuildNumber

'== privilege'
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$pr = New-Object Security.Principal.WindowsPrincipal($id)
'is admin (elevated token): {0}' -f $pr.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

'== disks'
Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {
  '{0} free {1:N1} GB of {2:N1} GB' -f $_.DeviceID, ($_.FreeSpace/1GB), ($_.Size/1GB)
}

'== existing tooling under C:\AI'
if (Test-Path 'C:\AI') {
  Get-ChildItem 'C:\AI' -Directory | ForEach-Object { 'dir  {0}' -f $_.FullName }
} else { 'C:\AI does not exist' }

'== specific paths'
foreach ($p in @('C:\AI\llama','C:\AI\miners','C:\AI\miners\srbminer','C:\AI\miners\lolminer','C:\AI\miners\srb380','C:\Windows\System32\vulkan-1.dll','C:\Windows\System32\OpenCL.dll','C:\Windows\System32\vcruntime140.dll','C:\Windows\System32\msvcp140.dll','C:\Users\User\Desktop')) {
  '{0,-44} {1}' -f $p, $(if (Test-Path $p) { 'present' } else { 'MISSING' })
}

'== tool exes'
foreach ($e in @('C:\AI\llama\llama-cli.exe','C:\AI\llama\llama-server.exe','C:\AI\miners\srbminer\SRBMiner-MULTI.exe','C:\AI\miners\lolminer\lolMiner.exe')) {
  if (Test-Path $e) { '{0}  {1:yyyy-MM-dd HH:mm}  {2:N0} bytes' -f $e, (Get-Item $e).LastWriteTime, (Get-Item $e).Length } else { '{0}  MISSING' -f $e }
}

'== downloaders'
'curl.exe   {0}' -f (Get-Command curl.exe).Source
'tar.exe    {0}' -f (Get-Command tar.exe).Source

'== nvidia'
& nvidia-smi --query-gpu=index,name,memory.total,driver_version,compute_cap --format=csv,noheader 2>&1

'== defender'
$mp = Get-MpComputerStatus
'antivirus enabled {0}  realtime {1}' -f $mp.AntivirusEnabled, $mp.RealTimeProtectionEnabled
(Get-MpPreference).ExclusionPath | ForEach-Object { 'exclusion {0}' -f $_ }

'== desktop'
[Environment]::GetFolderPath('Desktop')
Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Filter *.cmd | ForEach-Object { 'launcher {0}' -f $_.Name }
