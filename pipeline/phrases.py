"""Transkript in Sprech-Abschnitten (getrennt an Pausen > 0,45 s). Usage: python phrases.py <projektordner> [variante=filler]"""
import json
import sys
from pathlib import Path

p = Path(sys.argv[1])
v = sys.argv[2] if len(sys.argv) > 2 else "filler"
words = json.loads((p / f"transcript_{v}.json").read_text())["words"]
line, st, prev = [], None, None
for w in words:
    if prev and w["start"] - prev["end"] > 0.45:
        print(f'[{st:7.2f}-{prev["end"]:7.2f}] ' + " ".join(line))
        line, st = [], None
    if st is None:
        st = w["start"]
    line.append(w["w"])
    prev = w
if line:
    print(f'[{st:7.2f}-{prev["end"]:7.2f}] ' + " ".join(line))
