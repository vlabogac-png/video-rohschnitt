"""Zeigt Wörter mit Zeitstempeln. Usage: python words.py <projektordner> [von] [bis] [variante=filler]"""
import json, sys
from pathlib import Path
p = Path(sys.argv[1]); a = float(sys.argv[2]) if len(sys.argv) > 2 else 0; b = float(sys.argv[3]) if len(sys.argv) > 3 else 1e9
v = sys.argv[4] if len(sys.argv) > 4 else "filler"
for w in json.loads((p / f"transcript_{v}.json").read_text())["words"]:
    if a <= w["start"] <= b: print(f'{w["start"]:7.2f}-{w["end"]:7.2f} {w["w"]}', end=" | ")
print()
