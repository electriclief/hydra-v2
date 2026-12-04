# hydra-node-start.ps1 — bring ONE node's doors up, in the house order, with nothing invisible.
#
# The bootstrap has to break the circle once: ProcessWrapper cannot launch itself. So this script starts the
# ProcessWrapper door, then raises the shelf AS A ROW through it — every other door on the node is then a row in the
# Process tab, visible and killable, exactly as the house rule requires.
#
#   powershell -ExecutionPolicy Bypass -File hydra-node-start.ps1 [-Root C:\AI\hydra-local]
#
param([string]$Root = "C:\AI\hydra-local")

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Error "node.exe not found on this box"; exit 1 }

function Port-Up([int]$port) {
  $c = New-Object Net.Sockets.TcpClient
  try { $null = $c.BeginConnect('127.0.0.1', $port, $null, $null); Start-Sleep -Milliseconds 300; return $c.Connected }
  catch { return $false } finally { $c.Close() }
}

$pwDir = Join-Path $Root 'module\ProcessWrapper'
if (Port-Up 8125) {
  Write-Host "ProcessWrapper already answers on 8125"
} else {
  Write-Host "starting ProcessWrapper (the one bootstrap that cannot be a row)"
  Start-Process -FilePath $node -ArgumentList @((Join-Path $pwDir 'public\js\main.js'), '--port', '8125', '--host', '0.0.0.0') `
    -WorkingDirectory $pwDir -WindowStyle Hidden
  for ($i = 0; $i -lt 20 -and -not (Port-Up 8125); $i++) { Start-Sleep -Milliseconds 400 }
  if (-not (Port-Up 8125)) { Write-Error "ProcessWrapper did not answer on 8125"; exit 1 }
}

$body = @{ name = 'shelf'; command = $node; args = @('shelf-headless.mjs'); cwd = $Root; tag = 'shelf' } | ConvertTo-Json -Compress
try {
  $rec = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8125/api/processes' -ContentType 'application/json' -Body $body
  Write-Host ("shelf row: {0} ({1})" -f $rec.process.id, $rec.process.life)
} catch {
  Write-Error "could not raise the shelf as a row: $_"
  exit 1
}

Write-Host "watch it in the Process tab; the shelf launches the rest of the doors through the same table"
