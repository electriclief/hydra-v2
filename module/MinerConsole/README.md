# MinerConsole — run a miner directly, watch it in a browser, publish a tiny state

First working piece of the SERVICE node idea: the miner is started by a service (no GUI wrapper app), its console is
streamed to the browser, and a small state object is published every few seconds with one step of undo.

    http://127.0.0.1:8161/          the live console
    http://127.0.0.1:8161/state     the state card (current + previous)
    http://127.0.0.1:8161/api/state the state as json
    http://127.0.0.1:8161/log       server-sent events, one console line each
    http://127.0.0.1:8161/api/log?tail=300   the ring buffer as json
    http://127.0.0.1:8161/health    is the miner alive, does its api answer

## Why a pty

SRBMiner-MULTI writes through the Windows console, not stdout: with a pipe or a file redirect it produces **zero
bytes** (measured — a 20 s run to a file was 0 bytes at 20 s and 0 bytes at exit). node-pty gives it a real ConPTY,
and the console text then comes through cleanly. The service splits on `\r`/`\n` and strips ANSI before it hits the
ring buffer.

If the miner's api already answers on `apiPort`, the service **attaches** instead of spawning a second miner.

## Config (`config.json`)

    { "host", "port", "apiPort", "stateIntervalMs", "logRing",
      "miner": { "exe", "cwd", "args": [...] } }

Current args: pearl pool + wallet, `--disable-cpu`, `--algorithm-gpu pearl`, `--api-enable --api-port 60131`.

## The state object

One snapshot every `stateIntervalMs`, parsed from the miner's own `/summary` (not guessed from the log):

    algo · pool · wallet · shares_total (accepted) · shares_rejected · shares_per_min ·
    hashrate_hs · hashrate (formatted) · pool_latency_ms · pool_uptime_s · miner_uptime_s · at

`previous` is the snapshot before `current` — the one step of undo the service node is meant to keep.
`shares_per_min` is the accepted delta over a ~60 s window and is `null` until there is enough history.

## Run it

Must be launched as a visible service (ProcessWrapper), never as a loose background process:

    POST :8125/api/processes
    { "name": "miner-console-8161",
      "command": "C:/Users/User/AppData/Local/hermes/node/node.exe",
      "args": ["server.js"],
      "cwd": "C:/AI/hydra-local/module/MinerConsole",
      "tag": "service" }

Killing that row kills the service **and** the miner it owns (taskkill /T).

## Proven

- 2026-11-28: SRBMiner 3.8.0 under the pty, RX 6800 (`amd_radeon_rx_6800`, 60 CU) at 24.6 TH/s on `pearlhash`,
  connected to `pearlpow.unmineable.com:3333`, job at block height 149488, diff 2097152.
- `/api/state` showed the same numbers the miner's statistics block did, and `previous` held the snapshot before it.
- Console lines arrive line-by-line while the miner runs (job received, difficulty, statistics every 60 s).
