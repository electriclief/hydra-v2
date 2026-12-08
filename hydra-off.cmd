@echo off
setlocal
REM ==================================================================
REM  HYDRA V2 (this node: 192.168.1.123) - off.
REM
REM  Two things, in this order:
REM    1. disarm the watchdog, so it does not raise the shelf again
REM    2. stop the shelf supervisor, which takes its children with it
REM       (measured: PW and every door go down with the supervisor)
REM
REM  After this the box is quiet and stays quiet - including across a
REM  reboot - until the Hydra icon is clicked.
REM ==================================================================
set "ROOT=C:\AI\hydra-local"
set "NODE=C:\Users\User\AppData\Local\hermes\node\node.exe"
set "ARM=%USERPROFILE%\AppData\Local\hermes\skills\devops\hydra-always-on\scripts\hydra-up.mjs"

echo [%DATE% %TIME%] hydra-off requested>>"%ROOT%\logs\relaunch.log"

if exist "%ARM%" (
  "%NODE%" "%ARM%" --disarm
) else (
  echo   watchdog script missing - nothing to disarm
)

powershell.exe -NoProfile -Command "$p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -like '*shelf-headless*' }; if (-not $p) { Write-Host '  no shelf supervisor running' } else { foreach ($x in $p) { Write-Host ('  stopping supervisor pid ' + $x.ProcessId); Stop-Process -Id $x.ProcessId -Force } }"

echo [%DATE% %TIME%] hydra-off done>>"%ROOT%\logs\relaunch.log"
echo   Hydra is down and the watchdog is off. Click the Hydra icon to bring it back.
