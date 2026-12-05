## NOTE ? — daily fleet sweep 2026-12-05

Run by a 123 cron session while Main was offline (09:00 EST). Numbering stays `?`: `OPERATOR-NOTES.md`
lives on the dead `\\192.168.1.100\Receive` share, so this note and the twelve pending notes ahead of it are
filed here in the local clone (`C:\AI\hydra-local`) instead.

**Headline: 123 rebooted at 2026-12-04 23:39 and NOTHING on it came back.** Only two things are listening:
the echidna-access agent (`:8142`, autostart, uptime from boot) and the hermes gateway (`:8642`). No Hydra
shelf: `:8125` (ProcessWrapper), `:8127` (State), `:8136` (Core), `:8137` (Mirror) all return 000, so this
node's `/api/lan.json`, its door table and the mining guard are all absent. Fleet numbers below were read off
jims' Mirror (`.116:8137`) instead.

- FAIL (needs Main) — server door `http://192.168.1.100:8111/mcp` returned 000, not 400. Host `.100` is
  absent; `.106` pings in 2 ms but answers 000 on `:8111` too. So no `/api/clients`, no `/api/cmd`, no
  `\\192.168.1.100\Receive`. Only a Main session can restore it.
- UNKNOWN — client roster (Main, 123, Robert, Gtx-1660, JimsLaptop, gtx-1050ti): unreachable with the server.
  Mirror `.116:8137/api/lan.json`: 9 nodes declared, 5 alive — jims, Richard, ReX, miner1, and 123 (alive only
  on its miner API `:60130`, since its State door is dark). robert `gone`; gvtx980 `gone` (parked); xpsw
  `stalled`; 1660 `gone` (no state door — direct probes below).
- FAIL — 123 `:8080` (Qwen4-35B-A3B, set up 2026-12-04 22:51) 000. **Not restarted, on purpose — see below.**
- PASS — 123 `:8081` (Qwen2.5-VL) 000 → **restarted and now 200**, pid 1520, `-c 8192`, mmproj BF16.
- PASS — 123 `:8642` gateway 200 `{"status":"ok","platform":"hermes-agent","version":"0.23.5"}` (no restart;
  it is serving without a brain on 8080).
- FAIL — `tasklist | findstr llama-server`: zero lines at sweep start (was two on 2026-12-03). Now one (1520).
- PASS — `cfgverify.ps1`: BYTES=16931 NONASCII=0; no `fixcfg2.py` needed.
- FAIL (needs hands on 1660) — `192.168.1.149:8080` 000, `192.168.1.149:8642` 000. The box is UP: its
  echidna agent door `:8142` answers, host DESKTOP-5NN77TL, running since 2026-12-05 07:59 (1.1 h). Its LLM
  stack is simply not started, and `:8125` is closed, so there is no door to start it with. Not restarted.
- UNKNOWN — worker completions: `\\192.168.1.100\Receive` unreachable, no `worker-completions` directory in
  the local clone, and no other host offers the share. Zero files seen is "blind", not "none".

### Restarts and the one thing deliberately left down

- `:8081` started through `llmctl.ps1` and one mistake was made and corrected inside this sweep: the first
  start took llmctl's default `-c 262144`, which put **15,735 MiB** on the RX 6800 (ceiling 15,900) while
  SRBMiner held 1.3 GB. Stopped it, restarted at `-ctx 8192`: now **8,328 MiB** total, miner back at its
  baseline 1,338 MiB. The 256K context is the failure the fleet-sweep skill already warns about.
- `:8080` **was not started and this is a decision, not an oversight.** The launcher set up last night
  (`E:\llms\start-qwen4-8080.cmd` → `qwen4-safe-serve.py`) serves Qwen4-35B-A3B `UD-IQ2_XS`, whose two shards
  on disk are **12.95 GB + 11.52 GB = 24.5 GB**, against 16,368 MiB of VRAM. `-ngl 999` cannot fit that; the
  wrapper's own preflight aborts above 15,900 MiB, and the attempt would push VRAM to the ceiling with the
  miner still resident — the documented "device lost" case. Fix belongs to the operator: a smaller quant,
  a partial offload (`-ngl` ≈ 28), or a different box. Nothing was stopped to make room.
- Nothing was restarted on 1660 (no door). No mining process was touched.

Miner: SRBMiner-MULTI pid 11048, pearl,`--disable-cpu`, 1 gpu worker, started ~06:28 today, unaffected.
Fleet cycle: 123's own shelf is dark, so no cycle ran on this node; Mirror `.116` last read 5/9 alive.

Progress line: `- [DONE] daily fleet sweep 2026-12-05: 123 rebooted 2026-12-04 23:39 and its whole Hydra shelf stayed down (8125/8127/8136/8137 dark, only 8142+8642 up) — 8081 VL restarted at ctx 8192 (200, 8.3 GB VRAM, miner intact), 8080 NOT restarted because the new Qwen4-35B model is 24.5 GB on a 16 GB card, 1660 8080/8642 down with no door to start them; server :8111 at .100 still DOWN so clients/completions are UNKNOWN.`
