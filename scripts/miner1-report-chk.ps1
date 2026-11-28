$ErrorActionPreference = 'SilentlyContinue'
$r = 'C:\AI\report-miner1.md'
if (Test-Path $r) {
  $i = Get-Item $r
  Write-Output ("report exists size_kb={0} mtime={1}" -f [math]::Round($i.Length/1KB,1), $i.LastWriteTime)
  Write-Output "== HEAD 40"
  Get-Content $r -TotalCount 40
  Write-Output "== TAIL 25"
  Get-Content $r -Tail 25
} else { Write-Output "report-miner1.md MISSING" }

Write-Output ""
Write-Output "== task scheduler: anything miner/llama"
Get-ScheduledTask | Where-Object { $_.TaskName -match 'mine|llama|hydra|srb' } | Select-Object TaskName, State | Format-Table -AutoSize | Out-String -Width 100

Write-Output "== startup folders"
(Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup").Name
(Get-ChildItem "C:\ProgramData\Microsoft\Windows\Start Menu\Programs\Startup").Name

Write-Output ""
Write-Output "== supervisor script"
Get-ChildItem 'C:\AI' -Filter '*supervis*' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 5 FullName, LastWriteTime | Format-Table -AutoSize | Out-String -Width 140

Write-Output ""
Write-Output "== last 20 supervisor lines with wall clock now"
Write-Output ("now={0}" -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'))
Get-Content 'C:\AI\logs\visible-supervisor.txt' -Tail 20
