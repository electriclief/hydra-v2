# PENDING MERGE — daily fleet sweep 2026-11-30 (from node 123)

Same blocker as 2026-11-29: `192.168.1.100` has no ARP entry and answers nothing on 8111/8127/8136/8137/445,
so the central server, `/api/clients`, the `Receive` UNC share and the repo copy on it are unreachable.
`.106` (the rebuilt Main, Wi-Fi) pings in 1 ms but runs no Hydra doors — the roster already marks it
`managed:false / unmanaged`. Nothing on `.115` or `.109` serves a `Receive` share either. This note is
therefore written into 123's own clone and stays **unnumbered** until `OPERATOR-NOTES.md` is reachable.

Fleet state was taken from this node's own Mirror instead of the dead server: `GET 127.0.0.1:8137/api/lan.json`
→ 9 nodes declared, **5 alive** (123, 1660, gvtx980, jims, robert), `xpsw` **gone** (`.107`, 150 misses),
`main` unmanaged, and beast / XPS / andrewjames / deadalus / X120e / miner2 not on the LAN.

## NOTE ? — daily fleet sweep 2026-11-30

- SERVER :8111 (192.168.1.100) — **FAIL / NEEDS-HUMAN**: `000`, destination host unreachable, no ARP entry.
  Restart needs the `hydra-server-visible` task on Main, i.e. a Main session. Unchanged for a third day.
- CLIENTS `/api/clients` — **UNKNOWN**: server gone. Mirror substitute: 5 of 9 alive (names above).
- 123 :8080 (Qwen3.8-9B-Q8_0, ctx 32768, `-ngl 0`) — **PASS after restart**. Was down on arrival.
- 123 :8081 (Qwen2.5-VL-7B-Instruct-Q5_K_S + mmproj, ctx 8192, `-ngl 0`) — **PASS after restart**. Was down
  on arrival; 80 s to load, then `/health` 200.
- 123 :8642 hermes gateway — **PASS** (200, already up, not touched).
- llama-server processes on 123 — **PASS**: exactly 2 (pid 16572 :8080, pid 7196 :8081).
- cfgverify.ps1 — **PASS**: `BYTES=17502 NONASCII=0` (no fixcfg2 run needed).
- 1660 :8080 (gemma-4-E4B-it-Q5_K_M) — **PASS**, 200; model name confirmed via `/v1/models`.
- 1660 :8642 gateway — **PASS**, 200.
- 1660 door — **not available**: the door lived on `.100:8111`, which is dead. SSH to `192.168.1.149`
  answers `Permission denied (publickey,password)` for `user@`, so `llmctl -action status` could not be read.
  The two HTTP probes above are the 1660 evidence this sweep actually holds.
- worker-completions — **UNKNOWN**: share unreachable. Node-local `C:\Users\User\fleet\completions` holds
  **0** `*.json` newer than 2026-11-28 (newest is 2026-08-20) — that is the local offload queue, not the share.
- Standby/idle-mining — **PASS, untouched**: PearlPow on the RX 6800, 24.2 TH/s, SRBMiner pid 19844, shares
  still landing at 08:59. Both LLM restarts used `-ngl 0`, so the GPU never left the miner.

### Restart method (a change worth keeping)

Both servers were raised through **ProcessWrapper** — `POST 127.0.0.1:8125/api/processes` with
`isolation:"supervised"`, `tag:"services"` — not through `llmctl.ps1`. They now appear in the Hydra app as
`llama-8080-058-425f` and `llama-8081-059-03d5` with a close button, which is the operator's hard rule
(nothing runs as an invisible background process). This also sidesteps the 11-29 failure where one
`llmctl start` left two servers for one port. `llmctl` remains the right tool for a GPU-mode serve; the
`schtasks /it` path is what duplicates processes.

Still true from 11-29: the job's named model `Qwen3.6-35B-A3B-UD-IQ3_S (1).gguf` is not on disk, and
`-ctx 262144` kills the load on this card. 32768 is the span that works.

Progress.md line (verbatim, and also written to this clone's `Progress.md`):

- [DONE] daily fleet sweep 2026-11-30: 123 8080/8081 restarted and PASS, 8642 PASS, cfgverify clean, 1660 8080/8642 PASS (no restart); server :8111 at 192.168.1.100 still DOWN (host absent) so clients/completions/numbering are UNKNOWN — needs a Main session.
