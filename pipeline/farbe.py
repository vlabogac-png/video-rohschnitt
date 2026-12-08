"""Automatische Farboptimierung: misst ein Video an einigen Standbildern und berechnet eine sanfte Korrektur
(Weißabgleich, Helligkeit, Kontrast, Sättigung) – ein fester Wert für das ganze Video.

Usage: python farbe.py <projektordner>   → schreibt farbe.json {stats, korrektur, ffmpeg}
Angewendet wird die Korrektur nur, wenn im Schnittplan color.auto an ist (Schalter auf der Schnitt-Seite).
"""
import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np

BILDER, BREITE, HOEHE = 8, 90, 160
ZIEL_LUMA, LUMA_OK = 0.45, (0.32, 0.62)
# Natürlicher Bereich für Rot/Grün und Blau/Grün: warme Innenräume und Haut sind normal (r > g > b).
# Nur was darüber hinausgeht, gilt als Farbstich – ein Grauwelt-Abgleich würde Haut bläulich machen.
BAND_RG, BAND_BG = (0.98, 1.22), (0.78, 1.02)
SCHUB = 1.05  # leichter Grund-Schub für Kontrast und Sättigung
DAEMPFUNG_WB, DAEMPFUNG_GAMMA = 0.6, 0.5
GRENZEN = {"wb": (0.9, 1.1), "gamma": (0.85, 1.2), "kontrast": 1.1, "saettigung": 1.1}
NEUTRAL = {"r": 1.0, "g": 1.0, "b": 1.0, "gamma": 1.0, "kontrast": 1.0, "saettigung": 1.0}


def measure(frames):
    """Mittelwerte über alle Bilder (Werte 0..1). Weißabgleich nur über Mitteltöne, damit Lichter/Schatten nicht stören."""
    px = np.concatenate([f.reshape(-1, 3) for f in frames])
    luma = px @ np.array([0.2126, 0.7152, 0.0722])
    mid = px[(luma > 0.08) & (luma < 0.92)]
    mid = mid if len(mid) else px
    r, g, b = (float(x) for x in mid.mean(axis=0))
    return {"r": r, "g": g, "b": b, "luma": float(luma.mean()), "kontrast": float(luma.std()),
            "saettigung": float((px.max(axis=1) - px.min(axis=1)).mean())}


def _clamp(x, lo, hi):
    return min(hi, max(lo, x))


def correction(stats):
    """Sanfte, begrenzte Korrektur – lieber zu wenig als zu viel (Hauttöne dürfen nie unnatürlich werden)."""
    k = dict(NEUTRAL)
    g = max(stats["g"], 1e-6)
    for c, band in (("r", BAND_RG), ("b", BAND_BG)):
        verh = stats[c] / g
        gain = 1 + DAEMPFUNG_WB * (_clamp(verh, *band) / verh - 1)
        if abs(gain - 1) >= 0.02:
            k[c] = round(_clamp(gain, *GRENZEN["wb"]), 3)
    luma = _clamp(stats["luma"], 0.02, 0.98)
    if not LUMA_OK[0] <= luma <= LUMA_OK[1]:
        gamma = 1 + DAEMPFUNG_GAMMA * (math.log(luma) / math.log(ZIEL_LUMA) - 1)
        k["gamma"] = round(_clamp(gamma, *GRENZEN["gamma"]), 3)
    k["kontrast"] = round(min(GRENZEN["kontrast"], SCHUB + max(0.0, 0.18 - stats["kontrast"]) * 0.5), 3)
    k["saettigung"] = round(min(GRENZEN["saettigung"], SCHUB + max(0.0, 0.2 - stats["saettigung"]) * 0.5), 3)
    return k


def ffmpeg_filter(k):
    if k == NEUTRAL:
        return "null"
    return (f"colorchannelmixer=rr={k['r']:.3f}:gg={k['g']:.3f}:bb={k['b']:.3f},"
            f"eq=gamma={k['gamma']:.3f}:contrast={k['kontrast']:.3f}:saturation={k['saettigung']:.3f}")


def frames_from(proj):
    """Einige Standbilder aus den behaltenen Teilen der Arbeitskopie (ohne Schnitt-Reste wie leere Anfänge)."""
    from render_cut import keep_ranges
    plan = json.loads((proj / "schnitt.json").read_text())
    keep = keep_ranges(plan["duration"], plan["cuts"]) or [(0.0, plan["duration"])]
    total = sum(b - a for a, b in keep)
    frames = []
    for i in range(BILDER):
        pos, t = total * (i + 0.5) / BILDER, None
        for a, b in keep:
            if pos <= b - a:
                t = a + pos
                break
            pos -= b - a
        raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", str(proj / "proxy.mp4"), "-frames:v", "1",
                              "-vf", f"scale={BREITE}:{HOEHE}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                             capture_output=True, check=True).stdout
        if len(raw) == BREITE * HOEHE * 3:
            frames.append(np.frombuffer(raw, dtype=np.uint8).reshape(HOEHE, BREITE, 3) / 255.0)
    return frames


def main():
    proj = Path(sys.argv[1])
    stats = measure(frames_from(proj))
    k = correction(stats)
    out = {"stats": {x: round(v, 4) for x, v in stats.items()}, "korrektur": k, "ffmpeg": ffmpeg_filter(k)}
    (proj / "farbe.json").write_text(json.dumps(out, indent=1))
    print(f"{proj.name}: {out['ffmpeg']}")


if __name__ == "__main__":
    main()
