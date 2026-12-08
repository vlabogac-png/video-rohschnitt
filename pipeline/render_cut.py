"""Rendert den Rohschnitt aus schnitt.json.

Usage: python render_cut.py <projektordner> [draft|final] [--nur-schnitt | --einblendungen] [--kopie <datei.mp4>]
draft: aus proxy.mp4 (schnell, 720p)  ·  final: aus dem Original (z. B. 4K) in plan.output (Standard 1080×1920@30)
--nur-schnitt: nur der Schnitt – ohne Zooms, Grafiken, Farblook und Untertitel; mit automatischer
               Farboptimierung, wenn color.auto im Plan an ist (Werte aus farbe.json)
--einblendungen: Schnitt + Farbe (falls an) + angenommene Einblendungen im S/W-Stil → einblendungen_final.mp4
               (Grafiken als fertige Videos aus <proj>/einblendungen/ von app/render_overlay.mjs, B-Roll/Bilder aus der Sammlung)
--kopie: fertiges Video zusätzlich dorthin kopieren (Ordner wird angelegt)
Jedes Segment bekommt 8 ms Audio-Fade, damit an den Schnitten nichts knackt.
Zum Schluss wird der Ton gemastert (lautheit.py): Plan-Feld ton.lautheit „maximal“ (Standard, pro Video gemessen)
oder „normal“ (−14 LUFS).
"""
import json
import shutil
import subprocess
import sys
from pathlib import Path

FADE = 0.008
AUDIO = {"out": "[ac]"}  # Ton-Ausgang des Filtergraphen; add_einblendungen hängt Soundeffekte dahinter
SFX_DIR = Path.home() / "Claude/video/assets/sfx"


def keep_ranges(duration, cuts):
    active = sorted((c for c in cuts if c.get("active", True)), key=lambda c: c["start"])
    keep, pos = [], 0.0
    for c in active:
        if c["start"] > pos + 0.02:
            keep.append((pos, c["start"]))
        pos = max(pos, c["end"])
    if duration > pos + 0.02:
        keep.append((pos, duration))
    return keep


def zoom_rahmen(g):
    """(Vergrößerung, Fokus x, Fokus y) eines Zooms; params.x/y verschieben den Ausschnitt, z. B. x=0 holt
    jemanden, der links am Rand steht, zur Mitte."""
    p = g.get("params", {})
    return float(p.get("scale", 1.18)), float(p.get("x", 0.5)), float(p.get("y", 0.35))


def main():
    args = sys.argv[1:]
    nur_schnitt = "--nur-schnitt" in args
    einblendungen = "--einblendungen" in args
    kopie = Path(args[args.index("--kopie") + 1]) if "--kopie" in args else None
    pos = [a for i, a in enumerate(args) if not a.startswith("--") and (i == 0 or args[i - 1] != "--kopie")]
    proj = Path(pos[0])
    quality = pos[1] if len(pos) > 1 else "final"
    plan = json.loads((proj / "schnitt.json").read_text())
    out_cfg = plan.get("output", {})
    w, h, fps = out_cfg.get("width", 1080), out_cfg.get("height", 1920), out_cfg.get("fps", 30)
    src = proj / "proxy.mp4" if quality == "draft" else next(proj.glob("source.*"))
    if quality == "draft":
        w, h = 720, 1280
    # Schnittpunkte aufs Frame-Raster legen, damit Bild- und Tonlänge jedes Segments exakt gleich sind
    keep = [(round(s * fps) / fps, round(e * fps) / fps) for s, e in keep_ranges(plan["duration"], plan["cuts"])]
    keep = [(s, e) for s, e in keep if e - s >= 1 / fps]

    # Zooms (Punch-in): behaltene Segmente an Zoom-Grenzen teilen, die Teile im Zoom vergrößern
    zooms = [(round(g["start"] * fps) / fps, round(g["end"] * fps) / fps, zoom_rahmen(g))
             for g in plan.get("graphics", []) if g["type"] == "zoom" and g.get("status") != "abgelehnt" and not nur_schnitt]
    pieces = []  # (start, end, (zoom, fokus_x, fokus_y), fade_in, fade_out)
    for s, e in keep:
        bounds = sorted({s, e, *[x for z in zooms for x in z[:2] if s < x < e]})
        for j, (a, b) in enumerate(zip(bounds, bounds[1:])):
            if b - a < 1 / fps:
                continue
            z = next((zz[2] for zz in zooms if zz[0] <= a and b <= zz[1]), (1.0, 0.5, 0.35))
            pieces.append((a, b, z, j == 0, j == len(bounds) - 2))

    # Pro Stück ein eigener Input mit -ss/-t: ffmpeg springt direkt zur Stelle und dekodiert
    # nur die behaltenen Teile (statt das ganze 4K-Video). Dekodieren per Hardware (VideoToolbox).
    inputs, parts = [], []
    for i, (s, e, (z, fx, fy), fin, fout) in enumerate(pieces):
        d, n = e - s, round((e - s) * fps)
        inputs += ["-hwaccel", "videotoolbox", "-ss", f"{s:.3f}", "-t", f"{d:.3f}", "-i", str(src)]
        # Zoom direkt aus der Quelle skalieren (bei 4K-Quelle bleibt der Ausschnitt scharf);
        # fx/fy = Lage des Ausschnitts (0 = linker/oberer Rand, 0,5 = Mitte), Standard etwas über der Mitte (Gesicht)
        zw, zh = round(w * z / 2) * 2, round(h * z / 2) * 2
        rahmen = (f"scale={zw}:{zh}:force_original_aspect_ratio=increase,crop={w}:{h}:(iw-{w})*{fx}:(ih-{h})*{fy}"
                  if z > 1.001 else f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}")
        afade = (f",afade=t=in:d={FADE}" if fin else "") + (f",afade=t=out:st={max(0, d - FADE):.3f}:d={FADE}" if fout else "")
        parts.append(f"[{i}:v]{rahmen},fps={fps},"
                     f"trim=end_frame={n},setpts=PTS-STARTPTS[v{i}];"
                     f"[{i}:a]atrim=0:{d:.6f},asetpts=PTS-STARTPTS{afade}[a{i}];")
    concat = "".join(f"[v{i}][a{i}]" for i in range(len(pieces)))
    graph = "".join(parts) + f"{concat}concat=n={len(pieces)}:v=1:a=1[vc][ac];"

    if nur_schnitt:
        graph += f"[vc]{auto_farbe(proj, plan)}[vo]"
        gfx = []
    elif einblendungen:
        graph, gfx = add_einblendungen(proj, plan, graph, inputs, keep, w, h, fps)
    else:
        graph, gfx = add_styling(proj, plan, quality, graph, inputs, pieces, keep, w, h, fps)
    script = proj / "render_graph.txt"
    script.write_text(graph)
    out = proj / ("einblendungen_final.mp4" if einblendungen else f"rohschnitt_{quality}.mp4")
    total = sum(e - s for s, e in keep)
    print(f"{len(keep)} Segmente, {len(gfx)} Grafiken, {total:.1f}s → {out.name}", flush=True)
    roh = out.with_suffix(".roh.mov")  # Ton zunächst unkomprimiert, damit das Mastering nicht ein AAC neu kodiert
    cmd = ["ffmpeg", "-v", "error", "-stats", "-y", *inputs, "-filter_complex_script", str(script),
           "-map", "[vo]", "-map", AUDIO["out"], "-c:v", "h264_videotoolbox",
           "-b:v", "4M" if quality == "draft" else "14M", "-c:a", "pcm_s24le", str(roh)]
    try:
        subprocess.run(cmd, check=True)
        from lautheit import master  # erst hier: plan_edit.py importiert render_cut mit System-Python ohne numpy
        master(roh, out, plan.get("ton", {}).get("lautheit", "maximal"))
    finally:
        roh.unlink(missing_ok=True)
    if kopie:
        kopie.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(out, kopie)
        print(f"Kopie: {kopie}")
    print(f"fertig: {out}")


def auto_farbe(proj, plan):
    """Filter der automatischen Farboptimierung (nur wenn auf der Schnitt-Seite eingeschaltet), sonst null."""
    if not plan.get("color", {}).get("auto"):
        return "null"
    f = proj / "farbe.json"
    if not f.exists():
        subprocess.run([sys.executable, str(Path(__file__).with_name("farbe.py")), str(proj)], check=True)
    return json.loads(f.read_text())["ffmpeg"]


def sichtbar(g, keep):
    """Sichtbarer Abschnitt einer Einblendung im Ergebnis (wie sichtbar() in ein-core.mjs); None, wenn ganz im Schnitt."""
    off, start, end = 0.0, None, None
    for a, b in keep:
        s, e = max(a, g["start"]), min(b, g["end"])
        if e > s:
            start = off + s - a if start is None else start
            end = off + e - a
        off += b - a
    return None if start is None else (round(start, 3), round(end, 3))


def add_einblendungen(proj, plan, graph, inputs, keep, w, h, fps):
    """Farbe, dann Vollbild-Einblendungen (B-Roll, Bild), darüber Grafiken – nur angenommene im S/W-Stil."""
    from sammlung import laden
    eintraege = laden().get("eintraege", {})
    graph += f"[vc]{auto_farbe(proj, plan)}[e0];"
    layer, k, gezeigt = "e0", 0, []
    sw = sorted((g for g in plan.get("graphics", []) if g.get("stil") == "sw" and g.get("status") == "angenommen"),
                key=lambda g: g["start"])

    def overlay(quelle, t0, t1):
        nonlocal graph, layer, k
        graph += f"{quelle},setpts=PTS-STARTPTS+{t0:.3f}/TB[q{k}];[{layer}][q{k}]overlay=0:0:enable='between(t,{t0:.3f},{t1:.3f})':eof_action=pass[l{k}];"
        layer, k = f"l{k}", k + 1

    for g in sw:  # 1) Vollbild aus der Sammlung
        vollbild = g["type"] == "broll" or (g["type"] == "bild" and not g.get("params", {}).get("karte"))
        if not vollbild:
            continue
        s = sichtbar(g, keep)
        if not s:
            print(f"  {g['id']} liegt im Schnitt – übersprungen")
            continue
        e = eintraege.get(g.get("datei"))
        pfad = Path(e["pfad"]) if e else None
        if not pfad or not pfad.exists():
            print(f"  {g['id']}: Datei fehlt ({g.get('datei')}) – übersprungen")
            continue
        t0, t1 = s
        idx, cover = inputs.count("-i"), f"scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}"
        if g["type"] == "broll":  # stumm, ab clipStart
            inputs += ["-ss", f"{g.get('clipStart', 0):.3f}", "-t", f"{t1 - t0:.3f}", "-i", str(pfad)]
            overlay(f"[{idx}:v]{cover},fps={fps}", t0, t1)
        elif g.get("params", {}).get("seite"):  # Dokument/Screenshot als weiße Seite: ganz sichtbar, nichts abgeschnitten
            n = max(1, round((t1 - t0) * fps))
            bw, bh = 980, 1130  # Platz oberhalb der Untertitel
            iw, ih = bildgroesse(pfad)
            f = min(bw / iw, bh / ih)
            fw, fh = round(iw * f / 2) * 2, round(ih * f / 2) * 2
            inputs += ["-loop", "1", "-framerate", str(fps), "-t", f"{t1 - t0:.3f}", "-i", str(pfad)]
            overlay(f"[{idx}:v]scale={fw}:{fh},zoompan=z='1+0.05*on/{n}':x='iw/2-(iw/zoom/2)':y='0':d=1:s={fw}x{fh}:fps={fps},"
                    f"pad={w}:{h}:(ow-iw)/2:{round(250 * h / 1920)}:white", t0, t1)
        else:  # Standbild mit langsamer Kamerafahrt 1,00 → 1,06
            n = max(1, round((t1 - t0) * fps))
            inputs += ["-loop", "1", "-framerate", str(fps), "-t", f"{t1 - t0:.3f}", "-i", str(pfad)]
            overlay(f"[{idx}:v]{cover},zoompan=z='1+0.06*on/{n}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={w}x{h}:fps={fps}", t0, t1)
        gezeigt.append(g)

    index_file = proj / "einblendungen" / "index.json"  # 2) Grafiken (fertig gerendert, volle Bühne mit Alpha)
    fertig = json.loads(index_file.read_text()) if index_file.exists() else {}
    angenommen = {g["id"] for g in sw}
    for gid, o in sorted(fertig.items(), key=lambda x: x[1]["start"]):
        datei = proj / "einblendungen" / o["datei"]
        if gid not in angenommen or not datei.exists():
            continue
        idx = inputs.count("-i")
        if datei.suffix == ".png":
            inputs += ["-loop", "1", "-framerate", str(fps), "-t", f"{o['ende'] - o['start']:.3f}", "-i", str(datei)]
        else:
            inputs += ["-i", str(datei)]
        overlay(f"[{idx}:v]format=rgba", o["start"], o["ende"])
        gezeigt.append(gid)
    graph += f"[{layer}]{untertitel(proj, plan, keep, w, h)}[vo];"  # Untertitel zuletzt, über allem
    graph = soundeffekte(plan, keep, graph, inputs)
    return graph, gezeigt


def soundeffekte(plan, keep, graph, inputs):
    """params.sfx = Name aus assets/sfx/sfx_katalog.json: Treffpunkt (hit) liegt auf dem Start der Einblendung,
    ca. 18 dB leiser als die Stimme (params.sfxDb ändert das)."""
    katalog = {x["name"]: x for x in json.loads((SFX_DIR / "sfx_katalog.json").read_text())}
    mix = []
    for g in plan.get("graphics", []):
        name = g.get("params", {}).get("sfx")
        sv = sichtbar(g, keep) if name and g.get("status") == "angenommen" else None
        if not sv or name not in katalog:
            continue
        k, idx = katalog[name], inputs.count("-i")
        inputs += ["-i", str(SFX_DIR / k["file"])]
        ms = max(0, round((sv[0] - k.get("hit", 0)) * 1000))
        graph += f"[{idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume={g['params'].get('sfxDb', -18)}dB,adelay={ms}|{ms}[s{len(mix)}];"
        mix.append(f"[s{len(mix)}]")
    if not mix:
        graph = graph.rstrip(";")
        return graph
    graph += f"[ac]aformat=sample_rates=48000:channel_layouts=stereo[acs];[acs]{''.join(mix)}amix=inputs={len(mix) + 1}:normalize=0:duration=first[am]"
    AUDIO["out"] = "[am]"
    return graph


def bildgroesse(pfad):
    """Breite und Höhe eines Bildes per ffprobe."""
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                        "-of", "csv=p=0", str(pfad)], capture_output=True, text=True, check=True)
    return tuple(int(x) for x in r.stdout.strip().split(",")[:2])


def untertitel(proj, plan, keep, w, h):
    """Untertitel-Filter (ass) für die Einblendungs-Stufe; null, wenn aus. Text aus dem neu transkribierten
    geschnittenen Ton (captions.schnitt_woerter), Zeiten also schon in Ergebniszeit."""
    if not plan.get("style", {}).get("captions", True) or not (proj / "audio16k.wav").exists():
        return "null"
    from captions import FONTS_DIR, build_ass, build_chunks, caption_style, schnitt_woerter
    _, cfg = caption_style(plan)
    gefuegt = []  # „180 -Tage -Challenge“ → „180-Tage-Challenge“ (Whisper setzt Bindestriche als eigene Wörter)
    for wd in schnitt_woerter(proj, keep):
        if gefuegt and wd["w"].startswith("-"):
            gefuegt[-1] = {**gefuegt[-1], "w": gefuegt[-1]["w"] + wd["w"], "end": wd["end"]}
        else:
            gefuegt.append(wd)
    # Korrekturen für falsch erkannte Wörter (Plan-Feld untertitel.ersetzen {"Bureaus": "B-Rolls"}),
    # Satzzeichen am Wortende bleiben stehen, Groß/klein egal
    # Mehrwort-Schlüssel („zu verstehen“ → „zu verstellen“) ersetzen nur genau diese Wortfolge, Wort für Wort
    # (gleiche Wortzahl), damit dasselbe Wort an anderer Stelle stehen bleibt
    ersetzen = {k.lower(): v for k, v in ((plan.get("untertitel") or {}).get("ersetzen") or {}).items()}
    if ersetzen:
        import re
        teile = lambda w: re.match(r"^(.*?)([.,!?…:;]*)$", w).groups()
        for alt, neu in ersetzen.items():
            a, n = alt.split(), neu.split()
            if len(a) > 1 and len(a) != len(n):
                continue
            for i in range(len(gefuegt) - len(a) + 1):
                fenster = [teile(gefuegt[i + j]["w"]) for j in range(len(a))]
                if [f[0].lower() for f in fenster] == a:
                    if len(a) == 1:
                        gefuegt[i]["w"] = neu + fenster[0][1]
                    else:
                        for j in range(len(a)):
                            gefuegt[i + j]["w"] = n[j] + fenster[j][1]
    gesamt = sum(b - a for a, b in keep)
    flach = {"duration": gesamt, "cuts": []}  # Ergebniszeit: ein einziges Segment
    ass = proj / "captions_einblendungen.ass"
    text = build_ass(flach, build_chunks(flach, gefuegt, cfg), cfg, w, h, [(0.0, gesamt)])
    titel = (plan.get("untertitel") or {}).get("titel")
    if titel:
        text = titel_ass(proj, text, titel, cfg, w, h, gesamt)
    ass.write_text(text)
    return f"ass={ass}:fontsdir={FONTS_DIR}"


TITEL_FONT, TITEL_DATEI = "Barlow Condensed Medium", "BarlowCondensed-Medium.ttf"
# Größte Zeilenbreite: Die Reel-Ansicht zoomt 1,235-fach und schneidet links/rechts je ~52 Video-px ab
TITEL_SIZE, TITEL_BREIT = 101.5, 820  # ASS-Größe bei 1080 px Breite, größte Zeilenbreite (weiße Schrift)
TITEL_LIBASS = 660 / 903  # weiße Breite in libass ÷ PIL-Vorschub, gemessen bei Größe 100
TITEL_ABSTAND = 15  # Unterkante der Schrift über dem Haaransatz (px)


def titel_ass(proj, text, titel, cfg, w, h, gesamt):
    """Hook-Titel (Plan-Feld untertitel.titel {text, size?}) von Anfang bis Ende im Band über dem Kopf, nachgebaut
    nach Vladiks Edits-Reel „Ich sah die Sache falsch...“ (25.10.2026; dort Instagram Sans Condensed, frei nicht
    erhältlich): Barlow Condensed Medium weiß, 4 px schwarzer Rand, kein Schatten, möglichst eine Zeile, sonst zwei
    ausgeglichene. Größe so, dass dieser Referenz-Titel wie im Reel 670 px breit ist. Unterkante knapp über dem
    Haaransatz (Gesichtsbox aus bildanalyse.json beginnt mit den Haaren), Oberkante nicht im Instagram-Rand (250 px)."""
    from PIL import ImageFont
    from captions import FONTS_DIR, ass_color
    s = w / 1080
    gesicht = {}
    if (proj / "bildanalyse.json").exists():
        gesicht = json.loads((proj / "bildanalyse.json").read_text()).get("gesicht") or {}
    pil = ImageFont.truetype(str(FONTS_DIR / TITEL_DATEI), 100)
    breite = lambda z, size: pil.getlength(z) * TITEL_LIBASS * size / 100
    size = titel.get("size") or TITEL_SIZE
    zeilen = [titel["text"]]
    if breite(titel["text"], size) > TITEL_BREIT:
        # Zeilenumbruch so, dass beide Zeilen möglichst gleich breit sind
        woerter = titel["text"].split()
        teil = min(range(1, len(woerter)), key=lambda i: abs(breite(" ".join(woerter[:i]), 100) - breite(" ".join(woerter[i:]), 100)), default=len(woerter))
        zeilen = [z for z in (" ".join(woerter[:teil]), " ".join(woerter[teil:])) if z]
        size = min(size, TITEL_BREIT * size / max(breite(z, size) for z in zeilen))
    hoehe = size * len(zeilen)  # libass-Zeilenhöhe ≈ Größe
    # \an2 setzt die Unterkante der Zeile (mit Unterlänge); die Schrift selbst endet ~0,2 × Größe höher
    unten = max(gesicht.get("y", 470) - TITEL_ABSTAND + 0.2 * size, 250 + hoehe) * s
    style = ",".join(str(x) for x in [
        "Titel", TITEL_FONT, round(size * s, 1), ass_color("#FFFFFF"), ass_color("#FFFFFF"),
        ass_color("#000000"), ass_color("#000000"), 0, 0, 0, 0, 100, 100, 0, 0, 1,
        round(4 * s, 1), 0, 2, 0, 0, 0, 1])
    text = text.replace("\n\n[Events]", f"\nStyle: {style}\n\n[Events]", 1)
    cs = round(gesamt * 100)
    ende = f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"
    zeile = "\\N".join(z.replace("{", "(").replace("}", ")") for z in zeilen)
    return text + f"Dialogue: 1,0:00:00.00,{ende},Titel,,0,0,0,,{{\\an2\\pos({w // 2},{round(unten)})}}{zeile}\n"


def add_styling(proj, plan, quality, graph, inputs, pieces, keep, w, h, fps):
    """Farblook, Grafiken und Untertitel an den Filtergraphen hängen (nicht im Nur-Schnitt-Modus)."""
    from captions import FONTS_DIR, STYLES, build_ass, build_chunks, caption_style, to_output_time
    styles = json.loads(STYLES.read_text())
    preset, cfg = caption_style(plan)
    look = styles["looks"].get(plan.get("style", {}).get("look") or preset.get("look"), {}).get("ffmpeg", "")
    graph += f"[vc]{look or 'null'}[vl];"

    # Grafiken: PNG je Grafik (Chrome), Overlay mit Pop/Fade an der richtigen Stelle im geschnittenen Video
    from render_gfx import render_all, visible_graphics
    gfx = [g for g in visible_graphics(plan)]
    layer = "vl"
    if gfx:
        index = render_all(proj, plan)
        sc = w / 1080
        for k, g in enumerate(gfx):
            t0, t1 = to_output_time(g["start"], keep), to_output_time(g["end"], keep)
            if t1 - t0 < 0.2 or g["id"] not in index:
                continue
            box, dur, idx = index[g["id"]], t1 - t0, len(pieces) + k
            inputs += ["-loop", "1", "-framerate", str(fps), "-t", f"{dur:.3f}", "-i", str(proj / "gfx" / f"{g['id']}.png")]
            anim = g.get("anim", "pop")
            size = f"{sc}*(1-0.15*exp(-t*22))" if anim == "pop" else f"{sc}"
            graph += (f"[{idx}:v]format=rgba,scale=w='iw*{size}':h='ih*{size}':eval=frame,"
                      f"fade=t=in:st=0:d=0.12:alpha=1,fade=t=out:st={max(0, dur - 0.15):.3f}:d=0.15:alpha=1,"
                      f"setpts=PTS+{t0:.3f}/TB[g{k}];")
            dy = f"+{60 * sc:.1f}*exp(-(t-{t0:.3f})*14)" if anim == "slide" else ""
            graph += (f"[{layer}][g{k}]overlay=x='{box['x'] * sc:.1f}+({box['w'] * sc:.1f}-w)/2':"
                      f"y='{box['y'] * sc:.1f}+({box['h'] * sc:.1f}-h)/2{dy}':eval=frame:"
                      f"enable='between(t,{t0:.3f},{t1:.3f})'[o{k}];")
            layer = f"o{k}"

    # Untertitel zuletzt, damit sie über den Grafiken liegen
    words = json.loads((proj / f"transcript_{plan['transcript']}.json").read_text())["words"]
    ass = proj / f"captions_{quality}.ass"
    ass.write_text(build_ass(plan, build_chunks(plan, words, cfg), cfg, w, h, keep))
    capf = f"ass={ass}:fontsdir={FONTS_DIR}" if plan.get("style", {}).get("captions", True) else "null"
    graph += f"[{layer}]{capf}[vo]"
    return graph, gfx


if __name__ == "__main__":
    main()
