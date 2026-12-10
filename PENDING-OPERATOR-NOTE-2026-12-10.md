## NOTE ? — daily fleet sweep 2026-12-10

Run by a 123 cron session while Main was offline (09:00–09:20 EST). Numbering stays `?` for the same reason as
12-08/12-09: the canonical `OPERATOR-NOTES.md` lives on the dead `\\192.168.1.100\Receive` share. This is the
**18th** pending note (17 already sat in `C:\AI\hydra-local`).

**Headline: zero restarts, both LLM stacks healthy — but 123's Hydra shelf is dark again (8125/8127/8136/8137/8888
all 000, only 8142+8642 up) while the miner keeps hashing, so nothing is arbitrating the GPU. 123 has NOT rebooted
(boot 2026-12-07 01:51), so this is a window/doors failure between yesterday's sweep and now, not a cold boot.**

- FAIL (needs Main) — server door `http://192.168.1.100:8111/mcp` = **000** (expect 400); `.106` also **000**; both
  hosts lose 100% of ICMP (`ping -n 1 -w 900`). No `/api/clients`, no `/api/cmd`. **Only a Main session can restore
  the server.**
- UNKNOWN → substituted — client roster unreadable. Measured the /24 instead with
  `hydra-fleet-sweep/scripts/lan_sweep.py` (12 ports, 253 hosts): **7 answered** — `.112` (22 only),
  `.116` jims (22, 8127, 8160, 60201), `.119` DESKTOP-GS1R3PU (22, 8142), `.123` 123 (22, 8080, 8142, 60130),
  `.132` (22, 60160), `.142` DESKTOP-OIE507H (22, 8127, 8142), `.149` Gtx-1660 (22, 8080, 8142, 60231).
  Expected six clients (Main, 123, Robert, Gtx-1660, JimsLaptop, gtx-1050ti): Main absent at both addresses,
  123/jims/Gtx-1660 present, `gtx-1050ti` has no host of its own on the wire (jims carries the 1050).
- PASS — 123 `:8080` **200**, serves `Qwen3.8-9B-Q8_0.gguf` (`/v1/models`). The job's staged
  `Qwen3.6-35B-A3B-UD-IQ3_S (1).gguf` is still not on disk (same deviation as 11-05 → 12-09).
- PASS — 123 `:8081` **200**, `Qwen2.5-VL-7B-Instruct-Q5_K_S.gguf`, capabilities `completion,multimodal`.
- PASS — 123 `:8642` **200** `{"status":"ok","platform":"hermes-agent","version":"0.23.5"}`.
- PASS — `tasklist`: exactly two `llama-server.exe`, pids **1264** and **4480** (same pids as 12-09 — nothing moved).
- PASS — `cfgverify.ps1`: BYTES=**17817**, **NONASCII=0**; `fixcfg2.py` not needed.
- FAIL (needs a human at the desktop) — 123 shelf: `:8125` **000**, `:8127` **000**, `:8136` **000**, `:8137` **000**,
  `:8888` **000**; only `:8142` (echidna-access) and `:8642` answer. `tasklist` shows **no electron/node.exe** — the
  Hydra window is closed, so no ProcessWrapper, no Mirror and **no mining guard**. Recover with
  `C:\AI\hydra-local\relaunch-hydra.cmd` (or `open-hydra-window.cmd`); a cron session will not pop a GUI window on
  the operator's desktop, and hand-starting the doors would be the invisible-process violation.
- WATCH — SRBMiner-MULTI.exe (pid **19564**, API `:60130`) is running with that guard dead, and jims' Mirror reads
  `123 | gone` (no `:8127`). VRAM 9,254 MiB of 16,368 with both llama servers and the miner resident — the healthy
  picture, but nobody is holding the arbitration.
- PASS, no restart — 1660 through its own `:8142` EchidnaAccess door (`node scripts/access.mjs --node 192.168.1.149`):
  `RUNNING pid=24220 port=8080 healthy=True ctx=131072`, model `gemma-4-E4B-it-Q5_K_M.gguf`, no mmproj,
  DESKTOP-5NN77TL as SYSTEM, exit 0 · 1068 ms · 1210 ms round trip. Direct: `:8080/health` **200**, `:8642/health`
  **200** (`hermes-agent 0.20.0`), `:8142/health` **200**, `:8127` **000** (that box publishes no state — normal).
- UNKNOWN — worker completions `…\Hydra\data\worker-completions\`: share host absent (`.100` all ports 000, `//.100/Receive`
  not found; `.116`/`.142` do not export it; `.149` answers *Permission denied*). Zero files seen is blind, not empty.
  Main must count on return.
- BLOCKED — git: canonical repo lives on the dead share. Note + Progress line committed to the local clone
  `C:\AI\hydra-local` instead; merge into the canonical files when the share returns.

### Method note

`scripts/access.mjs` (tokens in `C:/AI/fleet/access.json`) remains the supported path to 1660 while Main's `:8111` is
dead; Step 3's `POST :8111/api/cmd` with `clientId hydra-d0df9ae6b859` is unrunnable. `scripts/lan_sweep.py` in the
`hydra-fleet-sweep` skill did the /24 in one pass and is what the roster substitute above is built on.

### Standing deviation

The job's restart command for 123 `:8080` names `Qwen3.6-35B-A3B-UD-IQ3_S (1).gguf`, which has never existed on this
box. The live model is `Qwen3.8-9B-Q8_0.gguf` on CPU (`-ngl 0`). The instruction should be updated to the real file.

Progress line: `- [DONE] daily fleet sweep 2026-12-10: zero restarts — 123 8080/8081/8642 all 200 (pids 4480/1264, 9B-Q8 + Qwen2.5-VL), exactly two llama-server, cfgverify NONASCII=0, VRAM 9,254 MiB with SRBMiner pid 19564 resident; 1660 gemma 8080 200 (pid 24220, ctx 131072) + gateway 8642 200 via its own :8142 door; 123 shelf DARK (8125/8127/8136/8137/8888 all 000, no electron process, boot unchanged at 12-07 01:51) so the miner runs unguarded — NEEDS-HUMAN at the desktop; server :8111 dead at .100/.106 so clients/completions/repo-share are UNKNOWN and the note+line went to the local clone only.`
