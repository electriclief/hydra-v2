# The phone, as a portal terminal

Two files, both served by the door so the phone never needs a copy by hand:

    /termux.sh    installs openssh, authorises 123's key, starts sshd, writes the boot scripts
    /proxy.py     the localhost relay that makes the portal a secure origin

## What is on the phone now (192.168.1.138, Android 12, aarch64)

    ssh        u0_a266@192.168.1.138:8022   key auth only, 123's ed25519 key in ~/.ssh/authorized_keys
    python     3.13.13 (pkg install python — it pulls clang/llvm, ~200 MB)
    relay      ~/portal/proxy.py, pid 4868, listening 127.0.0.1:8765 -> 192.168.1.123:8888
    boot       ~/.termux/boot/10-sshd and 20-relay (need the Termux:Boot app to fire)
    fallback   ~/.bashrc starts both whenever a Termux shell opens, so "open Termux" is enough

## Why the relay exists

Chrome gives a page the microphone only in a secure context: https, or **localhost**. The portal lives at
`http://192.168.1.123:8888`, which is neither, so `getUserMedia` is refused before any prompt — no flag, no wrapper and no
WebView changes that, because a WebView is the web platform. The one exemption is localhost, so the relay runs on the
phone and the page's origin becomes `http://127.0.0.1:8765`.

## Using it

Open **http://127.0.0.1:8765** in the phone's browser, allow the microphone once. The 🎙 button then works, and the rest of
the page — tiers, voice, the run board — is the same door, relayed.

Measured through the relay from the phone itself: `/health` 200, `/` 200 with 63,175 bytes and the 🎙 intact.

## Keeping it up

    Termux:Boot (F-Droid)  install it, open it once — the boot scripts then fire at startup
    wakelock               pull down the Termux notification and tap "Acquire wakelock"

Without Termux:Boot the scripts do not run at boot; without the wakelock Android freezes Termux when the screen sleeps and
the relay dies with it.
