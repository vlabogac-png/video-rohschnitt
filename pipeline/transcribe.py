"""Transkribiert audio16k.wav eines Projekts mit Wort-Zeitstempeln.

Usage: .venv/bin/python transcribe.py <projektordner> [plain|filler]
Schreibt <projektordner>/transcript_<variante>.json im Format
{"variant", "model", "words": [{"w", "start", "end", "p"}], "segments": [...]}
"""
import json
import sys
import time
from pathlib import Path

import mlx_whisper

MODEL = "mlx-community/whisper-large-v3-turbo"
# Whisper übernimmt den Stil des Prompts: ein Prompt mit Füllwörtern und Abbrüchen
# bringt es dazu, diese auch zu transkribieren statt sie zu glätten.
FILLER_PROMPT = "Ähm, also, äh, ich hab – ich hab mir gedacht, ähm, dass wir, äh, mal schauen. Hm, ja."


def main():
    proj = Path(sys.argv[1])
    variant = sys.argv[2] if len(sys.argv) > 2 else "plain"
    t0 = time.time()
    result = mlx_whisper.transcribe(
        str(proj / "audio16k.wav"),
        path_or_hf_repo=MODEL,
        language="de",
        word_timestamps=True,
        initial_prompt=FILLER_PROMPT if variant == "filler" else None,
        condition_on_previous_text=False,
    )
    words = [
        {"w": w["word"].strip(), "start": round(w["start"], 3), "end": round(w["end"], 3),
         "p": round(w.get("probability", 0), 3)}
        for seg in result["segments"] for w in seg.get("words", [])
    ]
    segments = [{"start": s["start"], "end": s["end"], "text": s["text"].strip()} for s in result["segments"]]
    out = {"variant": variant, "model": MODEL, "seconds": round(time.time() - t0, 1),
           "words": words, "segments": segments}
    (proj / f"transcript_{variant}.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print(f"{proj.name} {variant}: {len(words)} Wörter in {out['seconds']}s")


if __name__ == "__main__":
    main()
