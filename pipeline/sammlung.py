"""Vladiks Sammlung für Einblendungen: B-Roll und Bilder, die alle Videos nutzen können.

Ort: ~/Claude/video/bibliothek/{broll,bilder}/ (Unterordner frei) plus ~/Claude/video/assets/broll-bibliothek/ und die alten
~/Claude/video/eingang/<thema>/broll/.
Index: bibliothek/index.json – je Datei (erkannt am Inhalt, gleicher Clip in zwei Ordnern = ein Eintrag) Eckdaten,
Vorschaubilder, 720p-Proxy (B-Roll), Bewegungszeitpunkte und eine Beschreibung, die Claude einmal schreibt.

Usage:
  sammlung.py scan                                   neue Dateien aufnehmen, verschwundene als fehlt markieren
  sammlung.py offen                                  Einträge ohne Beschreibung (mit Vorschaubildern zum Ansehen)
  sammlung.py setze <hash> "<beschreibung>" [wort …] Beschreibung + Schlagworte setzen
  sammlung.py liste                                  kompakte Liste für Claude
  sammlung.py pfad <hash>                            Pfad der Originaldatei
"""
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

VIDEO = Path.home() / "Claude/video"
BIB = Path(os.environ.get("CUTTER_BIBLIOTHEK", VIDEO / "bibliothek"))  # Umgebungsvariable nur für Tests
INDEX, CACHE = BIB / "index.json", BIB / ".cache"
VIDEO_ENDUNGEN, BILD_ENDUNGEN = {".mov", ".mp4", ".m4v"}, {".jpg", ".jpeg", ".png", ".webp", ".heic"}


def quellen():
    # assets/broll-bibliothek/<thema>/ ist die B-Roll-Bibliothek aus einer anderen Sitzung (seit 16.10.) – mit aufnehmen
    return [BIB / "broll", BIB / "bilder", VIDEO / "assets/broll-bibliothek", *sorted(VIDEO.glob("eingang/*/broll"))]


def datei_hash(pfad):
    h = hashlib.sha1(str(Path(pfad).stat().st_size).encode())
    with open(pfad, "rb") as f:
        h.update(f.read(4 * 1024 * 1024))
    return h.hexdigest()[:12]


def _probe(pfad):
    out = json.loads(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                     "stream=width,height:stream_side_data=rotation:format=duration", "-of", "json", str(pfad)],
                                    capture_output=True, text=True, check=True).stdout)
    s = out["streams"][0]
    w, h = s["width"], s["height"]
    rot = next((abs(int(d.get("rotation", 0))) for d in s.get("side_data_list", []) if "rotation" in d), 0)
    if rot in (90, 270):
        w, h = h, w
    return w, h, float(out.get("format", {}).get("duration") or 0)


def _ff(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True, stdin=subprocess.DEVNULL)


def _aufnehmen(pfad, art, cache):
    h = datei_hash(pfad)
    ziel = cache / h
    ziel.mkdir(parents=True, exist_ok=True)
    w, hoch, dauer = _probe(pfad)
    e = {"hash": h, "pfad": str(pfad), "art": art, "dauer": round(dauer, 2), "breite": w, "hoehe": hoch,
         "beschreibung": "", "schlagworte": [], "bewegung": []}
    if art == "broll":
        for n, anteil in enumerate((0.1, 0.5, 0.9)):
            _ff("-ss", f"{dauer * anteil:.2f}", "-i", str(pfad), "-frames:v", "1", "-vf", "scale=360:-2", "-update", "1", str(ziel / f"v{n}.jpg"))
        lang = "'if(gt(iw,ih),1280,-2)':'if(gt(iw,ih),-2,1280)'"
        _ff("-hwaccel", "videotoolbox", "-i", str(pfad), "-vf", f"scale={lang}", "-an", "-c:v", "h264_videotoolbox", "-b:v", "3M",
            "-g", "30", "-movflags", "+faststart", str(ziel / "proxy.mp4"))
        from bildanalyse import bewegung_datei
        e["bewegung"] = bewegung_datei(ziel / "proxy.mp4")
    else:
        _ff("-i", str(pfad), "-vf", "scale=360:-2", "-frames:v", "1", "-update", "1", str(ziel / "v0.jpg"))
    return e


def scan(roots, index, cache=CACHE):
    """Neue Dateien aufnehmen (gibt sie zurück), verschobene wiederfinden, verschwundene als fehlt markieren."""
    eintraege = index.setdefault("eintraege", {})
    gefunden, neu = {}, []
    for root in roots:
        if not Path(root).exists():
            continue
        for p in sorted(Path(root).rglob("*")):
            endung = p.suffix.lower()
            if not p.is_file() or p.name.startswith(".") or endung not in VIDEO_ENDUNGEN | BILD_ENDUNGEN:
                continue
            h = datei_hash(p)
            if h in gefunden:
                continue  # gleicher Inhalt schon in einem anderen Ordner
            gefunden[h] = p
            if h in eintraege:
                e = eintraege[h]
                if not Path(e["pfad"]).exists():
                    e["pfad"] = str(p)
                e["fehlt"] = False
            else:
                try:
                    e = _aufnehmen(p, "broll" if endung in VIDEO_ENDUNGEN else "bild", Path(cache))
                except Exception as ex:  # eine unlesbare Datei (z. B. HEIC ohne Decoder) darf den ganzen Scan nicht kippen
                    print(f"übersprungen (nicht lesbar): {p} – {ex}", file=sys.stderr)
                    del gefunden[h]
                    continue
                eintraege[h] = e
                neu.append(e)
    for h, e in eintraege.items():
        if h not in gefunden and not Path(e["pfad"]).exists():
            e["fehlt"] = True
    return neu


def setze(index, h, beschreibung, schlagworte):
    e = index["eintraege"][h]
    e["beschreibung"], e["schlagworte"] = beschreibung, list(schlagworte)


def liste(index):
    zeilen = []
    for e in sorted(index.get("eintraege", {}).values(), key=lambda x: (x["art"], x["pfad"])):
        dauer = f"{e['dauer']:.1f}s" if e["art"] == "broll" else "Bild"
        fehlt = " · FEHLT" if e.get("fehlt") else ""
        zeilen.append(f"{e['hash']} · {e['art']} · {dauer} · {e['breite']}×{e['hoehe']} · {e['beschreibung'] or '(noch ohne Beschreibung)'}"
                      f" · {', '.join(e['schlagworte'])}{fehlt}")
    return "\n".join(zeilen) or "(Sammlung ist leer)"


def laden():
    # Ort zur Aufrufzeit bestimmen (Tests setzen CUTTER_BIBLIOTHEK erst nach dem Import)
    index = Path(os.environ.get("CUTTER_BIBLIOTHEK", VIDEO / "bibliothek")) / "index.json"
    return json.loads(index.read_text()) if index.exists() else {"eintraege": {}}


def zusammenfuehren(auf_platte, gescannt):
    """Ein Scan dauert Minuten; währenddessen kann Claude Beschreibungen setzen. Beschreibung/Schlagworte von der Platte
    gewinnen, alles andere (neue Einträge, Pfade, fehlt) kommt vom Scan."""
    out = {"eintraege": dict(gescannt.get("eintraege", {}))}
    for h, alt in auf_platte.get("eintraege", {}).items():
        if h in out["eintraege"]:
            if alt.get("beschreibung"):
                out["eintraege"][h] = {**out["eintraege"][h], "beschreibung": alt["beschreibung"], "schlagworte": alt.get("schlagworte", [])}
        else:
            out["eintraege"][h] = alt
    return out


def speichern(index, zusammen=False):
    BIB.mkdir(parents=True, exist_ok=True)
    if zusammen:
        index = zusammenfuehren(laden(), index)
    INDEX.write_text(json.dumps(index, ensure_ascii=False, indent=1))


def main():
    cmd, args, index = sys.argv[1], sys.argv[2:], laden()
    if cmd == "scan":
        for d in (BIB / "broll", BIB / "bilder"):
            d.mkdir(parents=True, exist_ok=True)
        neu = scan(quellen(), index)
        speichern(index, zusammen=True)
        print(f"{len(neu)} neue Dateien, {len(index['eintraege'])} insgesamt")
    elif cmd == "offen":
        for e in index["eintraege"].values():
            if not e["beschreibung"] and not e.get("fehlt"):
                bilder = sorted(str(p) for p in (CACHE / e["hash"]).glob("v*.jpg"))
                print(f"{e['hash']} · {e['art']} · {Path(e['pfad']).name} · Vorschau: {' '.join(bilder)}")
    elif cmd == "setze":
        setze(index, args[0], args[1], args[2:])
        speichern(index)
        print(f"= {args[0]}: {args[1]}")
    elif cmd == "liste":
        print(liste(index))
    elif cmd == "pfad":
        print(index["eintraege"][args[0]]["pfad"])
    else:
        sys.exit(f"unbekannter Befehl: {cmd}")


if __name__ == "__main__":
    main()
