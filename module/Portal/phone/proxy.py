#!/usr/bin/env python3
"""phone-mic relay — a localhost reverse proxy, so the phone's own browser will allow the microphone.

Why this exists
---------------
Chrome only hands a page the microphone in a "secure context": https, or **localhost**. The portal lives at
http://192.168.1.123:8888, which is neither, so getUserMedia is refused before any prompt appears — no flag, no wrapper
and no WebView changes that, because the wall is the origin and a WebView is the web platform.

The exemption that does exist is localhost. So this runs a tiny reverse proxy ON THE PHONE, serving 127.0.0.1:8765 and
forwarding every byte to the portal on 123. Open http://127.0.0.1:8765 in the phone's browser: the origin the page sees
is localhost, which Chrome trusts, and the 🎙 button works — with no certificate, no flag, and no app to install beyond
Termux.

Run it (Termux):
    pkg install python
    curl -s http://192.168.1.123:8888/proxy.py | python -
    # then open http://127.0.0.1:8765 in Chrome

Stop it with Ctrl-C. It binds 127.0.0.1 only, so nothing else on the LAN can reach it.
"""
import argparse
import http.client
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers",
       "transfer-encoding", "upgrade"}

TARGET = {"host": "192.168.1.123", "port": 8888}
LISTEN = {"host": "127.0.0.1", "port": 8765}


class Relay(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _relay(self):
        body = None
        n = int(self.headers.get("content-length") or 0)
        if n:
            body = self.rfile.read(n)

        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP and k.lower() != "host"}
        headers["host"] = f"{TARGET['host']}:{TARGET['port']}"

        try:
            conn = http.client.HTTPConnection(TARGET["host"], TARGET["port"], timeout=300)
            conn.request(self.command, self.path, body=body, headers=headers)
            resp = conn.getresponse()
        except Exception as exc:                                    # the portal is down, or the LAN moved
            self.send_response(502)
            self.send_header("content-type", "text/plain")
            self.end_headers()
            self.wfile.write(f"relay could not reach the portal: {exc}\n".encode())
            return

        self.send_response(resp.status)
        for k, v in resp.getheaders():
            if k.lower() in HOP or k.lower() in ("content-length", "date", "server"):
                continue
            self.send_header(k, v)
        self.send_header("connection", "close")
        self.end_headers()

        try:
            while True:
                chunk = resp.read(8192)                             # streams: SSE and audio keep flowing
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            conn.close()

    do_GET = do_POST = do_PUT = do_DELETE = do_HEAD = do_OPTIONS = _relay

    def log_message(self, fmt, *args):
        pass


def main():
    ap = argparse.ArgumentParser(description="localhost relay to the Hydra portal")
    ap.add_argument("--to", default=f"{TARGET['host']}:{TARGET['port']}", help="portal host:port")
    ap.add_argument("--port", type=int, default=LISTEN["port"], help="localhost port to serve")
    a = ap.parse_args()
    host, _, port = a.to.partition(":")
    TARGET["host"], TARGET["port"] = host, int(port or 8888)

    srv = ThreadingHTTPServer((LISTEN["host"], a.port), Relay)
    srv.daemon_threads = True
    print(f"relay  http://127.0.0.1:{a.port}  ->  http://{TARGET['host']}:{TARGET['port']}", flush=True)
    print("open http://127.0.0.1:%d in the phone's browser — localhost is a secure origin, so the mic is allowed" % a.port, flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nrelay stopped", flush=True)


if __name__ == "__main__":
    main()
