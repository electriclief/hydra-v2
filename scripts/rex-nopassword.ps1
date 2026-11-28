$ErrorActionPreference = 'Continue'
$out = New-Object System.Collections.Generic.List[string]
$out.Add('whoami=' + (whoami))

# 1. Clear the account password without prompting. `net user User ""` is the cmd spelling; through PowerShell it hands
# net.exe an empty argument and net.exe then PROMPTS for a password on a console it does not have, which is a hang, not
# a change. ADSI SetPassword("") does it directly and needs no old password when the caller is an administrator.
try {
  $u = [ADSI]"WinNT://DESKTOP-QMV3L4J/User,user"
  $u.SetPassword("")
  $out.Add('PASS password cleared (ADSI SetPassword "")')
} catch {
  $out.Add('FAIL SetPassword: ' + $_.Exception.Message)
}

# 2. Password never expires, so a blank one cannot be treated as expired and forced into a change prompt at logon.
try {
  $u = [ADSI]"WinNT://DESKTOP-QMV3L4J/User,user"
  $flags = [int]$u.UserFlags.Value
  if (-not ($flags -band 0x10000)) {
    $u.UserFlags = $flags -bor 0x10000
    $u.SetInfo()
    $out.Add('PASS UF_DONT_EXPIRE_PASSWD set')
  } else {
    $out.Add('PASS password already never expires')
  }
} catch {
  $out.Add('WARN expire flag: ' + $_.Exception.Message)
}

# 3. Auto-logon: the box lands on the desktop with nobody at the keyboard.
$w = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
Set-ItemProperty -Path $w -Name AutoAdminLogon -Value '1' -Type String
Set-ItemProperty -Path $w -Name DefaultUserName -Value 'User' -Type String
Set-ItemProperty -Path $w -Name DefaultDomainName -Value 'DESKTOP-QMV3L4J' -Type String
Set-ItemProperty -Path $w -Name DefaultPassword -Value '' -Type String
$v = Get-ItemProperty $w
$out.Add('PASS autologon=' + $v.AutoAdminLogon + ' as ' + $v.DefaultDomainName + '\' + $v.DefaultUserName)

# 4. No lock screen and no sleep: a mining box must not idle into a prompt or stop the card.
New-Item -Path 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization' -Force | Out-Null
Set-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization' -Name NoLockScreen -Value 1 -Type DWord
& powercfg.exe /change standby-timeout-ac 0 | Out-Null
& powercfg.exe /change monitor-timeout-ac 0 | Out-Null
& powercfg.exe /change disk-timeout-ac 0 | Out-Null
$out.Add('PASS NoLockScreen=1, sleep off (ac)')

# 5. Read back what the account and the services say now.
$na = & net.exe user User 2>&1
foreach ($l in ($na | Select-String 'Password last set|Password required|Password expires|Account active')) { $out.Add('  ' + $l.Line.Trim()) }
$out.Add('sshd=' + (Get-Service sshd).Status + ' start=' + (Get-Service sshd).StartType)
($out -join "`n")
