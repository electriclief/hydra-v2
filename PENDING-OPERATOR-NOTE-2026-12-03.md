## NOTE ? — daily fleet sweep 2026-12-03

Run by a 123 cron session while Main was offline. Numbering stays `?`: `OPERATOR-NOTES.md` lives on the
dead `\\192.168.1.100\Receive` share, so this note and the eleven pending notes ahead of it are filed
here in the local clone (`C:\AI\hydra-local`) instead.

- FAIL (needs Main) — server door `http://192.168.1.100:8111/mcp` returned 000, not 400. Host `.100` is
  absent from the LAN; `.106` (the 2026-11-10 rebuild) also answers 000 on :8111, so no `/api/clients`,
  no `/api/cmd` door, no `\\192.168.1.100\Receive` share. Only a Main session can restore it.
- UNKNOWN — client roster (Main, 123, Robert, Gtx-1660, JimsLaptop, gtx-1050ti): unreachable with the
  server. Mirror `127.0.0.1:8137/api/lan.json` instead: 9 nodes declared, 5 alive — 123, jims (.116),
  Richard (.137), miner1 (.124), ReX (.120). robert (.104) `gone`; gvtx980 (.134) `gone` (parked on
  purpose); xpsw (.142) `stalled`; 1660 (.149) reads `gone` only because it publishes no state door —
  it is UP, direct probes below.
- PASS — 123 `:8080` (Qwen chat) 200, `{"status":"ok"}`, no restart. pid 11560.
- PASS — 123 `:8081` (Qwen2.5-VL) 200, `{"status":"ok"}`, no restart. pid 19800.
- PASS — 123 `:8642` gateway 200, `{"status":"ok","platform":"hermes-agent","version":"0.23.5"}`.
- PASS — `tasklist | findstr llama-server` exactly two lines: 11560 (8.27 GB) and 19800 (4.85 GB).
- PASS — `cfgverify.ps1`: BYTES=17585 NONASCII=0; no `fixcfg2.py` needed.
- PASS — 1660 via direct probe (door unusable, `.100` dead): `192.168.1.149:8080` 200 (gemma),
  `192.168.1.149:8642` 200 gateway v0.20.0. No restart needed. `:8127` closed is normal — miner-only box.
- UNKNOWN — worker completions: `\\192.168.1.100\Receive` unreachable and no `worker-completions`
  directory exists in the local clone. Zero files seen is "blind", not "none".

Restarted: nothing — every service on 123 and 1660 answered on first probe.
Fleet cycle at 13:56Z: 10 entries, 9 called, 1 answered same beat, 2 failed, peers absent 6000 ms.

Progress line: `- [DONE] daily fleet sweep 2026-12-03: no restarts needed — 123 8080/8081/8642 and 1660 8080/8642 all 200, two llama-server pids, cfgverify NONASCII=0; server :8111 at .100 still DOWN (host absent) so clients/completions/numbering are UNKNOWN — needs a Main session.`
