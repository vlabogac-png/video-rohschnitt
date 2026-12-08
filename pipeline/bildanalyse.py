"""Bildanalyse für die Einblendungs-Stufe: Bewegung im Video und Lage des Gesichts.

Usage: python bildanalyse.py <projektordner>   → schreibt bildanalyse.json {bewegung: [Originalzeiten], gesicht: {x,y,w,h,quelle}}
- Bewegung zählt für die 2-Sekunden-Regel als Veränderung (z. B. eine deutliche Geste).
- Das Gesicht (Apple Vision, tools/gesicht.swift) dürfen Grafiken nie verdecken; Koordinaten in 1080×1920.
"""
import json
import statistics
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

FPS, BREITE, HOEHE = 10.0, 96, 170
PIXEL_SCHWELLE = 0.08   # ab dieser Helligkeitsänderung gilt ein Pixel als „verändert“ (Rauschen bleibt darunter)
# Anteil veränderter Pixel, ab dem ein Bild als „deutliche Bewegung“ zählt. Geeicht an IMG_0721 (16.10.): im behaltenen
# Teil ändern sich im Median 5 % der Pixel pro 0,1 s (Hände/Mikro bewegen sich beim Sprechen fast immer), 90 %-Wert 16 %.
# Bei 2 % zählte fast jedes Bild (nur 1 Lücke > 2 s übrig), bei 8 % zählen 68 deutliche Gesten und 9 von 15 Lücken bleiben.
SCHWELLE = 0.08
MIN_ABSTAND = 0.5
SWIFT = str(Path(__file__).resolve().parent.parent / "tools/gesicht.swift")
FALLBACK = {"x": 300, "y": 250, "w": 480, "h": 600}  # typische Lage oben-mitte bei Talking-Heads


def aenderungsanteile(frames):
    """Pro Bild (ab dem zweiten) der Anteil der Pixel, die sich deutlich gegenüber dem Vorbild ändern."""
    f = np.asarray(frames, dtype=np.float32)
    return (np.abs(np.diff(f, axis=0)) > PIXEL_SCHWELLE).mean(axis=(1, 2))


def zeiten_aus_anteilen(anteile, fps, schwelle=SCHWELLE, start=0.0):
    zeiten, letzte = [], -1e9
    for i, a in enumerate(anteile):
        t = start + (i + 1) / fps
        if a > schwelle and t - letzte >= MIN_ABSTAND - 1e-9:
            zeiten.append(round(t, 2))
            letzte = t
    return zeiten


def bewegungs_zeiten(frames, fps, schwelle=SCHWELLE):
    return zeiten_aus_anteilen(aenderungsanteile(frames), fps, schwelle)


def bewegung_datei(pfad, start=0.0, dauer=None):
    """Bewegungszeitpunkte einer Videodatei (Graustufen 96×170 bei 10 fps), Bild für Bild gelesen – wenig Speicher."""
    cmd = ["ffmpeg", "-v", "error", "-hwaccel", "videotoolbox", "-ss", f"{start:.3f}", "-i", str(pfad)]
    if dauer:
        cmd += ["-t", f"{dauer:.3f}"]
    cmd += ["-vf", f"fps={FPS},scale={BREITE}:{HOEHE}", "-f", "rawvideo", "-pix_fmt", "gray", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stdin=subprocess.DEVNULL)
    groesse, vorher, anteile = BREITE * HOEHE, None, []
    while True:
        roh = proc.stdout.read(groesse)
        if len(roh) < groesse:
            break
        bild = np.frombuffer(roh, dtype=np.uint8).astype(np.float32) / 255
        if vorher is not None:
            anteile.append(float((np.abs(bild - vorher) > PIXEL_SCHWELLE).mean()))
        vorher = bild
    proc.wait()
    return zeiten_aus_anteilen(anteile, FPS, start=start)


def box_aus_vision(boxen):
    """Vision-Boxen (normiert, Ursprung unten links, Augenbrauen bis Kinn) → Gesichts-Box in 1080×1920.
    Median gegen Ausreißer; oben 60 % der Höhe für Haare, unten 10 % für das Kinn dazu."""
    x, y, w, h = (statistics.median(b[i] for b in boxen) for i in range(4))
    oben = max(0.0, (1 - y - h) - 0.6 * h)
    unten = (1 - y) + 0.1 * h
    return {"x": round(x * 1080), "y": round(oben * 1920), "w": round(w * 1080), "h": round((unten - oben) * 1920),
            "quelle": "vision"}


def stichproben(proj, n=8):
    """Zeitpunkte für Standbilder – nur aus den behaltenen Teilen (geschnittene Stellen zeigen oft Vorbereitung)."""
    from render_cut import keep_ranges
    plan = json.loads((Path(proj) / "schnitt.json").read_text())
    keep = keep_ranges(plan["duration"], plan["cuts"]) or [(0.0, plan["duration"])]
    gesamt, zeiten = sum(b - a for a, b in keep), []
    for i in range(n):
        pos = gesamt * (i + 0.5) / n
        for a, b in keep:
            if pos <= b - a:
                zeiten.append(a + pos)
                break
            pos -= b - a
    return zeiten


def gesicht(proj, swift=SWIFT):
    """Gesichts-Box in 1080×1920 aus Standbildern der behaltenen Teile; ohne Vision/Proxy/Gesicht der Fallback."""
    proxy = Path(proj) / "proxy.mp4"
    try:
        with tempfile.TemporaryDirectory() as tmp:
            bilder = []
            for i, t in enumerate(stichproben(proj)):
                ziel = Path(tmp) / f"{i}.jpg"
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", str(proxy),
                                "-frames:v", "1", "-update", "1", str(ziel)], check=True, stdin=subprocess.DEVNULL)
                bilder.append(str(ziel))
            out = subprocess.run(["swift", swift, *bilder], capture_output=True, text=True, check=True,
                                 stdin=subprocess.DEVNULL, timeout=180).stdout
        boxen = json.loads(out)
        if not boxen:
            raise ValueError("kein Gesicht gefunden")
        return box_aus_vision(boxen)
    except Exception:  # noqa: BLE001 – ohne Vision, Proxy, Schnittplan oder Gesicht gilt die typische Lage
        return {**FALLBACK, "quelle": "fallback"}


def main():
    proj = Path(sys.argv[1])
    out = {"bewegung": bewegung_datei(proj / "proxy.mp4"), "gesicht": gesicht(proj)}
    (proj / "bildanalyse.json").write_text(json.dumps(out))
    print(f"{proj.name}: {len(out['bewegung'])} Bewegungen, Gesicht {out['gesicht']}")


if __name__ == "__main__":
    main()
