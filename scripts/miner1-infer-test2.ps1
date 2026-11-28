# Inference smoke test v2 - current llama.cpp dropped -no-cnv; drive it with a piped prompt instead.
$ErrorActionPreference = 'Continue'
Push-Location 'C:\AI\llama'
$sw = [Diagnostics.Stopwatch]::StartNew()
$out = '' | & '.\llama-cli.exe' -m 'C:\AI\models\qwen2.5-0.5b-q4km.gguf' -p 'Reply with exactly: vulkan ok' -n 8 -ngl 99 --no-warmup 2>&1 | Out-String
$sw.Stop()
$code = $LASTEXITCODE
Pop-Location
'elapsed_seconds : {0:N1}' -f $sw.Elapsed.TotalSeconds
'exit_code       : {0}' -f $code
'--- vulkan / device lines'
($out -split "`n") | Where-Object { $_ -match 'Vulkan|ggml_vulkan|offloaded|load_tensors|assigned to device|using device' } | Select-Object -First 15 | ForEach-Object { '  ' + $_.TrimEnd() }
'--- last 20 lines'
($out -split "`n") | Where-Object { $_.Trim() } | Select-Object -Last 20 | ForEach-Object { '  ' + $_.TrimEnd() }
