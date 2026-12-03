#!/usr/bin/env python3
"""Tiny localhost RVC conversion server for Teto Study Buddy.

Run with the RVC venv:
  .voice/venv/bin/python scripts/rvc_server.py \
    --model .voice/teto-model/KasaneTeto.pth \
    --index .voice/teto-model/KasaneTeto.index

POST /convert {"audio_data": "<base64 wav>"} -> audio/wav
GET  /health -> JSON
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import torch
from rvc_python.infer import RVCInference

MAX_BODY = 12 * 1024 * 1024
LOCK = threading.Lock()
MODEL = None
MODEL_NAME = ""
METHOD = "pm"
STARTED = time.time()


def convert(audio: bytes) -> bytes:
    if not audio:
        raise ValueError("empty audio")
    with LOCK:
        with tempfile.TemporaryDirectory(prefix="teto-rvc-") as tmp:
            src = os.path.join(tmp, "in.wav")
            dst = os.path.join(tmp, "out.wav")
            with open(src, "wb") as fh:
                fh.write(audio)
            MODEL.infer_file(src, dst)
            with open(dst, "rb") as fh:
                return fh.read()


class Handler(BaseHTTPRequestHandler):
    server_version = "TetoRVC/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("[rvc] " + (fmt % args) + "\n")

    def _json(self, status: int, value: dict):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.split("?")[0] == "/health":
            self._json(200, {
                "ok": MODEL is not None,
                "model": MODEL_NAME,
                "method": METHOD,
                "uptime": round(time.time() - STARTED, 1),
            })
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        if self.path.split("?")[0] != "/convert":
            self._json(404, {"error": "not found"})
            return
        try:
            length = int(self.headers.get("content-length", "0"))
            if length <= 0 or length > MAX_BODY:
                raise ValueError("invalid body size")
            raw = self.rfile.read(length)
            payload = json.loads(raw.decode("utf-8"))
            audio = base64.b64decode(str(payload.get("audio_data", "")), validate=False)
            out = convert(audio)
            self.send_response(200)
            self.send_header("content-type", "audio/wav")
            self.send_header("content-length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
        except Exception as exc:  # keep the protocol honest
            self._json(400, {"error": str(exc)})


def main():
    global MODEL, MODEL_NAME, METHOD
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--index", default="")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=5052)
    parser.add_argument("--method", default="pm", choices=["pm", "harvest", "rmvpe", "crepe"])
    parser.add_argument("--threads", type=int, default=8)
    args = parser.parse_args()

    torch.set_num_threads(max(1, args.threads))
    METHOD = args.method
    print(f"[rvc] loading {args.model}", flush=True)
    MODEL = RVCInference(
        models_dir=os.path.dirname(os.path.dirname(args.model)),
        device="cpu",
        model_path=args.model,
        index_path=args.index,
    )
    MODEL.set_params(f0method=METHOD, index_rate=0.5, protect=0.33, rms_mix_rate=0.25)

    # First inference lazily loads HuBERT/f0 modules and costs several times a
    # warm pass. Pay that once at startup instead of on the learner's first
    # sentence.
    try:
        import io
        import math
        import struct
        import wave
        print("[rvc] warming up", flush=True)
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(16000)
            wav.writeframes(b"".join(
                struct.pack("<h", int(900 * math.sin(2 * math.pi * 220 * i / 16000)))
                for i in range(8000)
            ))
        convert(buffer.getvalue())
        print("[rvc] warmup complete", flush=True)
    except Exception as exc:  # warmup is best effort; never block the server
        print(f"[rvc] warmup failed: {exc}", flush=True)

    MODEL_NAME = os.path.basename(args.model)
    print(f"[rvc] ready on http://{args.host}:{args.port} method={METHOD}", flush=True)
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
