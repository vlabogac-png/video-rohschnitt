"""Bereitet eine SFX-Bibliothek für den Schnitt vor.

Usage: .venv/bin/python prepare_sfx.py <quellordner> <zielordner>
- schneidet Stille am Anfang/Ende ab (Schwelle -45 dBFS, 5 ms Vorlauf)
- normalisiert auf einheitliche Lautheit (-16 LUFS, kurze Sounds per Peak auf -3 dBFS), True Peak <= -1 dBTP
- schreibt 48 kHz Stereo-WAVs mit gleicher Ordnerstruktur und sfx_katalog.json
  (Dauer, Kategorie, hit = Zeitpunkt des lautesten Moments relativ zum Dateianfang)
Die Originale werden nicht verändert.
"""
import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np

SR = 48000
GATE_DB = -45
TARGET_LUFS = -16
SHORT_TARGET_PEAK_DB = -3
SPLIT_DB = -35        # Schwelle, um mehrere Sounds in einer Datei zu trennen
SPLIT_GAP = 0.25      # Mindestpause zwischen zwei Sounds (s)
NO_SPLIT = ("Riser", "Typing")  # bewusst durchgehende Sounds nie zerlegen


def decode(path):
    raw = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(path), "-ac", "2", "-ar", str(SR),
                          "-f", "f32le", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2)


def integrated_lufs(path):
    log = subprocess.run(["ffmpeg", "-nostdin", "-nostats", "-i", str(path), "-af", "ebur128", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    m = re.findall(r"I:\s+(-?[\d.]+) LUFS", log)
    return float(m[-1]) if m else None


def regions(env, thresh_db=SPLIT_DB, min_gap=SPLIT_GAP, min_len=0.05):
    """Zusammenhängende Bereiche über der Schwelle; Lücken < min_gap werden überbrückt."""
    loud = env > 10 ** (thresh_db / 20)
    idx = np.where(loud)[0]
    if not len(idx):
        return []
    out, s, prev = [], idx[0], idx[0]
    for i in idx[1:]:
        if i - prev > min_gap * SR:
            out.append((s, prev))
            s = i
        prev = i
    out.append((s, prev))
    return [(a, b) for a, b in out if (b - a) / SR >= min_len]


def pieces(f, audio, env):
    """Zerlegt Sammel-Dateien (mehrere Sounds mit Pausen) in einzelne Varianten."""
    if not any(k in f.parent.name for k in NO_SPLIT):
        regs = regions(env)
        if len(regs) > 1:
            # Rauschen/Vorspann deutlich leiser als der lauteste Teil ignorieren
            peaks = [env[a:b + 1].max() for a, b in regs]
            regs = [r for r, p in zip(regs, peaks) if p > max(peaks) * 10 ** (-18 / 20)]
        if len(regs) > 1:
            for n, (a, b) in enumerate(regs, 1):
                pad_a, pad_b = int(0.2 * SR), int(0.25 * SR)  # leise Ein-/Ausklänge mitnehmen
                yield f"{f.stem}_{n}", max(0, a - pad_a), min(len(audio), b + pad_b)
            return
        if len(regs) == 1:
            a, b = regs[0]
            yield f.stem, max(0, a - int(0.2 * SR)), len(audio)
            return
    yield f.stem, 0, len(audio)


def main():
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    catalog = []
    for f in sorted(src.rglob("*")):
        if f.suffix.lower() not in {".mp3", ".wav", ".m4a", ".aif", ".aiff", ".flac"}:
            continue
        full = decode(f)
        full_env = np.abs(full).max(axis=1)
        for stem, p0, p1 in pieces(f, full, full_env):
            process(f, stem, full[p0:p1], full_env[p0:p1], p0, src, dst, catalog)
    (dst / "sfx_katalog.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=1))
    print(f"{len(catalog)} Sounds -> {dst / 'sfx_katalog.json'}")


def process(f, stem, audio, env, offset, src, dst, catalog):
    if True:
        loud = np.where(env > 10 ** (GATE_DB / 20))[0]
        if not len(loud):
            print(f"übersprungen (still): {f}")
            return
        start = max(0, loud[0] - int(0.005 * SR))
        end = min(len(audio), loud[-1] + int(0.05 * SR))
        trimmed = audio[start:end]

        out = dst / f.relative_to(src).parent / f"{stem}.wav"
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(".tmp.wav")
        subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "2",
                        "-i", "-", str(tmp)], input=trimmed.tobytes(), check=True)

        dur = len(trimmed) / SR
        lufs = integrated_lufs(tmp) if dur >= 0.4 else None
        if lufs is not None and lufs > -70:
            gain = TARGET_LUFS - lufs
        else:
            gain = SHORT_TARGET_PEAK_DB - 20 * np.log10(np.abs(trimmed).max())
        subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(tmp), "-af",
                        f"volume={gain:.2f}dB,alimiter=limit=0.89:level=false", "-ar", str(SR),
                        "-c:a", "pcm_s16le", str(out)], check=True)
        tmp.unlink()

        # Treffpunkt: lautester 10-ms-Block (bei Risern = Höhepunkt am Ende)
        block = int(0.01 * SR)
        n = len(env[start:end]) // block
        energy = env[start:start + n * block].reshape(n, block).max(axis=1) if n else np.array([0])
        catalog.append({
            "file": str(out.relative_to(dst)),
            "kategorie": re.sub(r"^\d+\s*", "", f.parent.name),
            "name": stem,
            "dauer": round(dur, 3),
            "hit": round(int(energy.argmax()) * 0.01, 3),
            "ausschnitt_im_original": round((offset + start) / SR, 3),
            "gain_db": round(float(gain), 1),
            "original": str(f),
        })
        print(f"{out.relative_to(dst)}: {dur:.2f}s, hit {catalog[-1]['hit']}s, "
              f"ab {(offset + start) / SR:.2f}s im Original, {gain:+.1f} dB")


if __name__ == "__main__":
    main()
