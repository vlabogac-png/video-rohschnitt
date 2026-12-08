"""Storyboard mit echten Vorschaubildern – ohne das ganze Video zu rendern.

Usage: python storyboard.py <projektordner> <szenen.json>
Voraussetzung: rohschnitt_final.mp4 (fertiger Schnitt) und die Grafiken aus app/render_overlay.mjs
(<proj>/einblendungen/index.json). Pro Szene wird EIN Bild gebaut: Standbild aus dem Schnitt, Zoom,
Vollbild (B-Roll/Bild), Grafik im Zustand zu diesem Zeitpunkt und Untertitel – also genau so, wie das
fertige Video an der Stelle aussieht. Dauert Sekunden statt Minuten; erst nach Freigabe final rendern.

szenen.json: {"titel", "untertitel", "chips": [...], "look": [[titel, text], ...], "fragen": [...],
              "szenen": [{"t": <Ergebniszeit fürs Bild>, "zeit": "0:00 – 0:03,6", "text": "<html>",
                          "punkte": [[Art, Beschreibung], ...]}]}
Ergebnis: <proj>/storyboard/index.html + sNN.jpg
"""
import html
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from render_cut import keep_ranges, sichtbar, untertitel, zoom_rahmen

W, H, FPS = 1080, 1920, 30
VORLAGE_CSS = Path.home() / "Claude/video/projekte/IMG_0785/storyboard/index.html"


def ff(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


def bild_bauen(proj, plan, keep, t, ziel, tmp):
    from sammlung import laden
    eintraege = laden().get("eintraege", {})
    rel = lambda g: sichtbar(g, keep)  # noqa: E731
    aktiv = [g for g in plan.get("graphics", []) if g.get("status") != "abgelehnt" and (s := rel(g)) and s[0] <= t < s[1]]
    basis = tmp / "basis.png"
    ff("-ss", f"{t:.3f}", "-i", proj / "rohschnitt_final.mp4", "-frames:v", 1, basis)
    inputs, graph, lage = ["-i", basis], "", "[0:v]"
    zoom = next((g for g in aktiv if g["type"] == "zoom"), None)
    if zoom:  # wie render_cut: vergrößern, Ausschnitt nach params.x/y (Standard etwas über der Mitte)
        z, fx, fy = zoom_rahmen(zoom)
        zw, zh = round(W * z / 2) * 2, round(H * z / 2) * 2
        graph += f"{lage}scale={zw}:{zh},crop={W}:{H}:(iw-{W})*{fx}:(ih-{H})*{fy}[z];"
        lage = "[z]"
    voll = next((g for g in aktiv if g.get("stil") == "sw" and (g["type"] == "broll" or (g["type"] == "bild" and not g.get("params", {}).get("karte")))), None)
    if voll and voll.get("datei") in eintraege:
        pfad, s0 = eintraege[voll["datei"]]["pfad"], rel(voll)[0]
        if voll["type"] == "broll":
            inputs += ["-ss", f"{voll.get('clipStart', 0) + t - s0:.3f}", "-i", pfad]
        else:
            inputs += ["-i", pfad]
        graph += f"[{inputs.count('-i') - 1}:v]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}[vb];"
        lage = "[vb]"
    index = json.loads((proj / "einblendungen/index.json").read_text()) if (proj / "einblendungen/index.json").exists() else {}
    for gid, o in index.items():
        if o["start"] <= t < o["ende"] and any(g["id"] == gid for g in aktiv):
            datei = proj / "einblendungen" / o["datei"]
            if datei.suffix != ".png":  # Einzelbild vorher herausziehen: Overlay direkt aus dem .mov (qtrle) bleibt sonst oft leer
                bild = tmp / f"{gid}.png"
                ff("-ss", f"{t - o['start']:.3f}", "-i", datei, "-frames:v", 1, bild)
                datei = bild
            inputs += ["-i", datei]
            graph += f"{lage}[{inputs.count('-i') - 1}:v]overlay=0:0[g{gid}];"
            lage = f"[g{gid}]"
    ass = untertitel(proj, plan, keep, W, H)  # schreibt captions_einblendungen.ass
    graph += f"{lage}setpts=PTS+{t:.3f}/TB,{ass},scale=360:-2"
    ff(*inputs, "-filter_complex", graph, "-frames:v", 1, "-q:v", 3, ziel)


def seite(daten, bilder):
    ref = VORLAGE_CSS.read_text()
    css = ref[ref.index("<style>"):ref.index("</style>") + 8].replace("--green:#1f3d30", "--green:#111111")
    e = html.escape
    szenen = "".join(
        f'<div class="beat"><img src="data:image/jpeg;base64,{b}" alt=""><div><div class="t">{e(s["zeit"])}</div>'
        f'<div class="say">{s["text"]}</div><dl>{"".join(f"<dt>{e(k)}</dt><dd>{e(v)}</dd>" for k, v in s.get("punkte", []))}</dl></div></div>\n'
        for s, b in zip(daten["szenen"], bilder))
    chips = "".join(f'<span class="chip">{e(c)}</span>' for c in daten.get("chips", []))
    look = "".join(f"<div><b>{e(k)}</b><br>{e(v)}</div>" for k, v in daten.get("look", []))
    fragen = "".join(f"<li>{f}</li>" for f in daten.get("fragen", []))
    return f"""<!doctype html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>{e(daten['titel'])}</title>{css}</head>
<body><div class="wrap"><h1>{e(daten['titel'])}</h1><p class="sub">{daten.get('untertitel', '')}</p>
<div class="meta">{chips}</div><div class="look">{look}</div>
{szenen}{f'<div class="q"><b>Offen:</b><ol>{fragen}</ol></div>' if fragen else ''}</div></body></html>"""


def main():
    proj, daten = Path(sys.argv[1]), json.loads(Path(sys.argv[2]).read_text())
    plan = json.loads((proj / "schnitt.json").read_text())
    keep = [(round(s * FPS) / FPS, round(e * FPS) / FPS) for s, e in keep_ranges(plan["duration"], plan["cuts"])]
    keep = [(s, e) for s, e in keep if e - s >= 1 / FPS]
    out = proj / "storyboard"
    out.mkdir(exist_ok=True)
    for alt in out.glob("s*.jpg"):
        alt.unlink()
    bilder = []
    with tempfile.TemporaryDirectory() as d:
        for i, s in enumerate(daten["szenen"], 1):
            name = f"s{i:02d}.jpg"
            bild_bauen(proj, plan, keep, float(s["t"]), out / name, Path(d))
            bilder.append(name)
            print(f"  Szene {i}: {s['t']} s", flush=True)
    # Bilder direkt in die Seite einbetten: die Vorschau im Browser-Pane lädt keine Nachbardateien
    import base64
    (out / "index.html").write_text(seite(daten, [base64.b64encode((out / b).read_bytes()).decode() for b in bilder]))
    print(f"fertig: {out / 'index.html'}")


if __name__ == "__main__":
    main()
