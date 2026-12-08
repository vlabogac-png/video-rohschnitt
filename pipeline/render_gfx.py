"""Grafiken eines Projekts als PNG rendern (Headless Chrome, dieselbe Vorlage wie die Vorschau).

Usage: python render_gfx.py <projektordner>
Braucht den laufenden Server (http://localhost:4317), weil Chrome die Seite gfx.html von dort lädt.
Ergebnis: <proj>/gfx/<id>.png (auf den sichtbaren Bereich zugeschnitten) + gfx/index.json mit Position.
Unveränderte Grafiken werden aus dem Cache genommen.
"""
import hashlib
import json
import subprocess
import sys
import urllib.parse
from pathlib import Path

from PIL import Image

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
SERVER = "http://localhost:4317"
STYLES = Path(__file__).resolve().parent.parent / "app/public/styles.json"


def theme_for(plan):
    styles = json.loads(STYLES.read_text())
    sel = plan.get("style", {})
    preset = next((p for p in styles["presets"] if p["id"] == sel.get("preset")), styles["presets"][2])
    cap = {**preset["caption"], **sel.get("caption", {})}
    return {"font": "Poppins-ExtraBold.ttf" if cap["file"] in ("SpaceMono-Bold.ttf", "SpecialElite-Regular.ttf") else cap["file"],
            "accent": cap["highlight"] if cap["highlight"].upper() != "#FFFFFF" else "#8B5CF6"}


def visible_graphics(plan):
    # Einblendungen im neuen S/W-Stil rendert nur der Modus --einblendungen (render_overlay.mjs), nie die alte Strecke
    return [g for g in plan.get("graphics", []) if g.get("status") != "abgelehnt" and g["type"] != "zoom" and g.get("stil") != "sw"]


def render_all(proj, plan):
    out_dir = proj / "gfx"
    out_dir.mkdir(exist_ok=True)
    index_file = out_dir / "index.json"
    index = json.loads(index_file.read_text()) if index_file.exists() else {}
    theme = theme_for(plan)
    result = {}
    for g in visible_graphics(plan):
        payload = {"g": {"type": g["type"], "params": g.get("params", {})}, "theme": theme, "base": f"{SERVER}/files/{proj.name}/"}
        key = hashlib.sha1(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:12]
        png = out_dir / f"{g['id']}.png"
        if index.get(g["id"], {}).get("key") == key and png.exists():
            result[g["id"]] = index[g["id"]]
            continue
        url = f"{SERVER}/gfx.html#" + urllib.parse.quote(json.dumps(payload))
        full = out_dir / f"{g['id']}_full.png"
        subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--default-background-color=00000000",
                        "--window-size=1080,1920", "--virtual-time-budget=2500", f"--screenshot={full}", url],
                       check=True, capture_output=True, stdin=subprocess.DEVNULL)
        img = Image.open(full).convert("RGBA")
        bbox = img.getchannel("A").getbbox() or (0, 0, 2, 2)
        pad = 40  # Platz für den Schatten
        bbox = (max(0, bbox[0] - pad), max(0, bbox[1] - pad), min(1080, bbox[2] + pad), min(1920, bbox[3] + pad))
        img.crop(bbox).save(png)
        full.unlink()
        result[g["id"]] = {"key": key, "x": bbox[0], "y": bbox[1], "w": bbox[2] - bbox[0], "h": bbox[3] - bbox[1]}
        print(f"  Grafik {g['id']} ({g['type']}) gerendert", flush=True)
    index_file.write_text(json.dumps(result))
    return result


if __name__ == "__main__":
    p = Path(sys.argv[1])
    render_all(p, json.loads((p / "schnitt.json").read_text()))
