#!/usr/bin/env python3
"""End-to-end verification test for AURA's local WebSocket & HTTP bridge."""

import base64
import json
import os
import socket
import struct
import subprocess
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BIN = os.path.join(ROOT, "AURA.app", "Contents", "MacOS", "AURA")


def ws_send_text(sock, text):
    data = text.encode("utf-8")
    mask = os.urandom(4)
    header = bytearray([0x81])
    n = len(data)
    if n < 126:
        header.append(0x80 | n)
    elif n < 65536:
        header.append(0x80 | 126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(0x80 | 127)
        header.extend(struct.pack("!Q", n))
    header.extend(mask)
    masked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
    sock.sendall(bytes(header) + masked)


def main():
    if not os.path.exists(BIN):
        print(f"ERROR: Binary not found at {BIN}. Run ./scripts/build_app.sh first.")
        sys.exit(1)

    app = subprocess.Popen([BIN, "--windowed"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        time.sleep(1.8)

        # 1. Health endpoint
        with urllib.request.urlopen("http://127.0.0.1:26543/api/health", timeout=4) as r:
            health = json.loads(r.read().decode())
        assert health["app"] == "AURA" and health["wsPort"] == 26542
        print("✓ /api/health OK:", health)

        # 2. HTTP 206 Range streaming
        req = urllib.request.Request(
            "http://127.0.0.1:26543/ui/fonts/Antonio-Variable.ttf",
            headers={"Range": "bytes=0-1023"},
        )
        with urllib.request.urlopen(req, timeout=4) as r:
            assert r.status == 206 and len(r.read()) == 1024
        print("✓ HTTP 206 Range streaming OK")

        # 3. WebSocket RFC 6455 handshake + command push
        s = socket.create_connection(("127.0.0.1", 26542), timeout=4)
        key = base64.b64encode(os.urandom(16)).decode()
        hs = (
            "GET / HTTP/1.1\r\n"
            "Host: 127.0.0.1:26542\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            "Origin: chrome-extension://aura-test\r\n\r\n"
        )
        s.sendall(hs.encode())
        resp = s.recv(4096)
        assert b"101 Switching Protocols" in resp
        print("✓ WebSocket 101 handshake OK")

        ws_send_text(s, json.dumps({
            "type": "state",
            "version": "3.0.0",
            "title": "Instant Crush",
            "artist": "Daft Punk",
            "album": "Random Access Memories",
            "currentTime": 42.0,
            "duration": 337.0,
            "isPlaying": True,
            "volume": 0.8,
            "queue": []
        }))
        time.sleep(1.0)

        # 4. HTTP fallback state endpoint
        post_req = urllib.request.Request(
            "http://127.0.0.1:26543/api/state",
            data=json.dumps({"type": "heartbeat", "version": "3.0.0", "hasMusicTab": True}).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(post_req, timeout=4) as r:
            body = json.loads(r.read().decode())
        assert body["ok"] is True
        print("✓ POST /api/state HTTP fallback OK")

        s.close()
        print("ALL BRIDGE TESTS PASSED")
    finally:
        app.terminate()
        try:
            app.wait(timeout=3)
        except subprocess.TimeoutExpired:
            app.kill()


if __name__ == "__main__":
    main()
