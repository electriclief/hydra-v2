# rex-sac-check.ps1 - what is blocking the miner binary, and can it be switched off.
#
#   -Fix    apply the switch (Smart App Control -> Off). One-way: Windows only turns it back on with a clean install.
#
# The popup and the console error are the same control: "An Application Control policy has blocked this file.
# Malicious binary reputation" is Windows 11's Smart App Control (VerifiedAndReputablePolicyState), not SmartScreen and
# not Defender. SmartScreen can be dismissed with "Run anyway"; SAC cannot - it has no per-file allow, and its
# exclusions do not apply. For a mining box the only ways forward are SAC off, or a signed miner (these are unsigned).
param([switch]$Fix)

$ErrorActionPreference = 'Continue'
$out = New-Object System.Collections.Generic.List[string]
function Say($t, $m) { $out.Add('[' + $t + '] ' + $m); Write-Output ('[' + $t + '] ' + $m) }

$key = 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy'
$props = Get-ItemProperty -Path $key -ErrorAction SilentlyContinue
$state = $null
if ($props -and ($props.PSObject.Properties.Name -contains 'VerifiedAndReputablePolicyState')) {
  $state = [int]$props.VerifiedAndReputablePolicyState
}
$meaning = switch ($state) {
  0 { 'OFF - Smart App Control is not enforcing' }
  1 { 'ON (enforce) - unsigned and low-reputation binaries are blocked' }
  2 { 'EVALUATION - deciding whether to turn on; blocks on reputation today' }
  default { 'not set / unreadable' }
}
Say INFO ('VerifiedAndReputablePolicyState = ' + $state + ' -> ' + $meaning)

$pol = 'C:\Windows\System32\CodeIntegrity\CiPolicies\Active'
$files = Get-ChildItem -Path $pol -ErrorAction SilentlyContinue
if ($files) { Say INFO ('active CI policies: ' + (($files | ForEach-Object { $_.Name + ' ' + $_.Length + 'b' }) -join '; ')) }
else { Say INFO 'no WDAC policy files in CiPolicies\Active (so this is Smart App Control, not an App Control for Business policy)' }

$events = Get-WinEvent -LogName 'Microsoft-Windows-CodeIntegrity/Operational' -MaxEvents 6 -ErrorAction SilentlyContinue
if ($events) {
  foreach ($e in $events) {
    $msg = [string]$e.Message
    $msg = ($msg -replace '\s+', ' ')
    if ($msg.Length -gt 160) { $msg = $msg.Substring(0, 160) }
    Say INFO ('event ' + $e.TimeCreated.ToString('HH:mm:ss') + ' id=' + $e.Id + ' ' + $msg)
  }
} else {
  Say INFO 'no CodeIntegrity/Operational events (the log may be off; the block message came from the loader)'
}

Say INFO ('miner present: ' + (Test-Path 'C:\AI\miners'))
$exe = Get-ChildItem 'C:\AI\miners' -Recurse -Filter 'SRBMiner-MULTI.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if ($exe) {
  Say INFO ('binary: ' + $exe.FullName + ' ' + [math]::Round($exe.Length / 1MB, 1) + ' MB')
  $sig = Get-AuthenticodeSignature -FilePath $exe.FullName
  Say INFO ('signature: ' + $sig.Status)
  try { $motw = (Get-Item -LiteralPath $exe.FullName -Stream Zone.Identifier -ErrorAction Stop).Stream; Say INFO 'mark-of-the-web: present' }
  catch { Say INFO 'mark-of-the-web: absent' }
}

if ($Fix) {
  if ($state -eq 0) { Say PASS 'Smart App Control is already off - nothing to change' }
  elseif ($state -eq $null) { Say WARN 'no VerifiedAndReputablePolicyState value to change' }
  else {
    try {
      Set-ItemProperty -Path $key -Name VerifiedAndReputablePolicyState -Value 0 -Type DWord -ErrorAction Stop
      $now = (Get-ItemProperty -Path $key).VerifiedAndReputablePolicyState
      Say PASS ('Smart App Control set to 0 (reads back ' + $now + ') - takes effect at the next restart')
      Say WARN 'this is one-way: Windows only turns Smart App Control back on with a clean install'
    } catch {
      Say FAIL ('could not change the value: ' + $_.Exception.Message + ' — the Settings toggle (Windows Security > App & browser control > Smart App Control > Off) does the same thing')
    }
  }
}

($out -join "`n")
