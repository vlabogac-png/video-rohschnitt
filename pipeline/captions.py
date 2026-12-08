"""Untertitel aus Transkript + Schnittplan + Stil.

Usage: python captions.py <projektordner>
Schreibt captions.json (Zeiten im ORIGINAL-Video, für die Vorschau in der Oberfläche).
build_ass() erzeugt beim Rendern die .ass-Datei in Ausgabe-Zeit (nach den Schnitten).
"""
import json
import re
import sys
from pathlib import Path

from render_cut import keep_ranges

STYLES = Path(__file__).resolve().parent.parent / "app/public/styles.json"
FONTS_DIR = STYLES.parent / "fonts"


def caption_style(plan):
    styles = json.loads(STYLES.read_text())
    sel = plan.get("style", {})
    preset = next((p for p in styles["presets"] if p["id"] == sel.get("preset")), styles["presets"][2])
    cfg = dict(preset["caption"])
    cfg.update(sel.get("caption", {}))  # Änderungen aus dem Untertitel-Tab
    return preset, cfg


def font_scale(file):
    """libass setzt Fontsize = Ascender−Descender, der Browser = 1 em. Faktor em→ASS aus der TTF lesen,
    damit Vorschau (CSS px) und Render gleich groß sind."""
    import struct
    data = (FONTS_DIR / file).read_bytes()
    n = struct.unpack(">H", data[4:6])[0]
    tables = {data[12 + i * 16:16 + i * 16].decode("latin1"): struct.unpack(">I", data[20 + i * 16:24 + i * 16])[0] for i in range(n)}
    upem = struct.unpack(">H", data[tables["head"] + 18:tables["head"] + 20])[0]
    asc, desc = struct.unpack(">hh", data[tables["hhea"] + 4:tables["hhea"] + 8])
    return (asc - desc) / upem


def build_chunks(plan, words, cfg):
    keep = keep_ranges(plan["duration"], plan["cuts"])
    kept = []
    for w in words:
        # Segment mit der größten Überschneidung; Whisper setzt Wortanfänge oft zu früh,
        # deshalb reicht eine Überschneidung von 40 % oder 60 ms
        best = max(((min(w["end"], b) - max(w["start"], a), (a, b)) for a, b in keep), default=(0, None))
        ov, seg = best
        length = max(0.01, w["end"] - w["start"])
        # Wörter ganz innerhalb eines Segments bleiben immer (Whisper gibt manchen die Länge 0, z. B. „der“ 6.02–6.02)
        drin = seg and seg[0] <= w["start"] and w["end"] <= seg[1]
        if not seg or not w["w"].strip() or (not drin and ov < 0.06 and ov / length < 0.4):
            continue
        # Whisper-Zeiten in das behaltene Segment klemmen
        kept.append({"w": w["w"], "start": max(w["start"], seg[0]), "end": min(w["end"], seg[1]), "seg": seg})

    max_words = int(cfg.get("words", 3))
    max_chars = max(10, int(1000 / (cfg.get("size", 66) * 0.56)))
    if cfg.get("lines") == 1:  # nur eine Zeile: Block muss in die Breite passen (900 px, fette Schrift ~0,5 em je Zeichen, gemessen an Poppins Bold)
        max_chars = max(10, int(900 / (cfg.get("size", 66) * 0.5)))
    chunks, cur = [], []
    for i, w in enumerate(kept):
        if cur:
            prev = cur[-1]
            text_len = len(" ".join(x["w"] for x in cur + [w]))
            gap = w["start"] - prev["end"] if w["seg"] == prev["seg"] else 0.0
            sentence_end = re.search(r"[.?!…]$", prev["w"])
            comma = prev["w"].endswith(",") and len(cur) >= 2
            if len(cur) >= max_words or text_len > max_chars or sentence_end or comma or gap > 0.7:
                chunks.append(cur)
                cur = []
        cur.append(w)
    if cur:
        chunks.append(cur)

    out = []
    for c in chunks:
        out.append({"start": round(c[0]["start"], 3), "end": round(c[-1]["end"], 3),
                    "words": [{"w": x["w"], "start": round(x["start"], 3), "end": round(x["end"], 3)} for x in c]})
    # Lücken < 0,3 s schließen, damit Untertitel nicht flackern
    for a, b in zip(out, out[1:]):
        if 0 < b["start"] - a["end"] < 0.3:
            a["end"] = b["start"]
    return out


def schnitt_woerter(proj, keep):
    """Wörter des GESCHNITTENEN Tons in Ergebniszeit. Der Ton wird aus audio16k.wav zusammengesetzt und neu
    transkribiert, weil das Original-Transkript an Wiederholungen Wörter verschluckt oder falsch verortet
    (dann fehlen sie in den Untertiteln). Ergebnis wird je Schnittstand in transcript_schnitt.json gemerkt."""
    import subprocess
    sig = [[round(a, 3), round(b, 3)] for a, b in keep]
    cache = proj / "transcript_schnitt.json"
    if cache.exists():
        d = json.loads(cache.read_text())
        if d.get("keep") == sig:
            return d["words"]
    wav = proj / "schnitt16k.wav"
    teile = "".join(f"[0:a]atrim={a:.3f}:{b:.3f},asetpts=PTS-STARTPTS[a{i}];" for i, (a, b) in enumerate(keep))
    graph = teile + "".join(f"[a{i}]" for i in range(len(keep))) + f"concat=n={len(keep)}:v=0:a=1[o]"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(proj / "audio16k.wav"), "-filter_complex", graph,
                    "-map", "[o]", "-ar", "16000", "-ac", "1", str(wav)], check=True)
    import mlx_whisper
    from transcribe import MODEL
    r = mlx_whisper.transcribe(str(wav), path_or_hf_repo=MODEL, language="de", word_timestamps=True,
                               condition_on_previous_text=False)
    words = [{"w": w["word"].strip(), "start": round(w["start"], 3), "end": round(w["end"], 3)}
             for seg in r["segments"] for w in seg.get("words", []) if w["word"].strip()]
    cache.write_text(json.dumps({"keep": sig, "words": words}, ensure_ascii=False, indent=1))
    return words


def to_output_time(t, keep):
    """Original-Zeit → Zeit im geschnittenen Video."""
    acc = 0.0
    for a, b in keep:
        if t < a:
            return acc
        if t <= b:
            return acc + (t - a)
        acc += b - a
    return acc


def ass_color(hex_color, alpha=0):
    h = hex_color.lstrip("#")
    r, g, b = h[0:2], h[2:4], h[4:6]
    return f"&H{alpha:02X}{b}{g}{r}".upper()


def display(word, cfg):
    w = word.upper() if cfg.get("upper") else word
    return w.replace("{", "(").replace("}", ")")


def build_ass(plan, chunks, cfg, width, height, keep):
    s = width / 1080
    size = round(cfg["size"] * s * font_scale(cfg["file"]))
    box = cfg.get("box")
    outline = round((cfg.get("outline", 0) if not box else cfg.get("boxPad", 14)) * s)
    # bold: Familie mit mehreren Schnitten (Barlow) braucht das Bold-Flag, sonst nimmt libass den nächstdünneren
    # outlineAlpha (0 = deckend … 255 = unsichtbar) + blur: weicher Rand wie bei Instagram/Edits
    style = ",".join(str(x) for x in [
        "Cap", cfg["font"], size, ass_color(cfg["color"]), ass_color(cfg["highlight"]),
        ass_color(cfg["boxColor"], 0) if box else ass_color(cfg.get("outlineColor", "#000000"), cfg.get("outlineAlpha", 0)),
        ass_color("#000000", 0x60), -1 if cfg.get("bold") else 0, 0, 0, 0, 100, 100, 0, 0, 3 if box else 1, outline,
        round(cfg.get("shadow", 0) * s), 5, round(90 * s), round(90 * s), 0, 1])
    head = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {width}
PlayResY: {height}
WrapStyle: {2 if cfg.get("lines") == 1 else 0}
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: {style}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

    def ts(t):
        cs = round(t * 100)
        return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"

    pos = f"\\an5\\pos({width // 2},{round(height * cfg.get('posY', 70) / 100)})"
    if cfg.get("blur"):
        pos += f"\\blur{cfg['blur'] * s:g}"
    hl = ass_color(cfg["highlight"])
    same = cfg["highlight"].lower() == cfg["color"].lower()
    lines = []
    for c in chunks:
        c0, c1 = to_output_time(c["start"], keep), to_output_time(c["end"], keep)
        ws = c["words"]
        if same:
            fad = "\\fad(90,0)" if cfg.get("anim") == "fade" else ""
            lines.append(f"Dialogue: 0,{ts(c0)},{ts(c1)},Cap,,0,0,0,,{{{pos}{fad}}}" + " ".join(display(w["w"], cfg) for w in ws))
            continue
        for i, w in enumerate(ws):
            t0 = c0 if i == 0 else to_output_time(w["start"], keep)
            t1 = c1 if i == len(ws) - 1 else to_output_time(ws[i + 1]["start"], keep)
            if t1 - t0 < 0.02:
                continue
            parts = []
            for j, x in enumerate(ws):
                txt = display(x["w"], cfg)
                if j == i:
                    pop = "\\fscx112\\fscy112\\t(0,120,\\fscx100\\fscy100)" if cfg.get("anim") == "pop" else ""
                    parts.append(f"{{\\1c{hl}{pop}}}{txt}{{\\r}}")
                else:
                    parts.append(txt)
            fad = "\\fad(90,0)" if (i == 0 and cfg.get("anim") == "fade") else ""
            lines.append(f"Dialogue: 0,{ts(t0)},{ts(t1)},Cap,,0,0,0,,{{{pos}{fad}}}" + " ".join(parts))
    return head + "\n".join(lines) + "\n"


def main():
    proj = Path(sys.argv[1])
    plan = json.loads((proj / "schnitt.json").read_text())
    words = json.loads((proj / f"transcript_{plan['transcript']}.json").read_text())["words"]
    preset, cfg = caption_style(plan)
    chunks = build_chunks(plan, words, cfg)
    (proj / "captions.json").write_text(json.dumps({"preset": preset["id"], "style": cfg, "chunks": chunks}, ensure_ascii=False))
    print(f"{proj.name}: {len(chunks)} Untertitel-Blöcke ({preset['name']})")


if __name__ == "__main__":
    main()
