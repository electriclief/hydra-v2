# Does llama-server accept the flags our launcher passes? (--load-mode / -c / --host)
$ErrorActionPreference = 'Continue'
Push-Location 'C:\AI\llama'

'== does --load-mode exist?'
$h = & '.\llama-server.exe' --help 2>&1 | Out-String
if ($h -match 'load-mode') { '  FOUND: ' + (($h -split "`n") | Where-Object { $_ -match 'load-mode' } | Select-Object -First 2) } else { '  NOT FOUND in --help' }

''
'== does -c / --host exist?'
foreach ($flag in @('--host', '-c,', '--port', '-ngl')) {
  $hit = ($h -split "`n") | Where-Object { $_ -match [regex]::Escape($flag) } | Select-Object -First 1
  '  {0,-8} {1}' -f $flag, $(if ($hit) { 'ok' } else { 'MISSING' })
}

''
'== device offload evidence from the last inference run'
$log = 'C:\AI\logs\infer-test.log'
if (Test-Path $log) {
  ($null = $null)
  Get-Content $log | Where-Object { $_ -match 'Vulkan|vulkan|offload|device|n_gpu_layers' } | Select-Object -First 12 | ForEach-Object { '  ' + $_.TrimEnd() }
} else { '  no log yet' }
Pop-Location
