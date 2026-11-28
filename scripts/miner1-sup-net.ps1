$ErrorActionPreference = 'SilentlyContinue'
Write-Output "== supervisor pid 8476"
$p = Get-CimInstance Win32_Process -Filter "ProcessId=8476"
if ($p) {
  Write-Output ("pid={0} ppid={1} started={2}" -f $p.ProcessId, $p.ParentProcessId, $p.CreationDate)
  Write-Output ("cmd={0}" -f $p.CommandLine)
  $par = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $p.ParentProcessId)
  Write-Output ("parent={0} {1}" -f $par.Name, $par.CommandLine)
} else { Write-Output "pid 8476 gone" }

Write-Output ""
Write-Output "== all scripts under C:\AI\tools mentioning pearlhash or stall-recycle"
Select-String -Path 'C:\AI\tools\*.ps1','C:\AI\tools\*.cmd' -Pattern 'stall-recycle','pearlhash','60232' -ErrorAction SilentlyContinue |
  Select-Object Path, LineNumber, Line | Format-Table -AutoSize -Wrap | Out-String -Width 160

Write-Output ""
Write-Output "== network: adapters up, link quality"
Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object Name, InterfaceDescription, LinkSpeed, MacAddress | Format-Table -AutoSize | Out-String -Width 140
Write-Output "-- wifi"
netsh wlan show interfaces

Write-Output ""
Write-Output "== ping controller + stratum host"
Test-Connection -ComputerName 192.168.1.123 -Count 4 -ErrorAction SilentlyContinue | Select-Object Address, ResponseTime | Format-Table -AutoSize | Out-String
$s = Test-NetConnection -ComputerName pearlpow.unmineable.com -Port 3333 -InformationLevel Quiet
Write-Output ("pearlpool:3333 reachable={0}" -f $s)

Write-Output ""
Write-Output "== boot history / last shutdown reason"
Get-WinEvent -FilterHashtable @{LogName='System'; Id=6005,6006,6008,41} -MaxEvents 6 -ErrorAction SilentlyContinue |
  Select-Object TimeCreated, Id, @{n='msg';e={$_.Message.Substring(0,[Math]::Min(70,$_.Message.Length))}} | Format-Table -AutoSize | Out-String -Width 170
