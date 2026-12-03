#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
MODEL=".voice/teto-model/KasaneTeto.pth"
INDEX=".voice/teto-model/KasaneTeto.index"
if [[ ! -f "$MODEL" ]]; then
  echo "Missing $MODEL" >&2
  exit 1
fi
# Keep the CPU/RAM footprint modest: this shares a 16 GB laptop with the app,
# browser and desktop, and 8 torch threads can trigger page-allocation stalls.
exec env OMP_NUM_THREADS=4 MKL_NUM_THREADS=4 \
  .voice/venv/bin/python scripts/rvc_server.py \
  --model "$MODEL" \
  --index "$INDEX" \
  --host 127.0.0.1 --port 5052 --method pm --threads 4
