import json, urllib.request, sys

text = (
    "miner1 DESKTOP-GS1R3PU 192.168.1.112 (ssh 22) 2026-11-15 15:35 EST. "
    "Display: 4 controllers, 4 OK, 0 problem codes, 0 driverless; SMBIOS 5 slots declared / 5 in use "
    "(J6B2 J6B1 J6D1 J7B1 J8B4) => NOT 7 of 8 slots powered. "
    "GPUs: GTX1650 bus01 10DE:1F82, GTX1050Ti bus03 10DE:1C82, GT1030 bus04 10DE:1D01, iGPU 8086:0106; nvidia drv 580.97. "
    "Host: Win11 Pro build 26200, Pentium 987 2c/2t, 3.9 GB RAM, C: 237.2 GB free of 297. "
    "Installed: llama.cpp Vulkan build 12422 (commit a681a53b6, ggml-vulkan.dll 42,362,368 B) sees 3 Vulkan devices; "
    "SRBMiner-MULTI 3.8.7; lolMiner 1.98a; VC++ x64 runtime present; Defender exclusions C:\\AI + llama/logs/miners/models; 7 .cmd launchers. "
    "Mining pid 9472 pearlhash pearlpow.unmineable.com:3333 wallet leafdriving2.miner1 api 60232, uptime 2263 s: "
    "GPU0 1650 674.6 GH/s 83% util 52C 31.7W CC1890; GPU1 1050Ti 0.00 H/s 0% util 28C CC139; GPU2 1030 0.00 H/s 0% util 28C CC139. "
    "Cause in log: 'Pearl GPU1 init failed: Pearl backend error E1008' + 'GPU1 couldn't setup ctx->algorithm', same for GPU2. "
    "Shares accepted 0 rejected 0 HW 0, diff 2097152 => expected 13,366 s (3.71 h) per share at 674 GH/s, so 0 shares in 36 min is normal, not a pool fault."
)

payload = json.dumps({"kind": "note", "text": text, "by": "cron"}).encode()
req = urllib.request.Request(
    "http://127.0.0.1:8135/api/thoughts/c04efb1d/trail",
    data=payload,
    headers={"Content-Type": "application/json"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=20) as r:
        print("HTTP", r.status)
        print(r.read().decode("utf-8", "replace")[:800])
except Exception as e:
    print("POST FAILED:", type(e).__name__, e)
    sys.exit(1)
