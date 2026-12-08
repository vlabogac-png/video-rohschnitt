"""Komplette Analyse eines Videos: Arbeitskopie → Transkript → Pausen → Schnittplan → Bad Takes (Claude) → Untertitel.

Usage: python analyze.py <video-datei>
Legt ~/Claude/video/projekte/<name>/ an und schreibt den Fortschritt laufend nach status.json,
damit die Oberfläche ihn anzeigen kann.
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

PIPE = Path(__file__).resolve().parent
PY = str(Path.home() / "Claude/video/.venv/bin/python")
PROJECTS = Path.home() / "Claude/video/projekte"

STEPS = [
    ("ingest", "Arbeitskopie erstellen (720p)"),
    ("transcribe", "Transkript mit Wortzeiten"),
    ("silence", "Pausen erkennen"),
    ("plan", "Schnittplan anlegen"),
    ("badtakes", "Bad Takes suchen (Claude)"),
    ("captions", "Untertitel vorbereiten"),
]


def main():
    src = Path(sys.argv[1]).resolve()
    proj = PROJECTS / src.stem
    proj.mkdir(parents=True, exist_ok=True)
    status = {"video": src.name, "started": time.time(), "steps": [{"id": i, "label": l, "state": "wartet"} for i, l in STEPS]}

    def set_state(step_id, state, detail=""):
        for s in status["steps"]:
            if s["id"] == step_id:
                s["state"], s["detail"] = state, detail
        (proj / "status.json").write_text(json.dumps(status, ensure_ascii=False))

    def run(step_id, cmd, env=None):
        set_state(step_id, "läuft")
        t0 = time.time()
        r = subprocess.run(cmd, capture_output=True, text=True, env=env, stdin=subprocess.DEVNULL)
        if r.returncode != 0:
            set_state(step_id, "fehler", (r.stderr or r.stdout)[-600:])
            sys.exit(r.returncode)
        out = (r.stdout.strip().splitlines() or [""])[-1]
        set_state(step_id, "fertig", f"{out} ({time.time() - t0:.0f} s)")

    run("ingest", [str(PIPE / "ingest.sh"), str(src)])
    run("transcribe", [PY, str(PIPE / "transcribe.py"), str(proj), "filler"])
    run("silence", [PY, str(PIPE / "detect_silence.py"), str(proj)])
    if (proj / "schnitt.json").exists():
        set_state("plan", "fertig", "vorhandener Plan bleibt erhalten")
    else:
        run("plan", [PY, str(PIPE / "build_cutplan.py"), str(proj), "filler"])

    # Claude im Hintergrund über das Abo (claude -p). CLAUDECODE entfernen, falls der Server
    # selbst aus einer Claude-Code-Sitzung gestartet wurde.
    prompt = (PIPE / "badtakes_prompt.md").read_text().format(proj=proj, pipeline=PIPE)
    env = {k: v for k, v in os.environ.items() if k != "CLAUDECODE"}
    run("badtakes", ["claude", "-p", prompt, "--allowedTools", f"Bash(python3 {PIPE}/*)", "Bash(python3:*)",
                     "--output-format", "text"], env=env)
    subprocess.run([PY, str(PIPE / "build_cutplan.py"), str(proj), "--pauses"], capture_output=True)
    run("captions", [PY, str(PIPE / "captions.py"), str(proj)])
    status["finished"] = time.time()
    (proj / "status.json").write_text(json.dumps(status, ensure_ascii=False))


if __name__ == "__main__":
    main()
