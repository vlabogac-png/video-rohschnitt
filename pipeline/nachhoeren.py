"""Einen Bereich gezielt neu transkribieren – findet Wiederholungen, die das Gesamt-Transkript verschluckt hat.

Usage: python nachhoeren.py <projektordner> <von> <bis> [<von> <bis> …]   (Sekunden, Originalzeit)
Druckt je Bereich die neu erkannten Wörter mit Zeiten.
"""
import sys
from pathlib import Path

from verdacht import fmt, retranscribe


def main():
    proj, nums = Path(sys.argv[1]), [float(x) for x in sys.argv[2:]]
    spans = [{"start": a, "end": b, "art": "nachhören", "wort": ""} for a, b in zip(nums[::2], nums[1::2])]
    for s in retranscribe(proj, spans, rand=0.0):
        print(f"[{fmt(s['start'])}–{fmt(s['end'])}] „{s['text']}“")
        print("   " + " | ".join(f"{w['start']:.2f} {w['w']}" for w in s["words"]))


if __name__ == "__main__":
    main()
