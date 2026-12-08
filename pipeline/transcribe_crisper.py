"""Wortgetreue Transkription mit CrisperWhisper 2.0 (verbatim + intended in einem Durchlauf).

Usage: .venv-crisper/bin/python transcribe_crisper.py <projektordner> [turbo|small|medium] [mps|cpu]
Schreibt transcript_crisper.json (verbatim-Wörter mit Zeitstempeln) und den "intended"-Text.
Lizenz: Nyra Health Non-Commercial Research License – nur privat nutzen.
"""
import json
import sys
import time
from pathlib import Path

from crisperwhisper import CrisperWhisperModel


def main():
    proj = Path(sys.argv[1])
    size = sys.argv[2] if len(sys.argv) > 2 else "turbo"
    device = sys.argv[3] if len(sys.argv) > 3 else "mps"
    t0 = time.time()
    model = CrisperWhisperModel(size, backend="transformers", device=device,
                                compute_type="float16" if device == "mps" else "float32")
    t_load = time.time() - t0
    # transcribe_dual gibt es nur mit dem ct2-Backend (NVIDIA) – auf dem Mac zwei Durchläufe
    audio = str(proj / "audio16k.wav")
    verbatim = model.transcribe(audio, language="de", mode="verbatim", word_timestamps=True)
    intended = model.transcribe(audio, language="de", mode="intended")
    words = [{"w": w.word.strip(), "start": round(w.start, 3), "end": round(w.end, 3)}
             for w in (verbatim.words or [])]
    out = {"variant": "crisper", "model": f"CrisperWhisper2.0_{size}", "device": device,
           "load_seconds": round(t_load, 1), "seconds": round(time.time() - t0 - t_load, 1),
           "text": verbatim.text, "intended_text": intended.text, "words": words}
    (proj / "transcript_crisper.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print(f"{proj.name} crisper/{size}/{device}: {len(words)} Wörter in {out['seconds']}s (+{out['load_seconds']}s laden)")


if __name__ == "__main__":
    main()
