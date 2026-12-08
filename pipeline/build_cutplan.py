"""Erstellt den ersten Schnittplan (schnitt.json) aus Pausen + Füllwörtern.

Usage: python build_cutplan.py <projektordner> [transcript-variante=filler]
Bad Takes ergänzt Claude danach direkt in schnitt.json (reason "badtake" mit Begründung in "note").
Ein vorhandener Plan wird nicht überschrieben, außer mit --force.
"""
import json
import re
import sys
from pathlib import Path

# Ohne „um“ und „em“: das sind deutsche Wörter („um diese Videos …“), keine Füllwörter
FILLERS = {"äh", "ähm", "äm", "öh", "öhm", "ehm", "hm", "hmm", "mh", "mhm", "uh", "uhm"}
PAD = 0.03  # Füllwort-Schnitte minimal weiten, damit kein Rest hörbar bleibt


def norm(w):
    return re.sub(r"[^\wäöüß]", "", w.lower())


def merge(cuts, gap=0.05):
    cuts = sorted(cuts, key=lambda c: c["start"])
    out = []
    for c in cuts:
        if out and c["start"] <= out[-1]["end"] + gap and c["reason"] == out[-1]["reason"]:
            out[-1]["end"] = max(out[-1]["end"], c["end"])
        else:
            out.append(dict(c))
    return out


def drop_blips(proj, plan, ids, max_len=0.3):
    """Kurze Ton-Schnipsel zwischen zwei Schnitten (Klick, Atmer, Schmatzer) mitschneiden,
    außer in ihrer Mitte liegt ein transkribiertes Wort."""
    from render_cut import keep_ranges
    words = json.loads((proj / f"transcript_{plan['transcript']}.json").read_text())["words"]
    centers = [(w["start"] + w["end"]) / 2 for w in words]
    n = 0
    for a, b in keep_ranges(plan["duration"], plan["cuts"]):
        if b - a < max_len and not any(a <= c <= b for c in centers):
            i = 1
            while f"b{i}" in ids:
                i += 1
            ids.add(f"b{i}")
            plan["cuts"].append({"id": f"b{i}", "start": round(a - 0.01, 3), "end": round(b + 0.01, 3),
                                 "reason": "pause", "note": "Geräusch-Schnipsel zwischen Pausen", "active": True})
            n += 1
    plan["cuts"].sort(key=lambda c: c["start"])
    print(f"  {n} Geräusch-Schnipsel entfernt")


def satzpausen(proj, plan, pauses):
    """Plan-Feld pausen.satz (Sekunden): Pausen zwischen Sätzen nicht ganz rausschneiden, sondern so viel
    Stille stehen lassen (mittig aus der Pause, damit beide Kanten still sind). Satzgrenze = Wort davor
    endet auf . ? ! oder die Lücke zwischen den Wörtern ist ≥ 0,6 s (Whisper lässt Satzzeichen oft weg).
    Pausen am Anfang und Ende des Videos bleiben ganz geschnitten."""
    keep = (plan.get("pausen") or {}).get("satz")
    if not keep:
        return pauses
    words = [w for w in json.loads((proj / f"transcript_{plan['transcript']}.json").read_text())["words"] if w["w"].strip()]
    out = []
    for p in pauses:
        mitte = (p["start"] + p["end"]) / 2
        vor = [w for w in words if (w["start"] + w["end"]) / 2 < mitte]
        nach = [w for w in words if (w["start"] + w["end"]) / 2 > mitte]
        satz = vor and nach and (vor[-1]["w"].strip().endswith((".", "?", "!")) or nach[0]["start"] - vor[-1]["end"] >= 0.6)
        if not satz:
            out.append(p)
            continue
        rest = (p["end"] - p["start"] - keep) / 2
        if rest > 0.05:  # sonst ist die Pause schon kurz genug und bleibt ganz stehen
            out.append({"start": round(p["start"] + keep / 2, 3), "end": round(p["end"] - keep / 2, 3)})
    return out


def main():
    proj = Path(sys.argv[1])
    variant = next((a for a in sys.argv[2:] if not a.startswith("--")), "filler")
    target = proj / "schnitt.json"
    if "--pauses" in sys.argv:  # nur die Pausen-Schnitte neu setzen; Bad Takes, Manuelles und Vladiks Pausen bleiben
        from plan_store import edit_plan, new_cut_id
        silence = json.loads((proj / "silence.json").read_text())
        with edit_plan(proj) as plan:
            alte_ids = {(c["start"], c["end"]): c["id"] for c in plan["cuts"] if c["reason"] == "pause" and not c.get("byUser")}
            plan["cuts"] = [c for c in plan["cuts"] if c["reason"] != "pause" or c.get("byUser")]
            vladik = [c for c in plan["cuts"] if c["reason"] == "pause" and c.get("byUser")]
            # Pausen, die Vladik aufgehoben oder in der Länge geändert hat, nicht wieder hinzufügen
            neu = [p for p in satzpausen(proj, plan, silence["pauses"]) if not any(c["start"] < p["end"] and c["end"] > p["start"] for c in vladik)]
            # erst unveränderte Pausen mit ihrer alten id (sonst laufen Ops der Seite ins Leere), dann neue ids
            for wiederverwenden in (True, False):
                for p in neu:
                    alt = alte_ids.get((p["start"], p["end"]))
                    if bool(alt) == wiederverwenden:
                        plan["cuts"].append({"id": alt or new_cut_id(plan), "start": p["start"], "end": p["end"],
                                             "reason": "pause", "active": True})
        print(f"{proj.name}: {len(silence['pauses'])} Pausen-Schnitte neu gesetzt")
        return
    if target.exists() and "--force" not in sys.argv:
        sys.exit(f"{target} existiert schon (--force zum Überschreiben)")
    meta = json.loads((proj / "meta.json").read_text())
    duration = float(meta["format"]["duration"])
    silence = json.loads((proj / "silence.json").read_text())
    transcript = json.loads((proj / f"transcript_{variant}.json").read_text())

    cuts = [{"start": p["start"], "end": p["end"], "reason": "pause"} for p in silence["pauses"]]
    for w in transcript["words"]:
        if norm(w["w"]) in FILLERS:
            cuts.append({"start": max(0, w["start"] - PAD), "end": min(duration, w["end"] + PAD),
                         "reason": "filler", "note": w["w"]})
    cuts = merge(cuts)
    for i, c in enumerate(cuts):
        c.update(id=f"c{i + 1}", active=True, start=round(c["start"], 3), end=round(c["end"], 3))

    plan = {"project": proj.name, "duration": duration, "transcript": variant, "version": 1,
            "output": {"width": 1080, "height": 1920, "fps": 30}, "cuts": cuts}
    target.write_text(json.dumps(plan, ensure_ascii=False, indent=1))
    removed = sum(c["end"] - c["start"] for c in cuts)
    print(f"{proj.name}: {len(cuts)} Schnitte, {removed:.1f}s raus → {duration - removed:.1f}s")


if __name__ == "__main__":
    main()
