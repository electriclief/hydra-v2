$ErrorActionPreference = 'Continue'
$log = 'C:\AI\logs\miner-pearl.txt'
$lines = Get-Content $log
'total lines: {0}' -f $lines.Count

''
'== last "Starting" / device init block'
$idx = @()
for ($i = 0; $i -lt $lines.Count; $i++) {
  if ($lines[$i] -match 'SRBMiner-MULTI|Detected|Algorithms|Algorithm :') { $idx += $i }
}
if ($idx.Count) {
  $start = $idx[-1]
  "start index: $start"
  $lines[$start..([math]::Min($start + 60, $lines.Count - 1))]
} else {
  'no init markers found; showing first 40 lines'
  $lines[0..([math]::Min(39, $lines.Count - 1))]
}

''
'== any lines mentioning gpu1/gpu2 selection or disabled'
$lines | Where-Object { $_ -match 'gpu1|gpu2|GPU1|GPU2|disabled|not supported|unsupported|skip' } | Select-Object -First 20
