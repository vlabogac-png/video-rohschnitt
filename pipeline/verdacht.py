"""Verdächtige Stellen finden und einzeln neu transkribieren.

Whisper verschluckt Wiederholungen oft: ein Wort wird dann über einen Neuanfang hinweg gedehnt
(z. B. „2900“ über 8 s). Solche Stellen werden als kurzer Ausschnitt erneut transkribiert –
im Test (IMG_0721) fand das 3 von 8 Bad Takes, die das Gesamt-Transkript nicht zeigte.

Usage: python verdacht.py <projektordner>   → schreibt verdacht.json und druckt die Stellen
"""
import json
import sys
from pathlib import Path

MIN_STUECK, LANGE_SPRECHZEIT, OHNE_WORT_MIN = 0.2, 1.5, 0.3
RAND, POLSTER = 0.3, 0.5


def speech_pieces(pauses, duration):
    pieces, pos = [], 0.0
    for p in sorted(pauses, key=lambda p: p["start"]):
        if p["start"] > pos:
            pieces.append((pos, p["start"]))
        pos = max(pos, p["end"])
    if duration > pos:
        pieces.append((pos, duration))
    return pieces


def find_suspects(words, pauses, duration):
    """Stellen, an denen das Transkript wahrscheinlich etwas verschluckt oder erfunden hat."""
    pieces = speech_pieces(pauses, duration)
    out = []
    for w in words:
        parts = [min(b, w["end"]) - max(a, w["start"]) for a, b in pieces if a < w["end"] and b > w["start"]]
        speech = sum(parts)
        if speech <= 0:
            out.append({"start": w["start"], "end": w["end"], "art": "erfunden?", "wort": w["w"]})
        elif sum(1 for x in parts if x >= MIN_STUECK) >= 2 or speech > LANGE_SPRECHZEIT:
            out.append({"start": w["start"], "end": w["end"], "art": "wiederholung?", "wort": w["w"]})
    for a, b in pieces:
        if b - a >= OHNE_WORT_MIN and not any(w["start"] < b and w["end"] > a for w in words):
            out.append({"start": a, "end": b, "art": "ohne Wort", "wort": ""})
    return sorted(out, key=lambda x: x["start"])


def retranscribe(proj, suspects, rand=RAND):
    """Jede Stelle (außer „erfunden?“, das ist Stille) als kurzen Ausschnitt neu transkribieren."""
    import wave

    import mlx_whisper
    import numpy as np
    from transcribe import FILLER_PROMPT, MODEL

    with wave.open(str(Path(proj) / "audio16k.wav")) as f:
        sr = f.getframerate()
        audio = np.frombuffer(f.readframes(f.getnframes()), dtype=np.int16).astype(np.float32) / 32768
    duration = len(audio) / sr
    out = []
    for s in suspects:
        if s["art"] == "erfunden?":
            out.append({**s, "text": "", "words": []})
            continue
        a, b = max(0.0, s["start"] - rand), min(duration, s["end"] + rand)
        pad = np.zeros(int(POLSTER * sr), dtype=np.float32)
        clip = np.concatenate([pad, audio[int(a * sr):int(b * sr)], pad])
        r = mlx_whisper.transcribe(clip, path_or_hf_repo=MODEL, language="de", word_timestamps=True,
                                   initial_prompt=FILLER_PROMPT, condition_on_previous_text=False)
        ws = [{"w": x["word"].strip(), "start": round(a - POLSTER + x["start"], 2), "end": round(a - POLSTER + x["end"], 2)}
              for seg in r["segments"] for x in seg.get("words", [])]
        out.append({**s, "text": " ".join(x["w"] for x in ws), "words": ws})
    return out


def fmt(t):
    return f"{int(t // 60)}:{t % 60:04.1f}"


def main():
    proj = Path(sys.argv[1])
    plan_transcript = json.loads((proj / "schnitt.json").read_text()).get("transcript", "filler") if (proj / "schnitt.json").exists() else "filler"
    words = json.loads((proj / f"transcript_{plan_transcript}.json").read_text())["words"]
    silence = json.loads((proj / "silence.json").read_text())
    duration = len(silence["rms_db"]) * 0.01
    result = retranscribe(proj, find_suspects(words, silence["pauses"], duration))
    (proj / "verdacht.json").write_text(json.dumps(result, ensure_ascii=False, indent=1))
    print(f"{proj.name}: {len(result)} verdächtige Stellen")
    for s in result:
        print(f"  [{fmt(s['start'])}–{fmt(s['end'])}] {s['art']:14} {s['wort']!r:18} „{s['text']}“")


if __name__ == "__main__":
    main()
