## NOTE ? — daily fleet sweep 2026-12-02

Run by a 123 cron session while Main was offline. Numbering stays `?`: the ten pending notes ahead of this one
(2026-11-05 … 2026-11-30) are also unnumbered because `OPERATOR-NOTES.md` lives on the dead share.

- FAIL (needs Main) — server door `http://192.168.1.100:8111/mcp` returned 000, not 400. Host `.100` is absent from
  the LAN (rebuilt as `.106` on 2026-11-10 with no Hydra installed, roster `managed:false`). No `/api/clients`, no
  `/api/cmd` door and no `\\192.168.1.100\Receive` share. Only a Main session can restore it.
- UNKNOWN — client roster (Main, 123, Robert, Gtx-1660, JimsLaptop, gtx-1050ti): unreachable with the server. Mirror
  `127.0.0.1:8137/api/lan.json` instead: 9 nodes on LAN, 5 alive — 123, jims (.116), ReX (.120), miner1 (.124),
  Richard (.137). Robert (.104) `gone` with no miner data; GTX-980ti (.134) `gone` and parked on purpose; XPSW (.142)
  `stalled` on its State door but its miner answers (quantus 46.4 MH/s, 9 accepted). 1660 (.149) shows `gone` only
  because it publishes no state door — it is UP and mining pearlhash at ~21.2 GH/s.
- PASS (restarted) — 123 `:8080` was DOWN (000). Started through the ProcessWrapper door as `llama-8080`,
  Qwen3.8-9B-Q8_0, `-ngl 0`, ctx 32768, pid 11560 → `/health` 200.
- PASS (restarted) — 123 `:8081` was DOWN (000). Started as `llama-8081-vl`, Qwen2.5-VL-7B-Instruct-Q5_K_S +
  mmproj-F16, `-ngl 0`, ctx 8192, pid 19800 → `/health` 200.
- PASS — 123 `:8642` gateway 200 (`{"status":"ok","platform":"hermes-agent","version":"0.23.5"}`), no restart.
- PASS — `tasklist | findstr llama-server` exactly two lines, 11560 and 19800, both matching their door rows.
- PASS — `cfgverify.ps1`: BYTES=17585 NONASCII=0, no `fixcfg2.py` needed.
- PASS — GPU untouched: standby reports `mode: mining`, ai `llama-server(11560,:8080,cpu,idle),
  llama-server(19800,:8081,cpu,idle)`, miner pearlhash still landing (24.2 TH/s reported).
- PASS — 1660 via direct probe (door unusable, `.100` dead): `192.168.1.149:8080` 200 (gemma), `:8642` 200.
  No restart needed. `:8127` closed is normal — miner-only box.
- UNKNOWN — worker completions: share unreachable and no `worker-completions` directory exists in the local clone.
  Zero files seen, which is "blind", not "none".

Restarted: 2 local LLM servers on 123 (:8080, :8081), both through ProcessWrapper and listed in the app.
Progress line: `- [DONE] daily fleet sweep 2026-12-02: 123 8080/8081 restarted and PASS, 8642 PASS, cfgverify clean, 1660 8080/8642 PASS (no restart), fleet via Mirror 5/9 alive; server :8111 at .100 still DOWN (host absent) so clients/completions/numbering are UNKNOWN — needs a Main session.`
