# Offload evidence + llama-server flag validation in one pass.
$ErrorActionPreference = 'Continue'
Push-Location 'C:\AI\llama'

'== inference run (logged)'
& '.\llama-cli.exe' -m 'C:\AI\models\qwen2.5-0.5b-q4km.gguf' -p hi -n 4 -ngl 99 --no-warmup *> 'C:\AI\logs\infer-test.log'
'exit code: {0}' -f $LASTEXITCODE

''
'== device / offload lines from the run'
Get-Content 'C:\AI\logs\infer-test.log' | Where-Object { $_ -match 'Vulkan|offload|load_tensors|device memory|assigned' } | Select-Object -First 12 | ForEach-Object { '  ' + $_.TrimEnd() }

''
'== llama-server flags our launcher relies on'
$h = & '.\llama-server.exe' --help 2>&1 | Out-String
foreach ($flag in @('--load-mode', '--host', '--port', '-ngl', '-c,')) {
  $hit = ($h -split "`n") | Where-Object { $_ -match [regex]::Escape($flag) } | Select-Object -First 1
  if ($hit) { '  {0,-12} OK    {1}' -f $flag, $hit.Trim() } else { '  {0,-12} MISSING' -f $flag }
}
Pop-Location
