"""Änderungen am Schnittplan durch Claude (setzt savedBy=claude + neue Version, damit die Oberfläche neu lädt).

Usage:
  plan_edit.py <proj> add <start> <end> <reason> "<note>" [--nosnap]   Schnitt hinzufügen (reason: badtake|filler|pause|manual|unklar);
                                                            Kanten rasten am leisesten Punkt ein (Anfang ≤0,25 s vor, Ende ≤0,25 s zurück)
  plan_edit.py <proj> remove <id> [<id> ...]                Schnitte entfernen
  plan_edit.py <proj> reason <reason> [<reason> ...]         alle Schnitte dieser Gründe entfernen
  plan_edit.py <proj> style key=wert …                         Stil ändern (caption.size=80, caption.highlight=#FFD60A, look=warm)
  plan_edit.py <proj> gfx add <type> <start> <end> '<json>' "<Begründung>"   Grafik vorschlagen (type: keyword|callout|title|compare|list|emoji|image|zoom)
  plan_edit.py <proj> gfx set <id> start=… end=… status=angenommen params.text=…
  plan_edit.py <proj> gfx remove <id> …  |  gfx clear-proposals [--alt]
  Neue Einblendungen (S/W-Stil): gfx add <schlagwort|zahl|checkliste|callout|liste|vergleich|icon|pfeil|bild|broll> <start> <end>
      '<json>' "<Begründung>" [--vom-nutzer] [--datei <sammlungs-hash>] [--clip-start <s>]
      --vom-nutzer = Vladik hat es im Chat gewünscht → angenommen + geschützt; gfx set/remove ändern geschützte nur mit --vom-nutzer.
      gfx clear-proposals entfernt nur offene neue Vorschläge (--alt: nur alte Prototyp-Vorschläge).
  plan_edit.py <proj> einstil fein|kraeftig                   Look der Einblendungen (fein = flach, dünne Linien; kraeftig = dicke Rahmen)
  plan_edit.py <proj> zone <start> <end> oben|unten          Untertitel-Zone setzen
  plan_edit.py <proj> ersetze "<wort>" "<neu>"                Untertitel-Korrektur (falsch erkanntes Wort; "<neu>" leer = entfernen)
  plan_edit.py <proj> titel "<text>"|aus                     Hook-Titel über dem Kopf, ganzes Video
  plan_edit.py <proj> satzpause <sek>|aus                    Stille zwischen Sätzen stehen lassen (danach build_cutplan.py --pauses)
  plan_edit.py <proj> snapshot-einblendungen                 ersten Einblendungs-Vorschlag einfrieren (einmalig)
  plan_edit.py <proj> show                                   Plan anzeigen
  plan_edit.py <proj> snapshot                               Claudes Vorschlag als schnitt_claude.json sichern
  plan_edit.py <proj> review-done                            Video als fertig korrigiert markieren
Vladiks Schnitte (byUser) werden von remove/reason nie entfernt.
"""
import datetime
import json
import shutil
import sys
from pathlib import Path

from plan_store import edit_plan, new_cut_id, read_plan


def snap(proj, t, edge, window=0.25):
    """Schnittkante auf den leisesten 10-ms-Punkt legen. Ein Schnitt-Ende sucht nur rückwärts,
    ein Schnitt-Anfang nur vorwärts – so ragt der Schnitt nie in das Wort, das behalten wird."""
    rms = json.loads((proj / "silence.json").read_text())["rms_db"]
    lo, hi = (t - window, t) if edge == "end" else (t, t + window)
    a, b = max(0, int(lo / 0.01)), min(len(rms) - 1, int(hi / 0.01))
    i = min(range(a, b + 1), key=lambda k: (rms[k], abs(k * 0.01 - t)))
    return round(i * 0.01, 3)


def keep_user_cuts(plan, drop):
    """Entfernt Schnitte, für die drop(c) gilt – außer Vladiks eigene (byUser), die bleiben immer."""
    for c in plan["cuts"]:
        if drop(c) and c.get("byUser"):
            print(f"= {c['id']} von Vladik, bleibt")
    plan["cuts"] = [c for c in plan["cuts"] if not drop(c) or c.get("byUser")]


def main():
    proj = Path(sys.argv[1])
    cmd, args = sys.argv[2], sys.argv[3:]
    if cmd == "show":
        plan = read_plan(proj)
        for c in plan["cuts"]:
            print(f'{c["id"]:>4} {c["start"]:7.2f}-{c["end"]:7.2f} {c["reason"]:8} {"" if c["active"] else "(aus)"} {c.get("note", "")}')
        for g in plan.get("graphics", []):
            print(f'{g["id"]:>4} {g["start"]:7.2f}-{g["end"]:7.2f} GRAFIK {g["type"]:8} [{g.get("status")}] {json.dumps(g.get("params", {}), ensure_ascii=False)}')
        return
    if cmd == "snapshot-einblendungen":  # Claudes ersten Einblendungs-Vorschlag einfrieren (nur einmal)
        ziel = proj / "einblendungen_claude.json"
        if ziel.exists():
            print("Einblendungs-Vorschlag ist schon gesichert – bleibt unverändert.")
            return
        plan = read_plan(proj)
        ziel.write_text(json.dumps({"graphics": [g for g in plan.get("graphics", []) if g.get("stil") == "sw"]},
                                   ensure_ascii=False, indent=1))
        print(f"Einblendungs-Vorschlag gesichert: {ziel}")
        return
    if cmd == "snapshot":  # Claudes Vorschlag für den Maßstab einfrieren
        shutil.copy2(proj / "schnitt.json", proj / "schnitt_claude.json")
        print(f"Vorschlag gesichert: {proj / 'schnitt_claude.json'}")
        return
    with edit_plan(proj) as plan:
        edit(proj, plan, cmd, args)


def edit(proj, plan, cmd, args):
    if cmd == "review-done":
        plan["reviewDone"] = datetime.datetime.now().isoformat()
    elif cmd == "add":
        start, end = float(args[0]), float(args[1])
        if "--nosnap" not in args:
            start = 0.0 if start <= 0.05 else snap(proj, start, "start")
            end = plan["duration"] if end >= plan["duration"] - 0.05 else snap(proj, end, "end")
        args = [a for a in args if a != "--nosnap"]
        cid = new_cut_id(plan)
        plan["cuts"].append({"id": cid, "start": start, "end": end,
                             "reason": args[2], "note": args[3] if len(args) > 3 else "", "active": True})
        print(f"+ {cid} {start}–{end} {args[2]}")
    elif cmd == "remove":
        keep_user_cuts(plan, lambda c: c["id"] in args)
    elif cmd == "reason":
        keep_user_cuts(plan, lambda c: c["reason"] in args)
    elif cmd == "einstil":
        if not args or args[0] not in ("fein", "kraeftig"):
            sys.exit("einstil fein|kraeftig")
        plan["einStil"] = args[0]
        print("Einblendungs-Stil:", args[0])
    elif cmd == "ersetze":
        if len(args) < 2:
            sys.exit('ersetze "<wort>" "<neu>"')
        er = plan.setdefault("untertitel", {}).setdefault("ersetzen", {})
        if args[1]:
            er[args[0]] = args[1]
        else:
            er.pop(args[0], None)
        print("Untertitel-Korrekturen:", er)
    elif cmd == "titel":
        if not args:
            sys.exit('titel "<text>"|aus')
        ut = plan.setdefault("untertitel", {})
        if args[0] == "aus":
            ut.pop("titel", None)
        else:
            ut["titel"] = {"text": args[0]}
        print("Titel:", ut.get("titel"))
    elif cmd == "satzpause":
        if not args:
            sys.exit("satzpause <sek>|aus")
        if args[0] == "aus":
            plan.pop("pausen", None)
        else:
            plan.setdefault("pausen", {})["satz"] = float(args[0].replace(",", "."))
        print("Satzpausen:", plan.get("pausen"))
    elif cmd == "style":
        st = plan.setdefault("style", {})
        for kv in args:
            key, val = kv.split("=", 1)
            val = int(val) if val.lstrip("-").isdigit() else (val.lower() == "true" if val.lower() in ("true", "false") else val)
            if key.startswith("caption."):
                st.setdefault("caption", {})[key[8:]] = val
            else:
                st[key] = val
        print("Stil:", json.dumps(st, ensure_ascii=False))
    elif cmd == "gfx":
        gfx(plan, args)
    elif cmd == "zone":
        zone(plan, float(args[0]), float(args[1]), args[2])
    else:
        fehler(f"unbekannter Befehl: {cmd}")


# ---------------- Einblendungen (neuer S/W-Stil) ----------------
NEUE_TYPEN = {"schlagwort", "zahl", "checkliste", "callout", "liste", "vergleich", "icon", "pfeil", "bild", "broll"}
MIN_GFX = 0.3


def fehler(msg):
    """Ungültige Eingabe: nichts schreiben (edit_plan speichert bei Ausnahme nicht), Exit-Code 2."""
    print(f"Fehler: {msg}", file=sys.stderr)
    raise SystemExit(2)


def flags(rest, namen_mit_wert):
    """Trennt --schalter und --name <wert> von den Positionsargumenten."""
    pos, opt, i = [], {}, 0
    while i < len(rest):
        a = rest[i]
        if a.startswith("--"):
            name = a[2:]
            if name in namen_mit_wert:
                opt[name] = rest[i + 1]
                i += 1
            else:
                opt[name] = True
        else:
            pos.append(a)
        i += 1
    return pos, opt


def wert(v):
    try:
        return json.loads(v)
    except json.JSONDecodeError:
        return v


def gfx(plan, args):
    sub, rest = args[0], args[1:]
    gl = plan.setdefault("graphics", [])
    pos, opt = flags(rest, {"datei", "clip-start"})
    vom_nutzer = bool(opt.get("vom-nutzer"))

    def geschuetzt(g):
        if g.get("stil") == "sw" and g.get("byUser") and not vom_nutzer:
            print(f"= {g['id']} von Vladik, bleibt")
            return True
        return False

    if sub == "add" and pos and pos[0] in NEUE_TYPEN:
        typ = pos[0]
        try:
            start, end = round(float(pos[1]), 3), round(float(pos[2]), 3)
            params = json.loads(pos[3]) if len(pos) > 3 and pos[3] else {}
        except (IndexError, ValueError) as e:
            fehler(f"ungültige Zeit oder JSON ({e})")
        if not isinstance(params, dict):
            fehler("Parameter müssen ein JSON-Objekt sein")
        if not (0 <= start < end <= plan["duration"]) or end - start < MIN_GFX:
            fehler(f"Zeit {start}–{end} passt nicht ins Video (0–{plan['duration']:.1f} s, mindestens {MIN_GFX} s)")
        from render_cut import keep_ranges, sichtbar
        if sichtbar({"start": start, "end": end}, keep_ranges(plan["duration"], plan["cuts"])) is None:
            fehler(f"Zeit {start}–{end} liegt komplett in einem Schnitt und wäre im Video nicht zu sehen – wähle eine Zeit im behaltenen Teil (Originalzeit eines gesprochenen Wortes)")
        nums = [int(g["id"][1:]) for g in gl if str(g.get("id", "")).startswith("e") and g["id"][1:].isdigit()]
        g = {"id": f"e{max(nums, default=0) + 1}", "stil": "sw", "type": typ, "start": start, "end": end, "params": params,
             "status": "angenommen" if vom_nutzer else "vorschlag", "quelle": "sammlung" if "datei" in opt else "grafik",
             "note": pos[4] if len(pos) > 4 else ""}
        if "datei" in opt:
            g["datei"] = opt["datei"]
            g["clipStart"] = round(float(opt.get("clip-start", 0)), 3)
        if vom_nutzer:
            g["byUser"] = True
        gl.append(g)
        print(f"+ {g['id']} {typ} {start}–{end} ({g['status']})")
    elif sub == "add":
        if not pos or len(pos) < 3:
            fehler("gfx add <type> <start> <end> '<json>' \"<Begründung>\"")
        if pos[0] not in ("keyword", "callout", "title", "compare", "list", "emoji", "image", "zoom"):
            fehler(f"unbekannter Typ: {pos[0]} (neu: {', '.join(sorted(NEUE_TYPEN))})")
        ids = {g["id"] for g in gl}  # alter Stil (Prototyp-Oberfläche)
        i = len(gl) + 1
        while f"g{i}" in ids:
            i += 1
        g = {"id": f"g{i}", "type": pos[0], "start": round(float(pos[1]), 3), "end": round(float(pos[2]), 3),
             "params": json.loads(pos[3]) if len(pos) > 3 and pos[3] else {},
             "note": pos[4] if len(pos) > 4 else "", "status": pos[5] if len(pos) > 5 else "vorschlag", "anim": "pop"}
        gl.append(g)
        print(f"+ {g['id']} {g['type']} {g['start']}–{g['end']}")
    elif sub == "set":  # gfx set <id> start=12.3 end=14 status=angenommen params.text=Hallo [--vom-nutzer]
        g = next((x for x in gl if x["id"] == pos[0]), None)
        if g is None:
            fehler(f"keine Einblendung {pos[0]}")
        if geschuetzt(g):
            return
        for kv in pos[1:]:
            key, val = kv.split("=", 1)
            if key.startswith("params."):
                g.setdefault("params", {})[key[7:]] = wert(val)
            else:
                g[key] = wert(val)
        if g.get("stil") == "sw" and g["end"] - g["start"] < MIN_GFX:
            fehler(f"Einblendung {g['id']} wäre kürzer als {MIN_GFX} s")
        if vom_nutzer:
            g.update(status="angenommen", byUser=True)
    elif sub == "remove":
        weg = {x["id"] for x in gl if x["id"] in pos and not geschuetzt(x)}
        plan["graphics"] = [x for x in gl if x["id"] not in weg]
    elif sub == "clear-proposals":
        if opt.get("alt"):  # alte Oberfläche: nur Vorschläge im alten Stil
            plan["graphics"] = [x for x in gl if x.get("stil") == "sw" or x.get("status") != "vorschlag"]
        else:
            plan["graphics"] = [x for x in gl if not (x.get("stil") == "sw" and x.get("status") == "vorschlag" and not x.get("byUser"))]
    else:
        fehler(f"unbekannter gfx-Befehl: {sub}")
    plan["graphics"].sort(key=lambda x: x["start"])


def zone(plan, start, end, pos):
    """Untertitel-Zone setzen: Abschnitt start–end auf pos, überlappende Abschnitte zuschneiden, Nachbarn gleicher Art verschmelzen."""
    if pos not in ("oben", "unten"):
        fehler("Zone muss oben oder unten sein")
    dur = plan["duration"]
    start, end = max(0.0, start), min(dur, end)
    if end <= start:
        fehler("Zone: Ende muss nach dem Start liegen")
    alt = plan.get("untertitel", {}).get("zonen") or [{"start": 0.0, "end": dur, "pos": "unten"}]
    neu = []
    for z in alt:
        if z["end"] <= start or z["start"] >= end:
            neu.append(dict(z))
            continue
        if z["start"] < start:
            neu.append({**z, "end": start})
        if z["end"] > end:
            neu.append({**z, "start": end})
    neu.append({"start": start, "end": end, "pos": pos})
    neu.sort(key=lambda z: z["start"])
    zusammen = []
    for z in neu:
        if zusammen and zusammen[-1]["pos"] == z["pos"] and abs(zusammen[-1]["end"] - z["start"]) < 1e-6:
            zusammen[-1]["end"] = z["end"]
        else:
            zusammen.append({"start": round(z["start"], 3), "end": round(z["end"], 3), "pos": z["pos"]})
    plan.setdefault("untertitel", {})["zonen"] = zusammen
    print("Untertitel-Zonen:", ", ".join(f"{z['start']:.1f}–{z['end']:.1f} {z['pos']}" for z in zusammen))

if __name__ == "__main__":
    main()
