---

## run log - 2026-11-14 04:00-04:10 EST (cron, controller 123)

Trigger: monitor saw `192.168.1.112:22` closed -> open. **Not a reboot** - `LastBootUpTime`
2026-11-13 18:34:02, uptime **9.53 h**. The listener dropped and returned again.

### identity / hardware, re-measured this run

| measurement | value |
|---|---|
| hostname | DESKTOP-GS1R3PU |
| user | desktop-gs1r3pu\user (elevated token: True) |
| OS | Microsoft Windows 11 Pro, build **10.0.26200** |
| board / cpu | Intel **BTC-T37** / Pentium(R) 987 @ 1.50 GHz, **2 cores / 2 threads** |
| RAM | **3.9 GB** |
| disk | C: **238.5 GB free** of 297.0 GB |

### the "7 of 8 slots powered" question, answered with counts

| measurement | value |
|---|---|
| display controllers present on the PCI bus | **4** (1 Intel iGPU + 3 discrete NVIDIA) |
| of those, with a working driver | **4** |
| of those, with a problem code | **0** |
| classless display devices (card present, no driver) | **0** |
| SMBIOS slots declared by the board | **5** |
| slots the BIOS reports IN USE | **5** (J6B2, J6B1, J6D1, J7B1, J8B4 - all OK) |

Answer: **no.** Four controllers, and five slots declared with all five in use. There is no 7th or
8th slot reported by this BIOS, so the question as posed has no affirmative reading here. The three
discrete cards are all healthy - this is not a driver fault and nothing carries a warning.

| controller | PCI id | bus | status | problem | driver |
|---|---|---|---|---|---|
| Intel(R) HD Graphics | 8086:0106 | 00 | OK | CM_PROB_NONE (0) | 9.17.10.4459 |
| NVIDIA GeForce GTX 1650 | 10DE:1F82 | 01 | OK | CM_PROB_NONE (0) | 32.0.15.8097 (580.97) |
| NVIDIA GeForce GTX 1050 Ti | 10DE:1C82 | 03 | OK | CM_PROB_NONE (0) | 32.0.15.8097 (580.97) |
| NVIDIA GeForce GT 1030 | 10DE:1D01 | 04 | OK | CM_PROB_NONE (0) | 32.0.15.8097 (580.97) |

### toolchain: nothing installed this run, everything verified present

All four components were already on the box from prior sessions. Reinstalling would have gained
nothing and would have touched a toolchain that is currently in use, so **no installs were run**.
Versions read off the box:

| tool | path | version | evidence |
|---|---|---|---|
| VC++ 2015-2022 x64 | system | **14.44.35211.0** | `Installed=1` under HKLM VCRuntimes\x64 |
| llama.cpp (Vulkan) | C:\AI\llama | build **12374**, commit 9183a552e | `llama-cli --version` |
| llama.cpp rollbacks | b12373-live-201028, b12366, b12318, b12247 | kept | directories present |
| SRBMiner-MULTI (listing copy) | C:\AI\miners\srbminer | **3.8.7** | FileVersion + live API |
| SRBMiner-MULTI (pinned path) | C:\AI\miners\srb380 | **3.8.0** | directory present |
| lolMiner | C:\AI\miners\lolminer | **1.98a** | `--version` |

llama.cpp Vulkan device enumeration on this box, measured:

```
Available devices:
  Vulkan0: NVIDIA GeForce GT 1030    (2181 MiB, 1885 MiB free)
  Vulkan1: NVIDIA GeForce GTX 1050 Ti (4218 MiB, 3617 MiB free)
  Vulkan2: NVIDIA GeForce GTX 1650    (4151 MiB, 3560 MiB free)
```

Defender: antivirus True, realtime True, exclusions `C:\AI`, `C:\AI\llama`, `C:\AI\logs`,
`C:\AI\miners`, `C:\AI\models`. Desktop launchers: **7** `.cmd`, every target present under
`C:\AI\tools`. Startup folders empty; **no** scheduled task matching miner/llama; the two known
tasks (`node-mine`, `HydraMine1`) are not running.

### live mining state (measured via the miner's own API, port 60232)

| field | value |
|---|---|
| supervisor | powershell pid **8476**, session **1**, `-WindowStyle Normal`, started 01:44:12, parent 1068 |
| miner | SRBMiner-MULTI pid **3584**, session **1**, child of 8476, started 04:03:37 |
| binary in use | `C:\AI\miners\srbminer\SRBMiner-MULTI.exe` (3.8.7) |
| api | `0.0.0.0:60232` LISTENING, owning pid 3584, `miner_version` 3.8.7 |
| pool | stratum+tcp://pearlpow.unmineable.com:3333, wallet leafdriving2.miner1, algorithm pearlhash, diff 2097152, connected 04:03:51 |
| workers | `total_gpu_workers` 3 |

Per-GPU, from `GET http://192.168.1.112:60232/` at 04:06:

| worker | card | bus | hashrate | core/mem MHz | temp | power | fan |
|---|---|---|---|---|---|---|---|
| gpu0 | GTX 1650 | 0000:01:00.0 | **665.27 GH/s** | 1890 / 4001 | 54 C | 32 W | 41 % |
| gpu1 | GTX 1050 Ti | 0000:03:00.0 | **0.00 H/s** | 139 / 405 | 30 C | 0 W | 45 % |
| gpu2 | GT 1030 | 0000:04:00.0 | **0.00 H/s** | 139 / 405 | 32 C | 0 W | 31 % |
| total | | | **665.27 GH/s** | | | | |

Shares for this miner instance (2 min 52 s in): **accepted 0, rejected 0**, `avg_find_time` 0.
nvidia-smi agrees independently: gpu0 100 % util / 54 C / 31.90 W / 607 MiB; gpu1 and gpu2 at
**0 % / 139 MHz / 0 MiB**. The two idle cards are not even holding a DAG.

### the failure that is actually costing hashrate - unchanged and deterministic

```
[2026-11-14 04:03:44] Pearl GPU1 init failed: Pearl backend error E1008
[2026-11-14 04:03:44] Pearl GPU2 init failed: Pearl backend error E1008
[2026-11-14 04:03:44] GPU0 [nvidia_geforce_gtx_1650] [BUS:01] reported total memory: 4095 MB
[2026-11-14 04:03:44] GPU0 [nvidia_geforce_gtx_1650] [BUS:01] reported free memory: 3740 MB
```

So **1 of 3 workers is effective**: the GTX 1650 alone carries the whole 665 GH/s. The 1050 Ti and
the GT 1030 fail the pearlhash backend init on every start - this is the same E1008 first logged in
the 03:15 run, now reproduced after a fresh supervisor-driven restart at 04:03, so it is
deterministic rather than a one-off.

Supervisor recycle cadence, from `C:\AI\logs\visible-supervisor.txt`:

```
03:08:09  rate fell to zero - recycling miner
03:38:23  starting miner (attempt 3)   ...  hashing at 563,741,488,564 H/s   shares A0 R0
04:03:23  rate fell to zero - recycling miner
04:03:37  starting miner (attempt 4)   ...  hashing at 474,246,520,084 H/s   shares A0 R0
```

A zero-rate recycle every **~30 min**, four attempts since 01:44, and the last accepted share on
this box was **02:08:08** (1 accepted in total, 0 rejected). Jobs are arriving normally throughout
(block heights 143022 -> 143023, `last_job_received` 19 s, latency 0), so the pool side is not the
problem - the miner keeps returning to zero hashrate and the supervisor restarts it.

### what this run deliberately did not do

1. **No installs or re-installs.** All four components present and verified. Overwriting a working
   llama.cpp 12374 to satisfy the wording of the task would be motion, not progress.
2. **Did not stop, restart or reconfigure the miner.** It was running when this run started and is
   running now, in session 1, in a window the operator can see and close. Changing its card set to
   chase E1008 is a configuration decision, not a probe.
3. Probes used `Start-Process -PassThru` with bounded waits and redirected output; nothing from
   this run is left running (verified after the fact).

### open items, updated

1. **NEW (worse than before):** pearlhash initialises on 1 of 3 cards. GTX 1050 Ti (bus03) and
   GT 1030 (bus04) return `Pearl backend error E1008` at every start; the rig therefore delivers
   ~665 GH/s instead of a 3-card rate, and cycles on a ~30 min zero-rate loop. This wants a
   per-card decision - run pearlhash on the 1650 only (stop asking for the other two), or move the
   other two to an algorithm they initialise on.
2. **3.8.8 promotion** - unchanged, soak on the 1650 still pending; nothing promoted this run.
3. **The live path is on 3.8.7, not the pinned 3.8.0** - unchanged from the 01:29 run. The
   supervisor calls `C:\AI\miners\srbminer\SRBMiner-MULTI.exe` directly.
4. **RAM 3.9 GB** - unchanged; 0.5B-3B models on Vulkan is the working range.
5. **Slot occupancy** - answered as counts above: 4 controllers, 5 SMBIOS slots, all in use.

State at end of run: miner **running visibly** in session 1 (pid 3584, child of supervisor 8476,
window title `miner1  pearlhash  shares`), ~665 GH/s on the 1650, 1050 Ti and GT 1030 idle at
139 MHz. No llama.cpp process, no probe process, no curl left behind by this run. Box left exactly
as found apart from this log.
