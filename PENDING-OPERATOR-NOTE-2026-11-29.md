# PENDING MERGE — daily fleet sweep 2026-11-29 (from node 123)

Node 123's own network is healthy: 192.168.1.1 gateway answers ping 1 ms, ARP resolves 20+ LAN hosts,
and 123 reached 1660 (.149) over SSH and HTTP. What failed is Main: `192.168.1.100` has **no ARP entry**
and `GET :8111/mcp` returns `000` (connection refused / no route), so the Hydra door, `/api/clients`,
the worker-completions UNC share `\\192.168.1.100\Receive\...` and the repo on that share are all
unreachable. (`.106`, the Wi-Fi address, pings but answers nothing on 8111 — it has no Hydra server.)
This note was written into 123's own clone; it is not yet numbered because OPERATOR-NOTES.md lives only
on the dead share.

## NOTE ? — daily fleet sweep 2026-11-29

- SERVER :8111 (192.168.1.100) — **FAIL / NEEDS-HUMAN**: HTTP `000`, no ARP entry, host not on the wire.
  Restarting it needs the scheduled task `hydra-server-visible` on Main, i.e. a Main session.
- CLIENTS /api/clients — **UNKNOWN**: server down, list unreadable (expected six: Main, 123, Robert,
  Gtx-1660, JimsLaptop, gtx-1050ti).
- 123 :8080 (Qwen3.8-9B-Q8_0, ctx 32768) — **PASS after restart**. Was down; see restart notes below.
- 123 :8081 (Qwen2.5-VL-7B-Instruct-Q5_K_S + mmproj, ctx 8192) — **PASS after restart**. Was down.
- 123 :8642 hermes gateway — **PASS** (200, already up; not restarted).
- llama-server processes on 123 — **PASS**: exactly 2 (pid 7580 :8080, pid 6872 :8081).
- cfgverify.ps1 — **PASS**: `BYTES=17502 NONASCII=0` (no fixcfg2 run needed).
- 1660 :8080 (gemma-4-E4B-it-Q5_K_M, ctx 16384) — **PASS after restart**. Was down.
- 1660 :8642 gateway — **PASS after restart**. Was down; started after the LLM.
- 1660 door (:8111) — **not used**: SSH to `user@192.168.1.149` answers from 123
  (`DESKTOP-5NN77TL`), contrary to the job's "SSH is unreachable" note, so the checks and restarts ran
  directly over ssh.
- worker-completions — **UNKNOWN**: share unreachable. Node-local `C:\Users\User\fleet\completions`
  holds 0 `*.json` newer than 2026-11-28 (its newest file is 2026-08-20), which is the local queue,
  not the share.

### Restarts and their cause (worth folding into llmctl knowledge)

1. `llmctl -action start` with the job's default `-ctx 262144` **kills the server during load** on the
   RX 6800 — the err log stops right after the tensor warnings with no error line and no event-log
   entry. 32768 loads and serves. The named model `Qwen3.6-35B-A3B-UD-IQ3_S (1).gguf` is **no longer on
   disk** (`C:\Users\User\Desktop\llms` → `F:\03-MODELS\llm`); the biggest files there are
   Qwen3.8-27B-UD-IQ2_S and Qwen3.8-9B-Q8_0, so 8080 was brought up on Qwen3.8-9B-Q8_0.
2. A single `llmctl start` can leave **two** llama-servers for one port (the `schtasks /it` console
   plus the direct `Start-Process` fallback). Two of those plus the VL model exhausted 16 GB VRAM and
   every server died. The fix that held: kill all `llama-server.exe`, launch **one** process per port
   with `--load-mode mmap` and poll /health — 8080 (9B Q8, ctx 32768) then 8081 (VL Q5, ctx 8192).
   Both have now been healthy and untouched for the length of this sweep.
3. `llmctl -action start` on 123 hung the calling shell for >300 s (the task console inheriting the
   caller's stdout) while the server behind it did come up — background it and poll /health, as the
   skill already says.

Progress.md line (verbatim, for Main to append):

- [DONE] daily fleet sweep 2026-11-29: 123 8080/8081/8642 and 1660 8080/8642 all PASS after 4 restarts (ctx 262144 OOM was the cause on 123); server :8111 at 192.168.1.100 is DOWN (host absent, no ARP) so clients, completions and this note's numbering are UNKNOWN — needs a Main session.
