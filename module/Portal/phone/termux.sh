#!/data/data/com.termux/files/usr/bin/sh
# Give node 123 ssh access to this phone's Termux, and keep it across reboots.
#
#   curl -s http://192.168.1.123:8888/termux.sh | sh
#
# What it does, in order: installs openssh (and curl if missing), authorises the door's own public key, starts sshd on
# 8022, and writes a Termux:Boot script so sshd comes back by itself after the phone reboots.
set -e

DOOR="${DOOR:-http://192.168.1.123:8888}"

echo "→ openssh"
command -v sshd >/dev/null 2>&1 || pkg install -y openssh
command -v curl >/dev/null 2>&1 || pkg install -y curl

echo "→ authorising the door's key"
mkdir -p "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
KEY="$(curl -fsS "$DOOR/api/termux/key")"
[ -n "$KEY" ] || { echo "could not read the key from $DOOR"; exit 1; }
touch "$HOME/.ssh/authorized_keys"
chmod 600 "$HOME/.ssh/authorized_keys"
if ! grep -qF "$KEY" "$HOME/.ssh/authorized_keys" 2>/dev/null; then
  printf '%s\n' "$KEY" >> "$HOME/.ssh/authorized_keys"
  echo "  key added"
else
  echo "  key already there"
fi

echo "→ host keys"
ssh-keygen -A >/dev/null 2>&1 || true

echo "→ sshd"
if pgrep -f "sshd" >/dev/null 2>&1; then
  echo "  already running"
else
  sshd
  sleep 1
fi

# ── the relay ───────────────────────────────────────────────────────────────────────────────────────────────────────
# Chrome gives a page the microphone only on a secure origin. This LAN has no TLS, so the legal origin is localhost:
# the relay serves the portal at http://127.0.0.1:8765 on this handset and forwards every request to 123:8888.
echo "→ the mic relay"
command -v python >/dev/null 2>&1 || pkg install -y python
mkdir -p "$HOME/portal"
curl -fsS "$DOOR/proxy.py" -o "$HOME/portal/proxy.py"
[ -s "$HOME/portal/proxy.py" ] || { echo "could not fetch proxy.py from $DOOR"; exit 1; }

cat > "$HOME/portal/run-relay.sh" <<'RUN'
#!/data/data/com.termux/files/usr/bin/sh
# One relay, supervised: it comes back two seconds after it dies, and there is never a second copy fighting for the port.
termux-wake-lock >/dev/null 2>&1 || true
while true; do
  if pgrep -f "python.*portal/proxy.py" >/dev/null 2>&1; then sleep 5; continue; fi
  python "$HOME/portal/proxy.py" >> "$HOME/portal/relay.log" 2>&1
  sleep 2
done
RUN
chmod +x "$HOME/portal/run-relay.sh"

# ── relayup: the one word to type when the phone has been asleep ─────────────────────────────────────────────────────
# Opening Termux already runs the keepalive in .bashrc, but the operator asked for a word he can type — and a button for
# the home screen — so recovery is never a memory test.
cat > "$PREFIX/bin/relayup" <<'UP'
#!/data/data/com.termux/files/usr/bin/sh
# Bring the mic relay (and sshd) up now. Safe to run any time: it never starts a second copy.
termux-wake-lock >/dev/null 2>&1 || true
pgrep -f sshd >/dev/null 2>&1 || sshd
if pgrep -f run-relay.sh >/dev/null 2>&1; then
  echo "supervisor already running"
else
  nohup "$HOME/portal/run-relay.sh" >/dev/null 2>&1 &
  echo "supervisor started"
fi
i=0
while [ $i -lt 8 ]; do
  if curl -fsS -m 3 -o /dev/null "http://127.0.0.1:8765/?ping=1" 2>/dev/null; then
    echo "relay up  →  open http://127.0.0.1:8765 on this phone"
    exit 0
  fi
  i=$((i+1)); sleep 1
done
echo "relay did not answer after 8 s — see ~/portal/relay.log"
exit 1
UP
chmod +x "$PREFIX/bin/relayup"

# A one-tap button: Termux:Widget turns any script in ~/.shortcuts into a home-screen widget.
mkdir -p "$HOME/.shortcuts"
cp "$PREFIX/bin/relayup" "$HOME/.shortcuts/relayup"
chmod +x "$HOME/.shortcuts/relayup"

if pgrep -f "run-relay.sh" >/dev/null 2>&1; then
  echo "  supervisor already running"
else
  nohup "$HOME/portal/run-relay.sh" >/dev/null 2>&1 &
  sleep 2
fi
curl -fsS -m 4 -o /dev/null "http://127.0.0.1:8765/?ping=1" && echo "  relay answers on 127.0.0.1:8765" || echo "  relay not answering yet — see ~/portal/relay.log"

echo "→ boot scripts (they only fire if the Termux:Boot app is installed)"
mkdir -p "$HOME/.termux/boot"
cat > "$HOME/.termux/boot/10-sshd" <<'BOOT'
#!/data/data/com.termux/files/usr/bin/sh
# start sshd at boot; harmless if it is already up
pgrep -f sshd >/dev/null 2>&1 || sshd
BOOT
cat > "$HOME/.termux/boot/20-relay" <<'BOOT'
#!/data/data/com.termux/files/usr/bin/sh
# the mic relay, under its supervisor, with a wake-lock so a sleeping screen does not stop it
termux-wake-lock >/dev/null 2>&1 || true
pgrep -f run-relay.sh >/dev/null 2>&1 || nohup "$HOME/portal/run-relay.sh" >/dev/null 2>&1 &
BOOT
chmod +x "$HOME/.termux/boot/10-sshd" "$HOME/.termux/boot/20-relay"

# The fallback that needs no extra app: opening a Termux shell by hand puts both back.
if ! grep -q "portal-relay-keepalive" "$HOME/.bashrc" 2>/dev/null; then
  cat >> "$HOME/.bashrc" <<'RC'

# portal-relay-keepalive — opening a shell is the fallback when Termux:Boot is not installed
pgrep -f sshd >/dev/null 2>&1 || sshd
pgrep -f run-relay.sh >/dev/null 2>&1 || nohup "$HOME/portal/run-relay.sh" >/dev/null 2>&1 &
RC
fi

IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{print $7; exit}')"

# tell the door who to log in as, so the username never has to be typed by hand
curl -fsS "$DOOR/api/termux/ready?user=$(whoami)&port=8022&ip=${IP:-}" >/dev/null 2>&1 || true
echo
echo "user: $(whoami)"
echo "host: ${IP:-?}   port: 8022"
echo
echo "Open http://127.0.0.1:8765 on this phone and allow the microphone once: localhost is an origin Chrome trusts,"
echo "so the page records audio and 123 transcribes it. The LAN address keeps working for everything else."
echo
echo "If Termux:Boot is not installed yet: install it from F-Droid and open it once — otherwise sshd and the relay live"
echo "only as long as Termux does. The wake-lock notification is what keeps Android from freezing them."
echo
echo "When the phone has slept: open Termux and type   relayup   — or tap the Termux:Widget button (install Termux:Widget"
echo "from F-Droid, then add its 1x1 widget; it runs ~/.shortcuts/relayup). The relay is supervised either way: it comes"
echo "back on its own if it dies, and relayup never starts a second copy."
