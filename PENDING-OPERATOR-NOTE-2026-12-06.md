## NOTE ? — daily fleet sweep 2026-12-06

Run by a 123 cron session while Main was offline (09:00 EST). Numbering stays `?`: `OPERATOR-NOTES.md`
lives on the dead `\\192.168.1.100\Receive` share, so this note joins the thirteen pending notes ahead of it
in the local clone (`C:\AI\hydra-local`).

**Headline: the same two failures as yesterday, plus one mistake of mine that I caught and corrected.**
Main is absent on both addresses, so the door, the roster, the completions folder and the repo share are all
unreachable; 123's own shelf is still dark (only `:8142` and `:8642` listen). 1660 is up as a machine but its
LLM stack is closed and there is no door to start it. On 123 I restarted both llama servers, and the first
8080 start (wrapper default `-c 262144`, full offload) put the card at **16,001 MiB** with the miner resident
— stopped, relaunched CPU-only, card back to **9,321 MiB**.

- FAIL (needs Main) — server door `http://192.168.1.100:8111/mcp` 000, not 400. `.100` has no ARP entry and
  no `:445`; `.106` is equally gone this morning (ping 100 % loss, `:445` closed, `:8111` 000). No
  `/api/clients`, no `/api/cmd`, no `\\192.168.1.100\Receive`. Only a Main session can restore it.
- UNKNOWN — client roster (Main, 123, Robert, Gtx-1660, JimsLaptop, gtx-1050ti): unreachable with the server.
  Read from jims' Mirror (`192.168.1.116:8137/api/lan.json`, 2026-12-06T14:15Z): **2 nodes, 1 alive** — `jims`
  alive (standby `miner:false`, doors 15/28 up); `123 peer → gone` (its `:8127` State door is dark); `.149`
  (1660) is not in that roster view at all. Local Mirror `:8137` is 000, so this node contributes nothing.
- FAIL → **restarted, PASS** — 123 `:8080` was 000 (model on disk is no longer the job's
  `Qwen3.6-35B-A3B-UD-IQ3_S (1).gguf`; that file does not exist). Served `Qwen3.8-9B-Q8_0.gguf` **CPU-only**
  (`-c 32768 -ngl 0`), now 200, pid **7992**, ~10.2 GB RSS. The card stayed free for the miner by design.
- FAIL → **restarted, PASS** — 123 `:8081` (VL) was 000. `Qwen2.5-VL-7B-Instruct-Q5_K_S.gguf` +
  `mmproj …mmproj-BF16.gguf`, `-c 32768`, now 200, pid **11328**.
- PASS — 123 `:8642` gateway 200 `{"status":"ok","platform":"hermes-agent","version":"0.23.5"}`, no restart.
- PASS — `tasklist | grep llama-server`: zero lines at sweep start, now exactly two — 7992 (`:8080`) and
  11328 (`:8081`).
- PASS — `cfgverify.ps1`: BYTES=16931 **NONASCII=0**; no `fixcfg2.py` needed.
- FAIL (no path to fix from here) — 1660 `192.168.1.149`: machine is up (ping 2/2, `:445` open, agent door
  `:8142` 200) but `:8080` 000, `:8642` 000, `:8127` 000. SSH is unreachable and the door needs Main's server,
  so nothing was restarted. NEEDS-HUMAN.
- UNKNOWN — worker completions `…\Hydra\data\worker-completions\`: the share is on the dead host. Zero files
  seen is "blind", not "none". Main must review and count on return.
- NEEDS-HUMAN — 123's shelf is still dark: `:8125` (ProcessWrapper), `:8127` (State), `:8136` (Core), `:8137`
  (Mirror) all 000. Consequences this sweep: no `/api/lan.json` locally, and **no supervised launch path**, so
  both llama servers went out through `llmctl.ps1` and 8080 fell back to a direct detached process (the
  `schtasks /it` launch produced no healthy server) — i.e. not a ProcessWrapper row. The desktop launcher or
  Main must raise the shelf.

### The GPU ceiling event (mine, corrected inside the sweep)

The first `:8080` start obeyed `llmctl`'s default `-c 262144` and full offload: the card read **16,001 MiB**
of 16,368 with SRBMiner-MULTI resident — the documented "device lost" corner. Stopped it (`llmctl -action
stop -port 8080`), VRAM fell to 8,934 MiB, relaunched at `-c 32768 -ngl 0`; now **9,321 MiB** total, two
llama pids healthy, miner pid 3776 untouched throughout.

### Decision still open for the operator

`:8080`'s intended brain is Qwen4-35B-A3B `UD-IQ2_XS` = 24.5 GB on a 16 GB card, so the sweep served a 9B
Q8 on CPU instead. Choosing between a smaller quant, `-ngl ≈ 28` partial offload, a GPU-offload 9B when the
miner is idle, and a different box is the operator's call — nothing was stopped to make room, and the miner
was never touched.

Progress line: `- [DONE] daily fleet sweep 2026-12-06: 123 8080 restarted CPU-only (9B Q8, -c 32768 -ngl 0, 200, pid 7992) after a first start hit 16,001 MiB of 16,368 and was corrected to 9,321 MiB; 8081 VL restarted (200, pid 11328); 8642 PASS; cfgverify NONASCII=0; 1660 up as a machine (8142 200) but 8080/8642/8127 closed with no door and no SSH; server :8111 dead at .100 and .106 so clients/completions/repo-share are UNKNOWN; 123 shelf (8125/8127/8136/8137) still dark — NEEDS-HUMAN.`
