#!/usr/bin/env python3
"""
BOX DRAFT — Local / LAN Host + Live Viewer Server
Zero dependencies (uses Python standard library only).

Host URL   : http://<ip>:4173/         (Full controls + live broadcast)
Viewer URL : http://<ip>:4173/viewer   (Read-only live animated stream)
"""

import json
import mimetypes
import os
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

HOST = "0.0.0.0"
PORT = int(os.environ.get("PORT", "4173"))
ROOT_DIR = os.path.dirname(os.path.abspath(__file__))


def get_lan_ip() -> str:
    """Detect the machine's primary LAN IPv4 address."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
    except OSError:
        pass
    try:
        hostname_ip = socket.gethostbyname(socket.gethostname())
        if hostname_ip and not hostname_ip.startswith("127."):
            return hostname_ip
    except OSError:
        pass
    return "127.0.0.1"


LAN_IP = get_lan_ip()
LAN_HOST_URL = f"http://{LAN_IP}:{PORT}"
LAN_VIEWER_URL = f"http://{LAN_IP}:{PORT}/viewer"

STATIC_FILES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/viewer": "index.html",
    "/watch": "index.html",
    "/styles.css": "styles.css",
    "/app.js": "app.js",
}

# Thread-safe live broadcast state
_state_lock = threading.Lock()
_state_cond = threading.Condition(_state_lock)
_latest_payload = {
    "version": 0,
    "updatedAt": time.time(),
    "state": None,
    "fx": None,
}


class DraftHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path

        if path == "/api/info":
            self._send_json(200, {
                "hostUrl": f"http://127.0.0.1:{PORT}",
                "viewerUrl": f"http://127.0.0.1:{PORT}/viewer",
                "lanHostUrl": LAN_HOST_URL,
                "lanViewerUrl": LAN_VIEWER_URL,
            })
            return

        if path == "/api/state":
            with _state_lock:
                snapshot = dict(_latest_payload)
            self._send_json(200, snapshot)
            return

        if path == "/api/stream":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()

            last_version = -1
            try:
                while True:
                    with _state_cond:
                        if _latest_payload["version"] == last_version:
                            _state_cond.wait(timeout=15.0)
                        snapshot = dict(_latest_payload)

                    if snapshot["version"] != last_version:
                        last_version = snapshot["version"]
                        data = json.dumps(snapshot)
                        self.wfile.write(f"data: {data}\n\n".encode("utf-8"))
                        self.wfile.flush()
                    else:
                        # Heartbeat comment to keep connection alive
                        self.wfile.write(b": ping\n\n")
                        self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                return

        rel = STATIC_FILES.get(path)
        if rel:
            full_path = os.path.join(ROOT_DIR, rel)
            if os.path.isfile(full_path):
                mime, _ = mimetypes.guess_type(full_path)
                with open(full_path, "rb") as f:
                    data = f.read()
                self.send_response(200)
                self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                self.send_header("Pragma", "no-cache")
                self.send_header("Expires", "0")
                self.end_headers()
                self.wfile.write(data)
                return

        self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        if path != "/api/state":
            self._send_json(404, {"error": "Not found"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(min(length, 512_000))
            body = json.loads(raw.decode("utf-8")) if raw else {}
        except Exception:
            self._send_json(400, {"error": "Invalid JSON"})
            return

        if not isinstance(body, dict) or "state" not in body:
            self._send_json(400, {"error": "Missing 'state'"})
            return

        with _state_cond:
            _latest_payload["version"] += 1
            _latest_payload["updatedAt"] = time.time()
            _latest_payload["state"] = body["state"]
            _latest_payload["fx"] = body.get("fx")
            ver = _latest_payload["version"]
            _state_cond.notify_all()

        self._send_json(200, {"ok": True, "version": ver})


def main():
    server = ThreadingHTTPServer((HOST, PORT), DraftHandler)
    print("=" * 60)
    print("  BOX DRAFT ARENA IS RUNNING!")
    print("=" * 60)
    print(f"  Host Local URL     : http://127.0.0.1:{PORT}")
    print(f"  Host Network URL   : {LAN_HOST_URL}")
    print(f"  Viewer Local URL   : http://127.0.0.1:{PORT}/viewer")
    print(f"  Viewer Network URL : {LAN_VIEWER_URL}")
    print("=" * 60)
    print("  Host runs the draft. Viewers watch live in real time!")
    print("  Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        server.server_close()


if __name__ == "__main__":
    main()
