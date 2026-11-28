$ErrorActionPreference = 'Continue'
Write-Output "--- listening 8142 / 60232 ---"
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in 22,8142,60232 } | ForEach-Object { $oid=$_.OwningProcess; $pn=(Get-Process -Id $oid -ErrorAction SilentlyContinue).ProcessName; Write-Output ($_.LocalAddress + ":" + $_.LocalPort + " pid=" + $oid + " " + $pn) }
Write-Output "--- what starts EchidnaAccess ---"
foreach ($t in (Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.Actions | Where-Object { $_.Execute -match 'powershell|Echidna' } })) {
  Write-Output ("TASK " + $t.TaskPath + $t.TaskName + " state=" + $t.State + " | " + (($t.Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments }) -join ' ; '))
}
foreach ($k in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Run','HKLM:\Software\Microsoft\Windows\CurrentVersion\Run')) {
  $p = Get-ItemProperty $k -ErrorAction SilentlyContinue
  if ($p) { $p.PSObject.Properties | Where-Object { $_.Name -notmatch '^PS' } | ForEach-Object { Write-Output ("RUN [" + $k + "] " + $_.Name + " = " + $_.Value) } }
}
Get-ChildItem 'C:\ProgramData\Microsoft\Windows\Start Menu\Programs\StartUp' -ErrorAction SilentlyContinue | ForEach-Object { Write-Output ("STARTUP " + $_.Name) }
Write-Output "--- EchidnaAccess files ---"
Get-ChildItem 'C:\ProgramData\EchidnaAccess' -ErrorAction SilentlyContinue | ForEach-Object { Write-Output ($_.Name + " " + $_.Length + " " + $_.LastWriteTime) }
Write-Output "--- head of EchidnaAccess.ps1 ---"
Get-Content 'C:\ProgramData\EchidnaAccess\EchidnaAccess.ps1' -TotalCount 25 -ErrorAction SilentlyContinue
Write-Output "--- firewall rules mentioning 8142 ---"
Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'Echidna|8142' } | ForEach-Object { Write-Output ("FW " + $_.DisplayName + " enabled=" + $_.Enabled + " dir=" + $_.Direction + " action=" + $_.Action) }
Write-Output "--- end ---"
