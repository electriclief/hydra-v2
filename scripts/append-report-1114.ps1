$ErrorActionPreference = 'Stop'
$src = 'C:\Users\User\report-append-1114-0400.md'
$dst = 'C:\AI\report-miner1.md'
$t = [System.IO.File]::ReadAllText($src)
$enc = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::AppendAllText($dst, "`r`n" + $t + "`r`n", $enc)
'appended {0:N0} chars from {1}' -f $t.Length, $src
'report is now {0:N0} bytes, {1:N0} lines' -f (Get-Item $dst).Length, (Get-Content $dst).Count
'--- last 6 lines ---'
Get-Content $dst -Tail 6
