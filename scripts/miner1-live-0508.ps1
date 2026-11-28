$ErrorActionPreference = 'SilentlyContinue'
Write-Output "== identity"
Write-Output ("host={0} ip={1}" -f $env:COMPUTERNAME, ((Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254*' } | Select-Object -Expand IPAddress) -join ','))
$os = Get-CimInstance Win32_OperatingSystem
Write-Output ("os={0} build={1} boot={2} uptime_h={3}" -f $os.Caption, $os.BuildNumber, $os.LastBootUpTime, [math]::Round(((Get-Date) - $os.LastBootUpTime).TotalHours,2))
$cs = Get-CimInstance Win32_ComputerSystem
Write-Output ("logical={0} ram_gb={1} model={2}" -f $cs.NumberOfLogicalProcessors, [math]::Round($cs.TotalPhysicalMemory/1GB,1), $cs.Model)

Write-Output ""
Write-Output "== display devices: PRESENT vs GHOST"
foreach ($d in (Get-PnpDevice -Class Display)) {
  $present = if ($d.Present) { 'PRESENT' } else { 'GHOST  ' }
  $loc = (Get-PnpDeviceProperty -InstanceId $d.InstanceId -KeyName 'DEVPKEY_Device_LocationInfo').Data
  Write-Output ("{0} {1,-30} status={2,-8} problem={3,-3} loc={4}" -f $present, $d.FriendlyName, $d.Status, $d.ProblemCode, $loc)
}
$p = Get-PnpDevice -Class Display -PresentOnly
Write-Output ("COUNT present={0} ok={1} notok={2} | all_incl_ghosts={3}" -f $p.Count, ($p|Where-Object Status -eq 'OK').Count, ($p|Where-Object Status -ne 'OK').Count, (Get-PnpDevice -Class Display).Count)

Write-Output ""
Write-Output "== any classless/unknown PCI device present (card without driver)"
$u = Get-PnpDevice -PresentOnly | Where-Object { $_.ProblemCode -ne 0 -and $_.ProblemCode -ne $null }
if ($u) { $u | Select-Object FriendlyName, Class, Status, ProblemCode | Format-Table -AutoSize | Out-String -Width 160 } else { Write-Output "none with a nonzero problem code" }

Write-Output ""
Write-Output "== miner / llama processes"
Get-CimInstance Win32_Process -Filter "Name='SRBMiner-MULTI.exe' OR Name='lolMiner.exe' OR Name='llama-cli.exe' OR Name='llama-server.exe' OR Name='powershell.exe'" |
  Where-Object { $_.CommandLine -match 'miner|srb|lol|llama|supervisor' } |
  ForEach-Object {
    Write-Output ("pid={0} ppid={1} name={2} started={3}" -f $_.ProcessId, $_.ParentProcessId, $_.Name, $_.CreationDate)
    Write-Output ("   cmd={0}" -f ($_.CommandLine -replace '\s+',' '))
  }

Write-Output ""
Write-Output "== listening miner api"
$c = Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in 60232,3333,8080,8127 }
if ($c) { $c | Select-Object LocalAddress,LocalPort,OwningProcess | Format-Table -AutoSize | Out-String } else { Write-Output "no miner api listening" }

Write-Output ""
Write-Output "== tool versions (file facts)"
foreach ($f in @('C:\AI\llama\llama-cli.exe','C:\AI\miners\srbminer\SRBMiner-MULTI.exe','C:\AI\miners\lolminer\lolMiner.exe')) {
  $i = Get-Item $f
  if ($i) { Write-Output ("{0}  ver={1}  mtime={2}" -f $f, $i.VersionInfo.FileVersion, $i.LastWriteTime.ToString('yyyy-MM-dd HH:mm')) }
  else { Write-Output ("{0} MISSING" -f $f) }
}
Write-Output ("vcredist_x64 reg: " + (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64').Version)
Write-Output ("defender exclusions: " + (((Get-MpPreference).ExclusionPath) -join ' | '))
Write-Output ("desktop cmd launchers: " + ((Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Filter *.cmd | Select-Object -Expand Name) -join ', '))

Write-Output ""
Write-Output "== supervisor log tail"
$lg = 'C:\AI\logs\visible-supervisor.txt'
if (Test-Path $lg) { Get-Content $lg -Tail 14 } else { Write-Output "no supervisor log" }

Write-Output ""
Write-Output "== miner log: last E-codes"
$ml = Get-ChildItem 'C:\AI\logs' -Filter *.txt | Sort-Object LastWriteTime -Descending | Select-Object -First 3
foreach ($f in $ml) { Write-Output ("-- {0} ({1})" -f $f.Name, $f.LastWriteTime.ToString('HH:mm:ss')); Get-Content $f.FullName -Tail 6 }
