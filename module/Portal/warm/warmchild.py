#!/usr/bin/env python
"""The warm child — one resident CLI process per session, so a phone turn stops paying for a boot.

Measured why this exists:
    hermes --version                    2.3s   launcher
    hermes chat --help                  3.7s   the chat stack imported
    cold one-shot turn ("reply ok")    14.4s   boot + session + model + bookkeeping

A resident process pays the first two once. The turn itself is the rest, and it is the part worth paying.

The pty delivers the prompt; the store delivers the answer. Parsing a TUI's ANSI repaints is a losing game — the CLI
redraws its transcript, so the text on screen is not the text of the reply. Instead this process writes the prompt
into the console, then watches the session's own messages table for the assistant row that follows. Same store the
desk writes to; no screen scraping, no guessing.

Run it through ProcessWrapper so it is visible and killable, like every other door on the node:

    python warmchild.py --session local-… --port 8899
"""
import argparse, json, os, queue, re, sqlite3, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from winpty import PtyProcess

HERMES = os.environ.get("HERMES_BIN", r"C:/Users/User/AppData/Local/hermes/hermes-agent/.hermes/bin/hermes.exe")
STATE_DB = os.environ.get("HERMES_STATE_DB", r"C:/Users/User/AppData/Local/hermes/state.db")
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\x1b[=>]|\x1b\(B")


def clean(s: str) -> str:
    return ANSI.sub("", s).replace("\r\n", "\n").replace("\r", "")


class Warm:
    def __init__(self, session: str):
        self.session = session
        self.proc = None
        self.q = queue.Queue()
        self.lock = threading.Lock()
        self.booted_at = None
        self.turns = 0
        self.last_id = 0
        self.last_turn_ms = None
        self.alive = False
        self._start()

    # ---- the console -------------------------------------------------------
    def _start(self):
        t0 = time.time()
        self.proc = PtyProcess.spawn([HERMES, "chat", "--resume", self.session, "--cli"])
        threading.Thread(target=self._reader, daemon=True).start()
        # wait for the prompt, not a fixed sleep: the banner ends with the input line
        end = time.time() + 60
        seen = ""
        while time.time() < end:
            chunk = self._drain(0.4)
            seen += clean(chunk)
            if "❯" in seen:
                break
        # start from the newest row that exists now, so a resumed session's history is not mistaken for an answer
        try:
            db = sqlite3.connect(f"file:{STATE_DB}?mode=ro", uri=True, timeout=5)
            self.last_id = db.execute(
                "select coalesce(max(rowid),0) from messages where session_id = ?", (self.session,)).fetchone()[0]
            db.close()
        except Exception:
            self.last_id = 0
        self.booted_at = time.time()
        self.alive = True
        print(f"[warm] booted in {self.booted_at - t0:.1f}s, pid {getattr(self.proc, 'pid', '?')}", flush=True)

    def _reader(self):
        while True:
            try:
                chunk = self.proc.read(4096)
            except EOFError:
                self.alive = False
                self.q.put(None)
                return
            except Exception as e:                       # pragma: no cover - console died
                self.alive = False
                self.q.put(("ERR", str(e)))
                return
            if chunk:
                self.q.put(chunk)

    def _drain(self, seconds: float) -> str:
        end = time.time() + seconds
        out = []
        while time.time() < end:
            try:
                item = self.q.get(timeout=min(0.25, max(0.01, end - time.time())))
            except queue.Empty:
                continue
            if item is None or isinstance(item, tuple):
                break
            out.append(item)
        return "".join(out)

    def screen(self) -> str:
        return clean(self._drain(0.3))[-400:]

    # ---- the store ---------------------------------------------------------
    def _latest_assistant(self, after: float):
        """The newest assistant row that is *newer than the last one we returned*.

        A timestamp window alone is not enough: two turns a second apart both land inside it and the second turn
        answers with the first turn's words. rowid is monotonic, so it is the honest mark.
        """
        try:
            db = sqlite3.connect(f"file:{STATE_DB}?mode=ro", uri=True, timeout=5)
            row = db.execute(
                "select id, content, timestamp, rowid from messages "
                "where session_id = ? and role = 'assistant' and length(coalesce(content,'')) > 0 "
                "and rowid > ? and cast(timestamp as real) > ? order by rowid desc limit 1",
                (self.session, self.last_id, after),
            ).fetchone()
            db.close()
            return row
        except Exception as e:
            print(f"[warm] store read failed: {e}", flush=True)
            return None

    # ---- one turn ----------------------------------------------------------
    def say(self, text: str, timeout: float = 180.0) -> dict:
        if not self.alive or not self.proc or not self.proc.isalive():
            self._start()
        t0 = time.time()
        with self.lock:
            self._drain(0.05)
            self.proc.write(text.replace("\r", " ").replace("\n", " ") + "\r")
            row = None
            while time.time() - t0 < timeout:
                time.sleep(0.4)
                row = self._latest_assistant(t0 - 1.0)
                if row:
                    break
            self.turns += 1
            self.last_turn_ms = int((time.time() - t0) * 1000)
            if not row:
                return {"ok": False, "why": "no answer in the store within the timeout",
                        "ms": self.last_turn_ms, "turns": self.turns}
            self.last_id = row[3]
            return {"ok": True, "answer": row[1], "ms": self.last_turn_ms,
                    "messageId": row[0], "turns": self.turns}

    def health(self) -> dict:
        return {"ok": self.alive, "session": self.session, "pid": getattr(self.proc, "pid", None),
                "bootedAt": self.booted_at, "turns": self.turns, "lastTurnMs": self.last_turn_ms,
                "screen": self.screen()}


def serve(warm: Warm, port: int):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def _send(self, code, obj):
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, fmt, *args):
            print(f"[warm] {self.address_string()} {fmt % args}", flush=True)

        def do_GET(self):
            if self.path.startswith("/health"):
                return self._send(200, warm.health())
            if self.path.startswith("/screen"):
                return self._send(200, {"screen": warm.screen()})
            self._send(404, {"ok": False, "error": "no_route"})

        def do_POST(self):
            if not self.path.startswith("/turn"):
                return self._send(404, {"ok": False, "error": "no_route"})
            n = int(self.headers.get("content-length") or 0)
            try:
                body = json.loads(self.rfile.read(n) or b"{}")
            except Exception:
                return self._send(400, {"ok": False, "error": "bad json"})
            text = str(body.get("text") or "").strip()
            if not text:
                return self._send(400, {"ok": False, "error": "text required"})
            self._send(200, warm.say(text))

    print(f"[warm] listening on 127.0.0.1:{port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--session", required=True)
    ap.add_argument("--port", type=int, default=8899)
    a = ap.parse_args()
    warm = Warm(a.session)
    serve(warm, a.port)


if __name__ == "__main__":
    main()
