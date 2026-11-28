
---

## Update 2026-11-15 15:35 EST - live mining state, and why 2 of 3 cards earn nothing

Cron on 123 reconnected to `user@192.168.1.112` (ssh 22 open again) and re-read the box. Nothing was
reinstalled - every tool from the standing instruction is already in place and was verified to run.

### What is running right now

```
PID 9472  SRBMiner-MULTI.exe  v3.8.7  started 2026-11-15 14:56:09  session 1 (visible console)
  parent: powershell.exe -File C:\AI\tools\mine-pearl-visible.ps1
  args  : --algorithm pearlhash --pool stratum+tcp://pearlpow.unmineable.com:3333
          --wallet leafdriving2.miner1 --api-enable --api-port 60232
          --disable-worker-watchdog --extended-log --log-file C:\AI\logs\miner-pearl.txt
  uptime: 2263 s   pool connection: 399 s   diff 2097152   last job 51 s ago
```

Nothing runs as a hidden task: the only SRBMiner on the box is this one, in session 1 with a console.

### The finding: only GPU0 hashes

| card | bus | pearlhash hashrate | nvidia-smi util | clock | temp | power |
|---|---|---|---|---|---|---|
| GTX 1650 | 01:00.0 | **674.6 GH/s** | 83 % | 1890 MHz | 52 C | 31.7 W |
| GTX 1050 Ti | 03:00.0 | **0.00 H/s** | 0 % | 139 MHz | 28 C | - |
| GT 1030 | 04:00.0 | **0.00 H/s** | 0 % | 139 MHz | 28 C | - |

`nvidia-smi` agrees with the miner's own API - the two idle cards are at their idle clock floor with 0 MiB
used, so this is a kernel-init refusal, not a stall or a driver fault.

Exact error text from `C:\AI\logs\miner-pearl.txt` at start-up:

```
[2026-11-15 14:56:29] Pearl GPU1 init failed: Pearl backend error E1008
[2026-11-15 14:56:29] GPU1 couldn't setup ctx->algorithm
[2026-11-15 14:56:29] Pearl GPU2 init failed: Pearl backend error E1008
[2026-11-15 14:56:29] GPU2 couldn't setup ctx->algorithm
```

`SRBMiner-MULTI.exe --list-algorithms` marks pearlhash `[ - A N ]`, i.e. the algorithm is offered for both
AMD and NVIDIA - so this is not a missing backend, it fails per card. The card that works (GTX 1650) is
Turing; both that fail are Pascal (GT 1030 and GTX 1050 Ti, both compute 6.1). The most consistent reading
is a Turing-or-newer requirement in the pearlhash kernel. That last sentence is inference from the three
data points, not something the log states; the log states only E1008.

Consequence: the rig mines pearlhash at 674 GH/s, not the ~1.2 TH/s all three cards would give. The two
Pascal cards are healthy and driver-OK - they are simply not usable for this algorithm. They are usable for
xelishash, which is what `Mine both cards.cmd` and `Mine GTX1650.cmd` (SRBMiner 3.8.0) are pinned to.

### Correction to the earlier "open item"

The previous section flagged 0 accepted shares as a pool/target problem. That was wrong. With difficulty
2,097,152 and 673.9 GH/s, the expected interval per share is `D * 2^32 / H` = **13,366 s = 3.71 h**
(222.8 min). Zero shares after 36 minutes of uptime is the expected outcome, not a fault. No conclusion
about the pool can be drawn until the rig has run several hours without recycling.

### Install state re-verified this run (no reinstalls needed)

| tool | path | version | how verified |
|---|---|---|---|
| llama.cpp (Vulkan) | `C:\AI\llama` | build **12422**, commit a681a53b6, `1.0.0-dev` | `llama-cli --version` |
| llama Vulkan backend | `C:\AI\llama\ggml-vulkan.dll` | 42,362,368 bytes | file size |
| Vulkan devices seen | 3 | GT 1030 / GTX 1050 Ti / GTX 1650, listed as Vulkan0/1/2 | `llama-cli --list-devices` |
| SRBMiner-MULTI | `C:\AI\miners\srbminer` | **3.8.7** | miner API `miner_version` |
| lolMiner | `C:\AI\miners\lolminer` | **1.98a** | `lolMiner.exe --version` |
| VC++ 2015-2022 x64 | system | present (`vcruntime140.dll`, `msvcp140.dll`) | file check |
| Defender exclusions | `C:\AI`, `C:\AI\llama`, `C:\AI\logs`, `C:\AI\miners`, `C:\AI\models` | 5 paths | `Get-MpPreference` |

Desktop launchers, one console window each, all present:

```
llama.cpp (Vulkan).cmd   SRBMiner devices.cmd   lolMiner devices.cmd
Mine both cards.cmd      Mine GTX1650.cmd       Mine pearlhash (visible).cmd
Start mining (visible).cmd
```

Note: `SRBMiner-MULTI.exe --version` is not a supported flag - it drops into the interactive guided setup.
The version has to be read from the running instance's API (`miner_version`) or the exe file version.
