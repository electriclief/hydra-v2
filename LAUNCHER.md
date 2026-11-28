# Hydra V2 launcher (this node: 192.168.1.123)

Desktop shortcut **Hydra V2** → `C:\AI\hydra-local\relaunch-hydra.cmd`
Icon: `C:\AI\hydra-local\hydra.ico` (H monogram on charcoal, three shelf rules)

## What a click does

1. logs the click to `logs\relaunch.log`
2. checks `:8130` (the app's own door)
   - answering → the window adopts the live doors (nothing restarts)
   - down → the window raises all of them
3. launches `electron/main.cjs` and waits up to 120 s for `:8130`
4. logs what actually happened, not what was hoped for

A second click is harmless: `main.cjs` holds a single-instance lock, so it focuses the open window
instead of starting a rival stack.

## Expected state after a cold click

    :8125 ProcessWrapper   :8127 State     :8128 Services   :8129 ResourceManager
    :8130 Basic (in app)   :8131 Join      :8132 Scheduler  :8133 Menu

…plus the shelf doors this build raises (Thoughts :8135, Resolver :8136, Mirror :8137, Echidna
:8138, TellMom :8139, Phoenix :8146, LiteGraph :8150, and the rest). The authoritative list is the
Process tab in the window, or `logs\electron.log`. :8126 is NOT a listener on this node — the
Event_Handler runs in-process inside the shell.

Measured here: cold (nothing running) → twenty-one doors and app ready in 22–26 s; warm (window open) →
instant. The 120 s budget is for a slow disk or an antivirus scan, not for the normal case.

## Ground rules learned on this box

- **Runtime is borrowed from Hermes**: `%LOCALAPPDATA%\hermes\node\node_modules\electron\dist\electron.exe`.
  Reinstalling Hermes can move it — the launcher checks and refuses loudly rather than failing silently.
- **Never call `timeout` for the wait loop.** With no console input handle it exits instantly, which turns
  a 120-second wait into 120 instant tries and a false "FAILED" in the log. `ping -n 2 127.0.0.1` always waits.
- **Doors bind `0.0.0.0`, the window's own door does not.** The shell serves :8130 on loopback; every
  module door is raised with `--host 0.0.0.0` because the LAN is the point. A published stream URL must
  therefore be normalised (0.0.0.0 → 127.0.0.1 locally, the LAN address for a peer) — PM does this in
  `statePublisher.ts`.
- **Stopping is not the same as closing.** `POST /api/stop` pops every door, but the Electron window can
  stay alive and keep answering :8130 with a 404 (seen 2026-11-28); closing the window with X did not end
  the process either. If a relaunch seems to focus a dead window, end `electron.exe` and click again.
