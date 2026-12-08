"""Bereitet ein Rohvideo für den Rohschnitt vor (alle mechanischen Schritte, ohne Bad Takes).

Usage:
  vorbereiten.py --neu       Videos in ~/Claude/video/eingang/schnitt/ ohne Projektordner auflisten (+ Namenskonflikte)
  vorbereiten.py <video>     Arbeitskopie → Transkript → Pausen → Schnittplan → Farbmessung → Bildanalyse → verdächtige Stellen → Sammlung
Die Bad Takes setzt danach Claude (siehe Skill rohschnitt).
"""
import subprocess
import sys
import time
from pathlib import Path

PIPE = Path(__file__).resolve().parent
VIDEO = Path.home() / "Claude/video"
EINGANG, PROJEKTE = VIDEO / "eingang/schnitt", VIDEO / "projekte"
PY = str(VIDEO / ".venv/bin/python")
ENDUNGEN = {".mov", ".mp4", ".m4v"}


def neue_videos(eingang: Path = EINGANG, projekte: Path = PROJEKTE) -> list[Path]:
    if not eingang.exists():
        return []
    return sorted((p for p in eingang.iterdir()
                   if p.is_file() and p.suffix.lower() in ENDUNGEN and not (projekte / p.stem).exists()),
                  key=lambda p: p.name.lower())


def quelle(proj: Path):
    """Datei, auf die das Projekt zeigt (source.* ist ein Link auf das Rohvideo), sonst None."""
    return next((p.resolve() for p in proj.glob("source.*")), None) if proj.exists() else None


def namenskonflikte(eingang: Path = EINGANG, projekte: Path = PROJEKTE) -> list[Path]:
    """Videos, deren Name schon ein Projekt hat, das auf eine ANDERE Datei zeigt (iPhone-Namen wiederholen sich)."""
    if not eingang.exists():
        return []
    return sorted((p for p in eingang.iterdir() if p.is_file() and p.suffix.lower() in ENDUNGEN
                   and (q := quelle(projekte / p.stem)) is not None and q != p.resolve()), key=lambda p: p.name.lower())


def pruefe_quelle(src: Path, proj: Path):
    """Bricht ab, wenn das Projekt schon zu einem anderen Video gehört – sonst würde der alte Schnittplan
    mit dem neuen Video gerendert."""
    q = quelle(proj)
    if q is not None and q != src.resolve():
        sys.exit(f"Abbruch: Projekt {proj.name} gehört schon zu {q}. Bitte das neue Video umbenennen (z. B. {src.stem}_2{src.suffix}).")


def main():
    if sys.argv[1] == "--neu":
        for p in neue_videos():
            print(p)
        for p in namenskonflikte():
            print(f"⚠ Name schon vergeben, bitte umbenennen: {p} (Projekt gehört zu {quelle(PROJEKTE / p.stem)})")
        return
    src = Path(sys.argv[1]).resolve()
    proj = PROJEKTE / src.stem
    pruefe_quelle(src, proj)
    steps = [("Arbeitskopie", [str(PIPE / "ingest.sh"), str(src)]),
             ("Transkript", [PY, str(PIPE / "transcribe.py"), str(proj), "filler"]),
             ("Pausen", [PY, str(PIPE / "detect_silence.py"), str(proj)])]
    if not (proj / "schnitt.json").exists():
        steps.append(("Schnittplan", [PY, str(PIPE / "build_cutplan.py"), str(proj), "filler"]))
    steps.append(("Farbmessung", [PY, str(PIPE / "farbe.py"), str(proj)]))
    steps.append(("Bildanalyse", [PY, str(PIPE / "bildanalyse.py"), str(proj)]))
    steps.append(("Verdachtsstellen", [PY, str(PIPE / "verdacht.py"), str(proj)]))
    steps.append(("Sammlung aktualisieren", [PY, str(PIPE / "sammlung.py"), "scan"]))  # neue B-Roll schon vor dem Planen aufnehmen
    for name, cmd in steps:
        t0 = time.time()
        print(f"▸ {name} …", flush=True)
        subprocess.run(cmd, check=True, stdin=subprocess.DEVNULL)
        print(f"  {name}: {time.time() - t0:.0f} s", flush=True)
    print(f"fertig: {proj}")


if __name__ == "__main__":
    main()
