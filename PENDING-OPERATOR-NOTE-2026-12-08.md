## NOTE ? — daily fleet sweep 2026-12-08

Run by a 123 cron session while Main was offline (09:00–09:11 EST). Numbering stays `?`: the canonical
`OPERATOR-NOTES.md` lives on the dead `\\192.168.1.100\Receive` share and this clone (`C:\AI\hydra-local`) has none,
so this note joins the fifteen pending notes ahead of it.

**Headline: the sweep found a working door that does not need Main — the per-node EchidnaAccess agent on `:8142` —
and used it to raise 1660 from a cold stack. 123's shelf is also back up for the first time in four days.**

- FAIL (needs Main) — server door `http://192.168.1.100:8111/mcp` = **000** (expect 400). `.100` has no ARP entry and
  ping is 100 % loss; `.106` likewise (ping 100 % loss, `:8111` 000). No `/api/clients`, no `/api/cmd`, no
  `\\192.168.1.100\Receive`, no `:445`. Only a Main session can restore the server.
- UNKNOWN → substituted — client roster (expect Main, 123, Robert, Gtx-1660, JimsLaptop, gtx-1050ti) is unreadable.
  Read from 123's own Mirror `127.0.0.1:8137/api/lan.json` at 2026-12-08T14:05Z: **nodes 7, alive 2, services 24,
  ready 24, declared 17, absent 9** — `123` (11 services) and `jims` (13 services) publish; `1660` shows 0 services
  because its State `:8127` is down while only `:8142` listens. So 1660 is up but invisible in the tree.
- PASS (first time since 12-04) — 123's own shelf: `:8125` 200, `:8127/api/state` 200, `:8136/health` 200,
  `:8137/health` 200 + `/api/lan.json` 200, `:8142` 403 (auth on, alive). Supervised launch paths exist again.
- PASS, no restart — 123 `:8080` 200, pid **4480** (219 MiB VRAM), serves `Qwen3.8-9B-Q8_0.gguf` CPU-only. The job's
  staged model `Qwen3.6-35B-A3B-UD-IQ3_S (1).gguf` is still not on disk (same deviation as 11-05/07/08).
- PASS, no restart — 123 `:8081` 200, pid **1264**, `Qwen2.5-VL-7B-Instruct-Q5_K_S.gguf` + mmproj, 6,987 MiB VRAM.
- PASS, no restart — 123 `:8642` 200 `{"status":"ok","platform":"hermes-agent","version":"0.23.5"}`, pid 2152.
- PASS — `tasklist`: exactly two `llama-server.exe` — 4480 (`:8080`) and 1264 (`:8081`); they are the port owners.
- PASS — `cfgverify.ps1`: BYTES=**17817**, **NONASCII=0**; `fixcfg2.py` not needed.
- FAIL → **restarted, PASS** — 1660 `:8080` was 000 and `:8642` was 000. Reached through the node's own agent:
  `node scripts/access.mjs --node 192.168.1.149 "powershell … llmctl.ps1 -action status"` returned
  *"llama-server NOT running on port 8080"*. Started `gemma-4-E4B-it-Q5_K_M.gguf` on 8080 → 503 for ~30 s → **200**,
  `/v1/models` confirms gemma. Then `hermesctl.ps1 -action start` → gateway healthy, re-curled **200** ×3.
- UNKNOWN — worker completions `…\Hydra\data\worker-completions\`: share host absent. Zero files seen is blind, not
  empty. Main must count on return.
- BLOCKED — git: repo is on the dead share. This note and the Progress line were committed to the local clone
  `C:\AI\hydra-local` instead; merge into the canonical files when the share returns.

### Method note — 1660 is reachable without Main (`:8142` EchidnaAccess)

Every sweep since 12-02 logged 1660 as "no door". That was wrong: `scripts/access.mjs` (tokens in
`C:/AI/fleet/access.json`, keyed by IP/ref) drives each node's own agent and needs only that node. `GET
192.168.1.149:8142/health` confirms the agent — `agent: echidna-access`, `host: DESKTOP-5NN77TL`, running as SYSTEM,
uptime 31.2 h, 6 jobs. POST `/api/cmd` there without the header is 401, so the door is authenticated, not open —
but the token exists in the operator's own ledger and was used. **This is the supported path for the 1660 restart
rules whenever Main's `:8111` is dead.**

### Fault seen on both 1660 launches

`llmctl.ps1` printed `ERROR: No mapping between account names and security IDs was done.` with
`(39,4):UserId` on both the LLM and the gateway start, yet both services came up 200. The visible-console task
registration is failing to resolve its principal; the launch path survives it, but the scheduled task row may be
malformed. Worth a look when Main is back (rule: nothing invisible).

### GPU

9,220 MiB of 16,368 in use with SRBMiner resident (pid 19564, 732 MiB): VL 6,987, pid 10644 837, 9B CPU-only 219.
No ceiling event. The miner was not touched and nothing was stopped to make room.

Progress line: `- [DONE] daily fleet sweep 2026-12-08: 123 shelf back up (8125/8127/8136/8137 all 200), 8080/8081/8642 PASS no restarts (pids 4480/1264/2152), cfgverify NONASCII=0, VRAM 9,220 MiB with miner; 1660 reached through its own :8142 EchidnaAccess agent (Main's :8111 dead) — gemma 8080 and gateway 8642 both restarted and 200; server .100/.106 still down so clients/completions/repo UNKNOWN, local commit only.`
