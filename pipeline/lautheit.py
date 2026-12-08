"""Ton-Mastering fürs fertige Reel (von render_cut.py nach dem Bild-Render aufgerufen).

normal:  loudnorm in zwei Durchgängen auf −14 LUFS / −1,5 dBTP (linear, bei hohen Spitzen fällt ffmpeg auf dynamic zurück).
maximal: pro Video gemessen so laut wie sauber möglich (−14 … −10 LUFS). Erst auf einen festen Arbeitspegel bringen,
         dann sanft komprimieren (langsam, damit Ausklänge und Raum nicht hochkommen – das klang im Test hallig),
         dann die größte Verstärkung wählen, bei der der Limiter selten und wenig eingreift (maximal_gain).
Werte aus dem Test an IMG_0806 (18.10.2026, ~/Claude/video/projekte/IMG_0806/lautheit-test/kette.txt).
"""
import json
import math
import subprocess
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

LOUDNORM = "I=-14:TP=-1.5:LRA=11"
ARBEITSPEGEL = -17.3  # LUFS vor dem Kompressor; darauf ist dessen Schwelle (−18 dB) abgestimmt
VORKETTE = ("highpass=f=80:poles=2,equalizer=f=3200:t=q:w=1.0:g=2,deesser=i=0.3:m=0.5:f=0.45,volume={gain:.2f}dB,"
            "acompressor=threshold=-18dB:ratio=1.6:attack=15:release=500:knee=8")
LIMIT = 0.76  # Limiter-Decke (Sample-Spitze bei 4× Überabtastung ≈ True Peak); nach AAC ca. −2 dBTP
DECKE_DB = 20 * math.log10(LIMIT)
ZIEL_MIN, ZIEL_MAX = -14.0, -10.0  # LUFS: nie leiser als normal, nie lauter als −10 (darüber klingt Sprache gepresst)
# Limiter: höchstens 2,5 % der Sprache stärker als 3 dB, nie mehr als 7,5 dB. Geeicht an Fassung 4 von IMG_0806
# (vom Nutzer nach Gehör für gut befunden: dort 2,1 % / 7,2 dB bei −13 LUFS).
MAX_ANTEIL, MAX_GR = 0.025, 7.5
FENSTER = 0.01  # s


def messen(pfad):
    """loudnorm-Messung (input_i, input_tp, …) einer Datei mit Ton."""
    r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(pfad), "-map", "0:a:0",
                        "-af", f"loudnorm={LOUDNORM}:print_format=json", "-f", "null", "-"],
                       capture_output=True, text=True, check=True)
    return json.loads(r.stderr[r.stderr.rindex("{"):r.stderr.rindex("}") + 1])


def still(m):
    return m["input_i"] in ("-inf", "inf") or float(m["input_i"]) <= -70


def fenster_spitzen(pfad, lufs):
    """Spitzenpegel (dBFS, 4× überabgetastet ≈ True Peak) je 10-ms-Fenster, nur Fenster mit Sprache."""
    x, sr = sf.read(str(pfad), dtype="float32", always_2d=True)
    n = int(sr * FENSTER)
    spitze = None
    for ch in range(x.shape[1]):  # kanalweise, damit der Speicher bei langen Videos klein bleibt
        y = np.abs(resample_poly(x[:, ch], 4, 1)).astype(np.float32)
        k = len(y) // (4 * n)
        p = y[:k * 4 * n].reshape(k, 4 * n).max(1)
        spitze = p if spitze is None else np.maximum(spitze, p)
    db = 20 * np.log10(np.maximum(spitze, 1e-9))
    return db[db > lufs - 20]


def limiter_last(spitzen_db, gain_db, decke_db=DECKE_DB):
    """Anteil der Sprachfenster, die der Limiter um mehr als 3 dB absenken muss, und die stärkste Absenkung (dB)."""
    gr = np.maximum(0.0, spitzen_db + gain_db - decke_db)
    return (float((gr > 3).mean()) if len(gr) else 0.0), (float(gr.max()) if len(gr) else 0.0)


def maximal_gain(spitzen_db, gain_min, gain_max, decke_db=DECKE_DB):
    """Größte Verstärkung in [gain_min, gain_max] (0,1-dB-Schritte), bei der der Limiter unter den Grenzen bleibt."""
    g = gain_max
    while g > gain_min:
        anteil, maximum = limiter_last(spitzen_db, g, decke_db)
        if anteil <= MAX_ANTEIL and maximum <= MAX_GR:
            return round(g, 1)
        g -= 0.1
    return gain_min


def kodieren(roh, out, audio_quelle=None, af=None):
    """Bild kopieren, Ton (aus roh oder audio_quelle) mit optionalem Filter als AAC 48 kHz; gibt stderr zurück."""
    quellen = ["-i", str(roh)] + (["-i", str(audio_quelle)] if audio_quelle else [])
    r = subprocess.run(["ffmpeg", "-v", "info", "-hide_banner", "-nostats", "-y", *quellen, "-map", "0:v:0",
                        "-map", f"{1 if audio_quelle else 0}:a:0", "-c:v", "copy", *(["-af", af] if af else []),
                        "-ar", "48000", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-shortest", str(out)],
                       capture_output=True, text=True)
    if r.returncode:
        raise subprocess.CalledProcessError(r.returncode, r.args, r.stdout, r.stderr)
    return r.stderr


def normal(roh, out, m):
    err = kodieren(roh, out, af=f"loudnorm={LOUDNORM}:measured_I={m['input_i']}:measured_TP={m['input_tp']}:"
                                f"measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:"
                                f"offset={m['target_offset']}:linear=true:print_format=json")
    e = json.loads(err[err.rindex("{"):err.rindex("}") + 1])
    print(f"Ton: normal, {m['input_i']} LUFS → {e['output_i']} LUFS, True Peak {e['output_tp']} dBTP "
          f"({e['normalization_type']})", flush=True)


def maximal(roh, out, m):
    tmp = out.with_suffix(".ton.wav")
    try:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(roh), "-map", "0:a:0",
                        "-af", VORKETTE.format(gain=ARBEITSPEGEL - float(m["input_i"])), "-c:a", "pcm_f32le", str(tmp)],
                       check=True)
        lufs = float(messen(tmp)["input_i"])
        spitzen = fenster_spitzen(tmp, lufs)
        g = maximal_gain(spitzen, ZIEL_MIN - lufs, ZIEL_MAX - lufs)
        anteil, maximum = limiter_last(spitzen, g)
        # Limiter 4× überabgetastet (fängt echte Spitzen); seine 1 ms Vorausschau (48 Samples) wieder abschneiden
        kodieren(roh, out, tmp, f"volume={g:.2f}dB,aresample=192000,alimiter=limit={LIMIT}:attack=1:release=60:"
                                f"level=disabled,aresample=48000,atrim=start_sample=48,asetpts=PTS-STARTPTS")
    finally:
        tmp.unlink(missing_ok=True)
    e = messen(out)
    if float(e["input_i"]) < ZIEL_MIN - 0.5:  # so spitzer Ton, dass der Limiter die Lautheit frisst: dann lieber normal
        print(f"Ton: maximal ergab nur {e['input_i']} LUFS – nehme normal", flush=True)
        normal(roh, out, m)
        return
    print(f"Ton: maximal, {m['input_i']} LUFS → {e['input_i']} LUFS, True Peak {e['input_tp']} dBTP "
          f"(Limiter > 3 dB in {anteil * 100:.1f} % der Sprache, höchstens {maximum:.1f} dB)", flush=True)


def master(roh, out, modus="maximal"):
    """Ton von roh (Bild + PCM-Ton) mastern und mit kopiertem Bild nach out schreiben."""
    roh, out = Path(roh), Path(out)
    m = messen(roh)
    if still(m):
        kodieren(roh, out)
        print("Ton: still – keine Lautheitsangleichung", flush=True)
    elif modus == "normal":
        normal(roh, out, m)
    else:
        maximal(roh, out, m)
