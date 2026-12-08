"""Maßstab: Claudes Vorschlag (schnitt_claude.json) gegen Vladiks fertige Korrektur (schnitt.json).

Usage: python bewerten.py [projekt …]
Ohne Argumente: alle Projekte mit reviewDone und schnitt_claude.json.

Gerechnet wird im 10-ms-Raster. Erkennung = aktive Schnitte mit Grund badtake|filler|unklar|manual.
„Übersehen“ = Vladik hat als Erkennung geschnitten, Claude hat dort gar nichts geschnitten;
„zu viel“ = Claude hat als Erkennung geschnitten, Vladik hat dort gar nichts geschnitten.
(So zählt es nicht als Fehler, wenn nur der Grund wechselt, z. B. ein Bad Take in eine Pause verlängert wird.)
"""
import json
import statistics
import sys
from pathlib import Path

import numpy as np

STEP, MIN_STELLE, RAND = 0.01, 0.15, 0.01
DETECT = {"badtake", "filler", "unklar", "manual"}
PROJEKTE = Path.home() / "Claude/video/projekte"


def mask(plan, reasons=None):
    m = np.zeros(int(round(plan["duration"] / STEP)) + 1, dtype=bool)
    for c in plan["cuts"]:
        if c.get("active", True) and (reasons is None or c["reason"] in reasons):
            m[int(round(c["start"] / STEP)):int(round(c["end"] / STEP))] = True
    return m


def stellen(m):
    """Anzahl zusammenhängender Abweichungen von mindestens MIN_STELLE."""
    edges = np.diff(np.concatenate([[0], m.astype(int), [0]]))
    starts, ends = np.flatnonzero(edges == 1), np.flatnonzero(edges == -1)
    return int(sum(1 for a, b in zip(starts, ends) if (b - a) * STEP >= MIN_STELLE - 1e-9))


def kanten_ms(gold, claude):
    dur = gold["duration"]
    det = lambda p: [c for c in p["cuts"] if c.get("active", True) and c["reason"] in DETECT]
    diffs = []
    for g in det(gold):
        overl = [(min(g["end"], c["end"]) - max(g["start"], c["start"]), c) for c in det(claude)]
        overl = [x for x in overl if x[0] > 0]
        if not overl:
            continue
        c = max(overl, key=lambda x: x[0])[1]
        if g["start"] > RAND and c["start"] > RAND:
            diffs.append(abs(g["start"] - c["start"]) * 1000)
        if g["end"] < dur - RAND and c["end"] < dur - RAND:
            diffs.append(abs(g["end"] - c["end"]) * 1000)
    return int(round(statistics.median(diffs))) if diffs else None


def compare(gold, claude):
    n = min(len(mask(gold)), len(mask(claude)))
    g_det, c_det = mask(gold, DETECT)[:n], mask(claude, DETECT)[:n]
    g_all, c_all = mask(gold)[:n], mask(claude)[:n]
    g_p, c_p = mask(gold, {"pause"})[:n], mask(claude, {"pause"})[:n]
    s = lambda m: round(float(m.sum()) * STEP, 2)
    return {"gefunden_s": s(g_det & c_all), "uebersehen_s": s(g_det & ~c_all), "zuviel_s": s(c_det & ~g_all),
            "uebersehen_stellen": stellen(g_det & ~c_all), "zuviel_stellen": stellen(c_det & ~g_all),
            "kanten_ms_median": kanten_ms(gold, claude),
            "pausen_uebersehen_s": s(g_p & ~c_all), "pausen_zuviel_s": s(c_p & ~g_all)}


def main():
    names = sys.argv[1:] or sorted(p.name for p in PROJEKTE.iterdir()
                                   if (p / "schnitt_claude.json").exists() and (p / "schnitt.json").exists()
                                   and json.loads((p / "schnitt.json").read_text()).get("reviewDone"))
    if not names:
        print("Noch kein fertig korrigiertes Video mit Claude-Vorschlag.")
        return
    head = f"{'Video':<12}{'gefunden':>10}{'übersehen':>16}{'zu viel':>16}{'Kanten':>9}{'Pausen ü/z':>14}"
    print(head + "\n" + "-" * len(head))
    tot = {"gefunden_s": 0, "uebersehen_s": 0, "zuviel_s": 0, "uebersehen_stellen": 0, "zuviel_stellen": 0,
           "pausen_uebersehen_s": 0, "pausen_zuviel_s": 0}
    kanten = []
    for name in names:
        d = PROJEKTE / name
        r = compare(json.loads((d / "schnitt.json").read_text()), json.loads((d / "schnitt_claude.json").read_text()))
        for k in tot:
            tot[k] += r[k]
        if r["kanten_ms_median"] is not None:
            kanten.append(r["kanten_ms_median"])
        print(zeile(name, r))
    if len(names) > 1:
        tot["kanten_ms_median"] = int(statistics.median(kanten)) if kanten else None
        print("-" * len(head) + "\n" + zeile("Summe", tot))


def zeile(name, r):
    k = f"{r['kanten_ms_median']} ms" if r["kanten_ms_median"] is not None else "–"
    return (f"{name:<12}{r['gefunden_s']:>9.1f}s{r['uebersehen_s']:>8.1f}s ({r['uebersehen_stellen']:>2}×)"
            f"{r['zuviel_s']:>8.1f}s ({r['zuviel_stellen']:>2}×){k:>9}{r['pausen_uebersehen_s']:>7.1f}/{r['pausen_zuviel_s']:.1f}s")


if __name__ == "__main__":
    main()
