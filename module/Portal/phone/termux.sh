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

echo "→ boot script (needs the Termux:Boot app to fire)"
mkdir -p "$HOME/.termux/boot"
cat > "$HOME/.termux/boot/10-sshd" <<'BOOT'
#!/data/data/com.termux/files/usr/bin/sh
# start sshd at boot; harmless if it is already up
pgrep -f sshd >/dev/null 2>&1 || sshd
BOOT
chmod +x "$HOME/.termux/boot/10-sshd"

IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{print $7; exit}')"

# tell the door who to log in as, so the username never has to be typed by hand
curl -fsS "$DOOR/api/termux/ready?user=$(whoami)&port=8022&ip=${IP:-}" >/dev/null 2>&1 || true
echo
echo "user: $(whoami)"
echo "host: ${IP:-?}   port: 8022"
echo
echo "If Termux:Boot is not installed yet: install it from F-Droid and open it once — otherwise sshd"
echo "only lives as long as Termux does. Keep Termux alive with the wakelock notification."
