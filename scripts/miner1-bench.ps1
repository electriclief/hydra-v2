# Prove the Vulkan backend actually offloads: same model, CPU-only vs -ngl 99.
$ErrorActionPreference = 'Continue'
Push-Location 'C:\AI\llama'
$m = 'C:\AI\models\qwen2.5-0.5b-q4km.gguf'

'== llama-bench, GPU offload (-ngl 99)'
& '.\llama-bench.exe' -m $m -p 32 -n 16 -ngl 99 -r 1 2>&1 | Out-String | ForEach-Object { $_ }

''
'== llama-bench, CPU only (-ngl 0)'
& '.\llama-bench.exe' -m $m -p 32 -n 16 -ngl 0 -r 1 2>&1 | Out-String | ForEach-Object { $_ }
Pop-Location
