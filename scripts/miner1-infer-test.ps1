# Real inference smoke test: does the Vulkan build actually run a model on a card?
$ErrorActionPreference = 'Continue'
Push-Location 'C:\AI\llama'
$sw = [Diagnostics.Stopwatch]::StartNew()
$out = & '.\llama-cli.exe' -m 'C:\AI\models\qwen2.5-0.5b-q4km.gguf' -p 'Reply with exactly: vulkan ok' -n 8 -ngl 99 --no-warmup -no-cnv 2>&1 | Out-String
$sw.Stop()
Pop-Location
'elapsed_seconds : {0:N1}' -f $sw.Elapsed.TotalSeconds
'exit_code       : {0}' -f $LASTEXITCODE
'--- output tail'
($out -split "`n") | Select-Object -Last 30 | ForEach-Object { '  ' + $_ }
'--- vulkan device lines'
($out -split "`n") | Where-Object { $_ -match 'Vulkan|ggml_vulkan|offloaded|load_tensors' } | Select-Object -First 12 | ForEach-Object { '  ' + $_ }
