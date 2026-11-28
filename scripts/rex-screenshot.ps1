$ErrorActionPreference = 'Continue'
$shot = 'C:\Windows\Temp\capture.ps1'

# The screenshot has to come from session 1. Anything this ssh session starts lives in session 0, which has no desktop,
# so a capture there is a black rectangle. A task with an Interactive principal runs in the logged-on user's session.
$capture = @'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
$bmp.Save('C:\Windows\Temp\rex-screen.png', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
'captured ' + $b.Width + 'x' + $b.Height
'@
[System.IO.File]::WriteAllText($shot, $capture, (New-Object System.Text.UTF8Encoding($false)))

Remove-Item 'C:\Windows\Temp\rex-screen.png' -Force -ErrorAction SilentlyContinue
$act = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ' + $shot)
$prn = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\User" -LogonType Interactive -RunLevel Limited
$set = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::FromSeconds(90)) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries
Register-ScheduledTask -TaskName 'rexshot' -Action $act -Principal $prn -Settings $set -Force | Out-Null
Start-ScheduledTask -TaskName 'rexshot'

for ($i = 0; $i -lt 20; $i++) {
  Start-Sleep -Milliseconds 700
  if (Test-Path 'C:\Windows\Temp\rex-screen.png') { break }
}
$f = Get-Item 'C:\Windows\Temp\rex-screen.png' -ErrorAction SilentlyContinue
if ($f) { 'shot: ' + $f.FullName + ' ' + [math]::Round($f.Length / 1KB, 1) + ' KB' } else { 'no image - the interactive task did not run' }
(Get-ScheduledTaskInfo -TaskName 'rexshot' | Select-Object LastTaskResult | ForEach-Object { 'task result ' + $_.LastTaskResult })
Unregister-ScheduledTask -TaskName 'rexshot' -Confirm:$false -ErrorAction SilentlyContinue
