"""Alles, was Claude zum Planen von Einblendungen braucht, als lesbarer Text.

Usage: python einblendungen_kontext.py <projektordner>
Zeigt: Gesprochenes mit Ergebniszeit (im geschnittenen Video) und Originalzeit (für plan_edit.py), Lücken > 2 s ohne
Veränderung, Untertitel-Zonen, Gesicht, vorhandene Einblendungen (inkl. abgelehnter – nicht erneut vorschlagen) und
die Sammlung. Die Lücken-Logik ist das Python-Gegenstück zu app/public/ein-core.mjs (gleiche Testfälle).
"""
import json
import sys
from pathlib import Path

from render_cut import keep_ranges, sichtbar

MAX_LUECKE, SCHRITT = 2.0, 0.45


def fmt(t):
    return f"{int(t // 60)}:{t % 60:04.1f}"


def ergebnis_zeit(t, keep):
    off = 0.0
    for a, b in keep:
        if t < a:
            return None
        if t <= b:
            return round(off + t - a, 3)
        off += b - a
    return None


def ereignisse_py(g):
    """Wie ereignisse() in ein-vorlagen.mjs: Zeitpunkte (ab Start) mit sichtbarer Veränderung."""
    d = round(g["end"] - g["start"], 3)
    p, t = g.get("params", {}), [0.0, d]
    if g["type"] in ("checkliste", "liste"):
        t += [(i + 1) * SCHRITT for i in range(len(p.get("punkte", [])))]
    if g["type"] == "zahl" and p.get("zaehlen"):
        t.append(0.8)
    if g["type"] in ("icon", "pfeil"):
        t.append(0.6)
    if g["type"] == "vergleich":
        t.append(0.45)
    return sorted({round(x, 3) for x in t if 0 <= x <= d})


def luecken_py(zeiten, dauer, max_luecke=MAX_LUECKE):
    pkt = sorted({round(x, 3) for x in [0, *[z for z in zeiten if 0 <= z <= dauer], dauer]})
    return [{"start": a, "end": b, "dauer": round(b - a, 3)} for a, b in zip(pkt, pkt[1:]) if round(b - a, 3) > max_luecke + 1e-9]


def veraenderungen_py(plan, keep, bewegung):
    z, off = [0.0], 0.0
    for a, b in keep[:-1]:
        off += b - a
        z.append(off)
    for g in plan.get("graphics", []):
        if g.get("stil") != "sw" or g.get("status") == "abgelehnt":
            continue
        s = sichtbar(g, keep)
        if not s:
            continue
        z += list(s)
        z += [t for t in (ergebnis_zeit(g["start"] + e, keep) for e in ereignisse_py(g)) if t is not None]
    z += [t for t in (ergebnis_zeit(b, keep) for b in bewegung) if t is not None]
    return sorted({round(x, 3) for x in z})


def phrasen(words, keep):
    """Sprech-Abschnitte (Pause > 0,45 s), nur behaltene Wörter."""
    zeilen, akt, prev = [], [], None
    for w in words:
        if ergebnis_zeit((w["start"] + w["end"]) / 2, keep) is None:
            continue
        if prev and w["start"] - prev["end"] > 0.45:
            zeilen.append(akt)
            akt = []
        akt.append(w)
        prev = w
    if akt:
        zeilen.append(akt)
    return zeilen


def kontext(proj):
    from sammlung import laden, liste
    proj = Path(proj)
    plan = json.loads((proj / "schnitt.json").read_text())
    keep = keep_ranges(plan["duration"], plan["cuts"])
    dauer = sum(b - a for a, b in keep)
    words = json.loads((proj / f"transcript_{plan.get('transcript', 'filler')}.json").read_text())["words"]
    ana_f = proj / "bildanalyse.json"
    ana = json.loads(ana_f.read_text()) if ana_f.exists() else {"bewegung": [], "gesicht": None}
    out = [f"# Einblendungen planen – {proj.name}", f"Dauer im Ergebnis: {fmt(dauer)} (Original {plan['duration']:.1f} s)", "",
           "## Gesprochenes (Ergebniszeit · Originalzeit für plan_edit.py)"]
    for ws in phrasen(words, keep):
        out.append(f"[{fmt(ergebnis_zeit(ws[0]['start'], keep) or 0)} · {ws[0]['start']:.2f}–{ws[-1]['end']:.2f}] " + " ".join(w["w"] for w in ws))
    out += ["", "## Lücken > 2 s ohne Veränderung (Ergebniszeit; Original-Start zum Planen)"]
    for l in luecken_py(veraenderungen_py(plan, keep, ana.get("bewegung", [])), dauer):
        orig = next((a + l["start"] - o for (a, b), o in zip(keep, _offsets(keep)) if o <= l["start"] <= o + b - a), None)
        out.append(f"- {fmt(l['start'])}–{fmt(l['end'])} ({l['dauer']:.1f} s)" + (f" · Original ab {orig:.2f}" if orig is not None else ""))
    zonen = plan.get("untertitel", {}).get("zonen") or [{"start": 0.0, "end": plan["duration"], "pos": "unten"}]
    out += ["", "## Untertitel-Zonen (Originalzeit): " + ", ".join(f"{z['start']:.1f}–{z['end']:.1f} {z['pos']}" for z in zonen)]
    g = ana.get("gesicht")
    out.append(f"## Gesicht: y {g['y']}–{g['y'] + g['h']} px von 1920 ({g.get('quelle')})" if g else "## Gesicht: unbekannt (typische Lage oben-mitte)")
    out.append("Platz wählt die Seite automatisch (Band über/unter dem Gesicht, außerhalb der Untertitel). params.y nur setzen, wenn nötig.")
    out += ["", "## Vorhandene Einblendungen (abgelehnte NICHT erneut vorschlagen)"]
    sw = [x for x in plan.get("graphics", []) if x.get("stil") == "sw"]
    for x in sorted(sw, key=lambda x: x["start"]):
        schutz = " · von Vladik" if x.get("byUser") else ""
        out.append(f"- {x['id']} {x['type']} {x['start']:.2f}–{x['end']:.2f} {x['status']}{schutz} · {json.dumps(x.get('params', {}), ensure_ascii=False)} · {x.get('note', '')}")
    if not sw:
        out.append("(noch keine)")
    out += ["", "## Sammlung (hash · art · dauer · format · beschreibung · schlagworte)", liste(laden())]
    return "\n".join(out)


def _offsets(keep):
    off, res = 0.0, []
    for a, b in keep:
        res.append(off)
        off += b - a
    return res


if __name__ == "__main__":
    print(kontext(sys.argv[1]))
