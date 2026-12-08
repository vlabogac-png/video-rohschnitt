"""Findet Pausen: Silero VAD entscheidet, OB gesprochen wird; die Lautstärke entscheidet, wo genau\ndie Sprache anfängt/aufhört (Schnitt sobald der Pegel > 24 dB unter den Sprachpegel fällt).

Usage: python detect_silence.py <projektordner> [min_pause_s=0.15] [margin_s=0.03]
Schreibt silence.json: {"threshold_db", "pauses": [{"start", "end"}], "rms_db": [...] (10 ms Raster, für die Wellenform)}
Die Lautstärke (rms_db) wird nur noch für die Wellenform und das Einrasten von Schnittkanten genutzt.
"""
import json
import sys
import wave
from pathlib import Path

import numpy as np

HOP = 0.01  # 10 ms


def load_wav(path):
    with wave.open(str(path)) as f:
        sr = f.getframerate()
        data = np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16).astype(np.float32) / 32768
    return data, sr


def loud_pieces(seg, rms_db, noise_floor, min_pause, margin, reach=0.3, max_gap=0.08, drop_db=24, min_piece=0.06):
    """Sprechabschnitt (von VAD) per Lautstärke genau begrenzen: Schnitt sobald der Pegel mehr als
    `drop_db` unter den typischen Sprachpegel dieses Abschnitts fällt. Leise Stellen ≥ min_pause
    innerhalb des Abschnitts werden ebenfalls Pausen. Ergebnis: Liste (start, end) inkl. margin."""
    i0, i1 = int(seg["start"] / HOP), int(seg["end"] / HOP)
    inner = rms_db[i0:max(i1, i0 + 1)]
    level = float(np.percentile(inner, 80))
    th = max(level - drop_db, noise_floor + 6)
    lo, hi = max(0, i0 - int(reach / HOP)), min(len(rms_db), i1 + int(reach / HOP))
    loud = rms_db[lo:hi] > th
    # laute Frames außerhalb des VAD-Bereichs nur, wenn sie ohne größere Lücke daran anschließen
    idx = np.flatnonzero(loud)
    if len(idx) == 0:
        return []
    core = [k for k in idx if i0 <= lo + k <= i1] or list(idx)
    keep_from, keep_to = core[0], core[-1]
    g = int(max_gap / HOP)
    j, gap = keep_from - 1, 0
    while j >= 0 and gap <= g:  # rückwärts: leise Anlaute mitnehmen
        if loud[j]:
            keep_from, gap = j, 0
        else:
            gap += 1
        j -= 1
    j, gap = keep_to + 1, 0
    while j < len(loud) and gap <= g:  # vorwärts: nur solange es laut bleibt
        if loud[j]:
            keep_to, gap = j, 0
        else:
            gap += 1
        j += 1
    # innerhalb [keep_from, keep_to] an leisen Strecken ≥ min_pause teilen
    pieces, start, quiet = [], None, 0
    for j in range(keep_from, keep_to + 1):
        if loud[j]:
            if start is None:
                start = j
            elif quiet * HOP >= min_pause:
                pieces.append((start, last))
                start = j
            quiet, last = 0, j
        else:
            quiet += 1
    if start is not None:
        pieces.append((start, last))
    out = []
    for a, b in pieces:
        if (b - a + 1) * HOP < min_piece:
            continue  # Klick / Schmatzer
        out.append((max(0.0, (lo + a) * HOP - margin), (lo + b + 1) * HOP + margin))
    return out


def main():
    proj = Path(sys.argv[1])
    min_pause = float(sys.argv[2]) if len(sys.argv) > 2 else 0.15
    margin = float(sys.argv[3]) if len(sys.argv) > 3 else 0.03
    audio, sr = load_wav(proj / "audio16k.wav")
    hop = int(sr * HOP)
    n = len(audio) // hop
    frames = audio[: n * hop].reshape(n, hop)
    rms_db = 20 * np.log10(np.sqrt((frames ** 2).mean(axis=1)) + 1e-9)

    noise_floor = np.percentile(rms_db, 10)
    speech_level = np.percentile(rms_db, 90)
    threshold = noise_floor + 0.3 * (speech_level - noise_floor)  # nur noch für die Anzeige

    # Sprache vs. Nicht-Sprache per Silero VAD (neuronales Netz): Atmer, Klicks und Schmatzer
    # zählen als Pause, leise Wortanfänge („O-der“, „Du“) dagegen als Sprache.
    import torch
    from silero_vad import get_speech_timestamps, load_silero_vad
    torch.set_num_threads(4)
    speech = get_speech_timestamps(torch.from_numpy(audio), load_silero_vad(), sampling_rate=sr,
                                   threshold=0.5, min_speech_duration_ms=120,
                                   min_silence_duration_ms=int(min_pause * 1000),
                                   speech_pad_ms=0, return_seconds=True, time_resolution=3)
    duration = len(audio) / sr
    pieces = sorted(p for seg in speech for p in loud_pieces(seg, rms_db, noise_floor, min_pause, margin))
    pauses, pos = [], 0.0
    for a, b in pieces:
        if a - pos > 0.02:
            pauses.append({"start": round(pos, 3), "end": round(a, 3)})
        pos = max(pos, b)
    if duration - pos > 0.02:
        pauses.append({"start": round(pos, 3), "end": round(duration, 3)})

    out = {"threshold_db": round(float(threshold), 1), "noise_floor_db": round(float(noise_floor), 1),
           "speech_db": round(float(speech_level), 1), "min_pause": min_pause, "margin": margin,
           "pauses": pauses, "rms_db": [round(float(x), 1) for x in rms_db]}
    (proj / "silence.json").write_text(json.dumps(out))
    total = sum(p["end"] - p["start"] for p in pauses)
    print(f"{proj.name}: {len(pauses)} Pausen, {total:.1f}s von {duration:.1f}s (Silero VAD)")


if __name__ == "__main__":
    main()
