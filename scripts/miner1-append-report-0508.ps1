$ErrorActionPreference = 'Stop'
$r = 'C:\AI\report-miner1.md'
$now = Get-Date
$block = @'

---

## run log - 2026-11-14 05:08-05:20 EST (cron, controller 123)

Trigger: monitor saw `192.168.1.112:22` closed -> open. **Not a reboot** - `LastBootUpTime`
2026-11-13 18:34:02, uptime **10.61 h**. Same pattern as the 04:00 run: the listener flaps, the box
does not restart.

### identity / hardware, re-measured this run

| measurement | value |
|---|---|
| hostname | DESKTOP-GS1R3PU |
| address | 192.168.1.112 |
| OS | Microsoft Windows 11 Pro, build **26200** |
| board | Intel **BTC-T37** |
| logical processors | **2** |
| RAM | **3.9 GB** |

### the "7 of 8 slots powered" question - answered again, with counts

| measurement | value |
|---|---|
| display controllers present on the PCI bus | **4** |
| of those, with a working driver | **4** |
| of those, with a problem code | **0** |
| ghost display entries (device registered, **not present**) | **4** |
| SMBIOS slots declared by the board | **5** |
| slots the BIOS reports IN USE | **5** |

The **8** display-class entries in the registry split cleanly into 4 live and 4 ghosts: the ghosts are
`Radeon R9 200 Series` (1002:6810), `Radeon RX 580 Series` (1002:67DF), a duplicate `GT 1030`, and a
`Microsoft Basic Display Adapter` (1002:6779) whose `LocationInfo` still reads `PCI bus 4` - i.e. they
are leftovers from cards that sat in the bus-4 slot earlier, not cards present now. So the honest
answer stays **no**: 4 controllers, 5 declared slots, all 5 in use.

| controller | PCI id | bus | status | problem | driver |
|---|---|---|---|---|---|
| Intel(R) HD Graphics | 8086:0106 | 00 | OK | CM_PROB_NONE | 9.17.10.4459 |
| NVIDIA GeForce GTX 1650 | 10DE:1F82 | 01 | OK | CM_PROB_NONE | 32.0.15.8097 |
| NVIDIA GeForce GTX 1050 Ti | 10DE:1C82 | 03 | OK | CM_PROB_NONE | 32.0.15.8097 |
| NVIDIA GeForce GT 1030 | 10DE:1D01 | 04 | OK | CM_PROB_NONE | 32.0.15.8097 |

### toolchain: nothing installed, everything verified present

| tool | path | version | evidence |
|---|---|---|---|
| VC++ 2015-2022 x64 | system | **14.44.35211.00** | HKLM VCRuntimes\x64 |
| llama.cpp (Vulkan) | C:\AI\llama | present, `ggml-vulkan.dll` in place (mtime 2026-11-13 23:56) | dir listing |
| SRBMiner-MULTI | C:\AI\miners\srbminer | **3.8.7** | FileVersion + live API |
| lolMiner | C:\AI\miners\lolminer | **1.98a** | `lolMiner --version` |
| Defender exclusions | C:\AI, C:\AI\llama, C:\AI\logs, C:\AI\miners, C:\AI\models | - | Get-MpPreference |
| desktop launchers | **7** .cmd | - | Desktop listing |
| scheduled tasks | HydraMine1 **Disabled**, node-mine **Disabled** | - | Get-ScheduledTask |
| startup folders | empty | - | - |

No install was run: the whole toolchain is present and in use. Re-downloading it mid-mining would have
been motion, not progress.

### live mining state, measured from the miner's own API (port 60232)

| field | value |
|---|---|
| supervisor | powershell pid **8476**, `C:\AI\tools\mine-pearl-visible.ps1`, session 1, window `miner1  pearlhash  shares`, up since 01:44:12 |
| miner at 05:10 | SRBMiner-MULTI pid **8080**, started 04:50:03 (attempt 6) |
| miner at 05:18 | pid **1636**, started **05:15:27** (attempt **7**) |
| algorithm / pool | pearlhash / stratum+tcp://pearlpow.unmineable.com:3333, wallet leafdriving2.miner1 |
| total rate | **661.08 GH/s**, all of it on gpu0 |

Per-GPU, from `GET http://192.168.1.112:60232/` at 05:11:

| worker | card | bus | hashrate | core/mem MHz | temp | power | fan |
|---|---|---|---|---|---|---|---|
| gpu0 | GTX 1650 | 0000:01:00.0 | **661.08 GH/s** | 1890 / 4001 | 52 C | 32 W | 40 % |
| gpu1 | GTX 1050 Ti | 0000:03:00.0 | **0.00 H/s** | 139 / 405 | 27 C | 0 W | 45 % |
| gpu2 | GT 1030 | 0000:04:00.0 | **0.00 H/s** | 139 / 405 | 28 C | 0 W | 30 % |

Shares for instance 6: accepted **1** (05:00:10), rejected 0, compute_errors **0** on every worker.

### E1008 - third consecutive instance, unchanged

```
[2026-11-14 05:15:32] Pearl GPU1 init failed: Pearl backend error E1008
[2026-11-14 05:15:32] Pearl GPU2 init failed: Pearl backend error E1008
```

Identical lines at 04:50:10/04:50:11 and 04:03:44. **1 of 3 workers is effective**; the rig delivers
~661 GH/s where a 3-card rate should be ~2,000 GH/s.

### root cause of the ~30 min recycle loop - found in the code this run

The supervisor is `C:\AI\tools\mine-pearl-visible.ps1`, launched with `-StallRecycleSec 0`, and its own
help text says **"0 = no stall recycling"** because pearlhash shares are rare. But in the watch loop,
line 60:

```powershell
if ($s.Rate -eq 0) { Log 'rate fell to zero - recycling miner'; break }
```

is **unconditional** - it never consults `$StallRecycleSec`. And `Get-State` computes
`Rate = [double]$alg.hashrate.'1min'`, a one-minute rolling average. So a single sample where the 1-min
figure reads 0 kills a miner whose 15-min figure is 670 GH/s, resets the share counter to A0, and costs
the 15-25 s restart.

Measured cadence, six recycles since 01:44:

```
01:44:12  supervisor start  pearlhash  api 60232  stall-recycle 0s
02:08:08  share accepted 1
03:08:11  rate fell to zero - recycling miner
03:38:09  rate fell to zero - recycling miner
04:03:23  rate fell to zero - recycling miner
04:19:01  rate fell to zero - recycling miner
04:49:49  rate fell to zero - recycling miner
05:15:13  rate fell to zero - recycling miner
```

Intervals: 60, 30, 25, 16, 30, 25 min. Two shares were accepted in 3.5 h (02:08:08, 05:00:10) and the
counter was wiped by a recycle both times.

**Not applied.** The fix is one line - either delete line 60 or wrap it in `if ($StallRecycleSec -gt 0)`
- but it edits a script that is running the operator's money-maker, so it is the operator's call.

### link quality - the reason `:22` keeps reading closed

| measurement | value |
|---|---|
| only adapter up | Wi-Fi, TP-Link Wireless Nano USB, 802.11n **2.4 GHz** ch6 |
| SSID / security | Cisco15095 / **open**, cipher none |
| signal | **-78 dBm**, 55 %, 21.7 Mbps rx/tx |
| Realtek GbE | **dark** (no wired link) |
| ping controller 192.168.1.123 | 2-4 ms, 4/4 |
| pearlpool.unmineable.com:3333 | reachable **True** |

### what this run did not do

1. **No installs.** All four components present and verified; the install instruction was already
   satisfied by earlier sessions.
2. **Did not touch the miner, its card set, or the supervisor.** Editing a running supervisor from a
   cron job at 05:15 is not a probe.
3. Nothing left running: every probe was an scp'd `.ps1` run with `-File` that exited (the only
   powershell processes matching a probe name at 05:18 were the probe reading itself). The only
   miner-side processes are supervisor 8476 and its miner child.

### open items

1. **Supervisor line 60 ignores `-StallRecycleSec 0`** - one-line fix, needs operator approval.
2. **pearlhash initialises on 1 of 3 cards (E1008 on bus03 and bus04)** - third run unchanged.
3. **Wire the Realtek GbE port.** -78 dBm on an open 2.4 GHz link is the likeliest cause of the sshd
   flap that wakes this monitor, and of any stratum socket errors.
4. Bookkeeping: live path is 3.8.7 while the pinned copy `C:\AI\miners\srb380` is 3.8.0; 3.8.8 still not
   soaked.
'@
Add-Content -Path $r -Value $block -Encoding UTF8
Write-Output ("appended {0} chars; report now {1} KB, mtime {2}" -f $block.Length, [math]::Round((Get-Item $r).Length/1KB,1), (Get-Item $r).LastWriteTime.ToString('HH:mm:ss'))
