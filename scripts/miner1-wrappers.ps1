# The three helper wrappers behind the desktop "devices" launchers.
$ErrorActionPreference = 'Continue'
foreach ($f in @('llama-server.cmd', 'srbminer-console.cmd', 'lolminer-console.cmd', 'mine-pearl-visible.ps1')) {
  $p = Join-Path 'C:\AI\tools' $f
  '--- {0}' -f $f
  if (Test-Path $p) {
    if ($f -like '*.ps1') { (Get-Content $p -TotalCount 12) | ForEach-Object { '    ' + $_ } }
    else { Get-Content $p | ForEach-Object { '    ' + $_ } }
  } else { '    MISSING' }
  ''
}
