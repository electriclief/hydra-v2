import urllib.request, json

text = (
 "05:08-05:15 EST cron run (monitor closed->open). ssh answered DESKTOP-GS1R3PU / 192.168.1.112, "
 "uptime 10.61h, no reboot (boot 2026-11-13 18:34:02), Win11 Pro build 26200, 2 logical cores, 3.9 GB RAM. "
 "Display: 4 PRESENT controllers all OK/CM_PROB_NONE (8086:0106 bus0 Intel HD; 10DE:1F82 bus1 GTX 1650; "
 "10DE:1C82 bus3 GTX 1050 Ti; 10DE:1D01 bus4 GT 1030) + 4 GHOST entries (not present: Radeon R9 200 1002:6810, "
 "RX 580 1002:67DF, duplicate GT 1030, Microsoft Basic Display 1002:6779 - all reporting loc 'PCI bus 4'). "
 "SMBIOS: 5 slots declared, 5 IN USE -> '7 of 8 slots powered' = NO. "
 "Toolchain verified present, nothing reinstalled: VC++ 14.44.35211.00; llama.cpp C:\\AI\\llama with ggml-vulkan.dll "
 "(mtime 11-13 23:56); SRBMiner-MULTI 3.8.7; lolMiner 1.98a; Defender exclusions C:\\AI,C:\\AI\\llama,C:\\AI\\logs,"
 "C:\\AI\\miners,C:\\AI\\models; 7 desktop .cmd launchers; tasks HydraMine1+node-mine Disabled; startup folders empty. "
 "LIVE: supervisor pid 8476 (mine-pearl-visible.ps1, session 1, window 'miner1  pearlhash  shares') -> miner pid 8080 "
 "started 04:50:03 attempt 6; API 60232 listening; total 661.08 GH/s on gpu0 only; gpu1 1050Ti and gpu2 GT1030 = "
 "0.00 H/s at 139/405 MHz, 0 W, 27-28 C; shares A1 R0 (accepted 05:00:10), compute_errors 0. E1008 reproduced "
 "04:50:10 and 04:50:11: 'Pearl GPU1 init failed: Pearl backend error E1008' + GPU2 same -> 1 of 3 cards effective. "
 "ROOT CAUSE of the ~30 min recycle loop (new, code-level): mine-pearl-visible.ps1 line 60 "
 "'if ($s.Rate -eq 0) { Log ... break }' is unconditional and ignores -StallRecycleSec 0, while Rate = "
 "hashrate['1min']; every 1-min dip to 0 kills a miner reading 670 GH/s on the 15 min average. 6 attempts since 01:44 "
 "(recycles 03:08, 03:38, 04:03, 04:19, 04:49). One-line fix available, NOT applied - operator decision. "
 "Link: Wi-Fi only, TP-Link USB nano, 802.11n 2.4 GHz ch6 open SSID Cisco15095, -78 dBm / 55%, 21.7 Mbps; "
 "ping controller 2-4 ms; pearlpool:3333 reachable=True. Realtek GbE still dark."
)

body = json.dumps({"kind": "note", "text": text, "by": "cron"}).encode("utf-8")
req = urllib.request.Request(
    "http://127.0.0.1:8135/api/thoughts/c04efb1d/trail",
    data=body,
    headers={"Content-Type": "application/json"},
    method="POST",
)
try:
    r = urllib.request.urlopen(req, timeout=15)
    print("POST status", r.status)
    print(r.read().decode("utf-8")[:400])
except Exception as e:
    print("ERR", type(e).__name__, e)

# read back
d = json.loads(urllib.request.urlopen("http://127.0.0.1:8135/api/thoughts/c04efb1d", timeout=10).read().decode("utf-8"))
tr = d["node"].get("trail") or []
print("trail count now", len(tr))
last = tr[-1]
print("last.at", last.get("at"), "by", last.get("by"), "kind", last.get("kind"))
print("last.text[:160]", (last.get("text") or "")[:160])
print("MATCHES_THIS_RUN", "05:08-05:15 EST cron run" in (last.get("text") or ""))
