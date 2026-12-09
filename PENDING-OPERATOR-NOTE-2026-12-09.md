## NOTE ? — daily fleet sweep 2026-12-09

Run by a 123 cron session while Main was offline (09:00–09:14 EST). Numbering stays `?` for the same reason as
12-08: the canonical `OPERATOR-NOTES.md` lives on the dead `\\192.168.1.100\Receive` share. This is the **17th**
pending note (16 already sat in `C:\AI\hydra-local`).

**Headline: nothing needed restarting. 123's whole local stack is up, 1660 is up end-to-end on gemma, and the only
failure in the sweep is the Hydra server itself — `.100`/`.106` have no listener on 8111, 8127, 8136, 8137, 8080,
8642 or even 445.**

- FAIL (needs Main) — server door `http://192.168.1.100:8111/mcp` = **000** (expect 400). Also 000 on `.106`
  (where the roster says Main now lives). `Test-NetConnection`: every port tested on `.100` is False, including 445.
  Ping to both is intermittent (1 of 2 packets) — the hosts answer ARP/ICMP at times but expose nothing. No
  `/api/clients`, no `/api/cmd`. **Only a Main session can restore the server.**
- UNKNOWN → substituted — client roster unreadable. From 123's own Mirror `127.0.0.1:8137/api/lan.json` at
  2026-12-09T14:08Z: **nodes 7, alive 2, services 24, ready 24, declared 17, absent 9, unmanaged 6**; `123`
  publishes 11 services, `jims` 13; `1660`, `gvtx980`, `robert`, `xpsw`, `ReX` publish 0. Roster `notHere`:
  beast, XPS, main, andrewjames, deadalus, X120e, miner1, miner2, Richard.
- PASS — 123 `:8080` **200**, serves `Qwen3.8-9B-Q8_0.gguf`. The job's staged
  `Qwen3.6-35B-A3B-UD-IQ3_S (1).gguf` is still not on disk (same deviation as 11-05 → 12-08).
- PASS — 123 `:8081` **200**, `Qwen2.5-VL-7B-Instruct-Q5_K_S.gguf` (+ mmproj present on disk).
- PASS — 123 `:8642` **200** `{"status":"ok","platform":"hermes-agent"}`.
- PASS — `tasklist`: exactly two `llama-server.exe`, pids **4480** and **1264**; they own 8080 and 8081.
- PASS — `cfgverify.ps1`: BYTES=**17817**, **NONASCII=0**; `fixcfg2.py` not needed.
- PASS — 123 shelf: `:8127/api/state` 200, `:8136/health` 200, `:8137/health` 200, `/api/lan.json` 200, `:8888` 200.
- PASS, no restart — 1660 through its own `:8142` EchidnaAccess door (`node scripts/access.mjs --node 192.168.1.149`):
  `RUNNING pid=24220 port=8080 healthy=True ctx=131072`, model `gemma-4-E4B-it-Q5_K_M.gguf`, no mmproj,
  DESKTOP-5NN77TL as SYSTEM, exit 0 in 1005 ms. Cross-checked direct: `:8080/health` **200**, `/v1/models` = gemma;
  `:8642/health` **200** `hermes-agent 0.20.0`; `:8142/health` **200**.
- UNKNOWN — worker completions `…\Hydra\data\worker-completions\`: the share host is absent (`:445` closed,
  `ls //192.168.1.100/Receive` empty). Zero files seen is blind, not empty. Main must count on return.
- BLOCKED — git: repo lives on the dead share. Note + Progress line committed to the local clone
  `C:\AI\hydra-local` instead; merge into the canonical files when the share returns.

### Method note

The 12-08 finding holds: `scripts/access.mjs` (tokens in `C:/AI/fleet/access.json`) is the supported path to 1660
while Main's `:8111` is dead, and it worked again today with no prompt for anything. The task's Step 3
(`POST :8111/api/cmd` with `clientId hydra-d0df9ae6b859`) is unrunnable while that server is down — substitute this.

### Standing deviation

The job's restart command for 123 `:8080` names `Qwen3.6-35B-A3B-UD-IQ3_S (1).gguf`, which has never existed on
this box. The live model is `Qwen3.8-9B-Q8_0.gguf` on CPU. The instruction should be updated to the real file.

Progress line: `- [DONE] daily fleet sweep 2026-12-09: zero restarts needed — 123 8080/8081/8642 all 200 (pids 4480/1264, 9B-Q8 + Qwen2.5-VL), exactly two llama-server, cfgverify NONASCII=0, shelf 8127/8136/8137/8888 all 200; 1660 gemma 8080 200 (pid 24220, ctx 131072) + gateway 8642 200 verified through its own :8142 door; Hydra server :8111 dead at both .100 and .106 (all ports incl. 445 closed) so clients/completions/repo-share are UNKNOWN and the note+line went to the local clone only.`
