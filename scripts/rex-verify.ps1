$p = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -ErrorAction SilentlyContinue
'SAC=' + $(if ($p -and $p.PSObject.Properties.Name -contains 'VerifiedAndReputablePolicyState') { $p.VerifiedAndReputablePolicyState } else { 'unset' })
'api=' + (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon').AutoAdminLogon
'sshd=' + (Get-Service sshd).Status + '/' + (Get-Service sshd).StartType
$e = Get-ChildItem 'C:\AI\miners' -Recurse -Filter 'SRBMiner-MULTI.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if ($e) { 'miner=' + $e.FullName + ' ' + [math]::Round($e.Length / 1MB, 1) + 'MB' } else { 'miner=MISSING' }
'exclusions=' + (((Get-MpPreference).ExclusionPath) -join ',')
'boot=' + ([Management.ManagementDateTimeConverter]::ToDateTime((Get-CimInstance Win32_OperatingSystem).LastBootUpTime)).ToString('yyyy-MM-dd HH:mm:ss')
