@echo off
REM RICHARD miner -> Hydra State, as a visible process (one window, own X button).
REM Registers node.richard.miner in State :8127 and serves the same numbers on :8143.
cd /d "%~dp0.."
"%LOCALAPPDATA%\hermes\node\node.exe" "C:\AI\hydra-local\scripts\richard-miner-state.mjs"
echo.
echo richard-miner-state exited with %ERRORLEVEL%
pause
