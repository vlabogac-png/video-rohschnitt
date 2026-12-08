---
name: rohschnitt
description: Rohschnitt für Talking-Head-Videos auf Deutsch. Schneidet Bad Takes, wiederholte Sätze, Versprecher, Füllwörter und Pausen aus Rohvideos in ~/Claude/video/eingang/schnitt/ (der letzte vollständige Take bleibt) und öffnet danach die Schnitt-Seite zum Prüfen. Nutzen bei „schneide das (neue) Video“, „Rohschnitt“, „Bad Takes raus“, „Versprecher rausschneiden“.
---

# Rohschnitt

Vladik legt Rohvideos nach `~/Claude/video/eingang/schnitt/` und sagt „schneide das“. Du schneidest **nur raus**: Bad Takes, Wiederholungen, Versprecher, Füllwörter, Pausen. Keine Untertitel, Grafiken, Farben. Danach prüft Vladik in der Schnitt-Seite und rendert selbst.

Pfade: Pipeline `~/Claude/cutter/pipeline`, Python `~/Claude/video/.venv/bin/python` (unten `PY`), Projekte `~/Claude/video/projekte/<name>/`.

## Ablauf

1. **Neue Videos finden:** `PY ~/Claude/cutter/pipeline/vorbereiten.py --neu`. Leer → Vladik fragen, welches Video gemeint ist. Zeile „⚠ Name schon vergeben“ → Vladik bitten, das Video umzubenennen (`vorbereiten.py` bricht sonst ab, damit kein alter Schnittplan auf ein neues Video trifft).
2. **Für jedes neue Video nacheinander** (nie parallel, der Mac hat 8 GB):
   1. `PY ~/Claude/cutter/pipeline/vorbereiten.py <video>` (Arbeitskopie, Transkript, Pausen, Schnittplan, verdächtige Stellen; im Hintergrund starten, dauert ein paar Minuten).
   2. Lesen: `PY ~/Claude/cutter/pipeline/phrases.py <proj>` (Sätze mit Zeiten), die Ausgabe von `verdacht.py` bzw. `<proj>/verdacht.json`, bei Bedarf `PY ~/Claude/cutter/pipeline/words.py <proj> <von> <bis>`.
   3. Bad Takes eintragen (Regeln unten):
      `python3 ~/Claude/cutter/pipeline/plan_edit.py <proj> add <start> <end> badtake "<Begründung>"`
   4. Gegenprüfen: `python3 ~/Claude/cutter/pipeline/plan_edit.py <proj> show`: Liegt kein behaltener Satz in einem Bad Take? Deckt eine Pause die Lücke vor jedem Bad-Take-Anfang (sonst bleibt ein Wortrest hörbar)?
   5. Vorschlag einfrieren: `python3 ~/Claude/cutter/pipeline/plan_edit.py <proj> snapshot`.
3. **Erst wenn alle Videos fertig sind:** Server sicherstellen (Desktop-App: Preview „cutter“ starten; sonst `node ~/Claude/cutter/app/server.mjs` im Hintergrund) und `http://localhost:4317/schnitt.html#<erstes Video>` öffnen.
4. Danach (nach „Fertig rendern“ der Schnitt-Seite) geht es auf `http://localhost:4317/einblendungen.html#<Video>` weiter: Claude plant dort die Einblendungen (S/W-Stil), Vladik prüft, ändert per Chat oder Zeitleiste und rendert `<name>_einblendungen.mp4`. Das ist eine eigene Stufe; hier im Rohschnitt nichts dazu planen.
5. Antwort: je Video eine Zeile `<name>: N Bad Takes, m:ss → m:ss`, dann der Link.

## Regeln für Bad Takes

- **Der letzte vollständige Take bleibt.** Alle früheren Anläufe desselben Satzes werden geschnitten, auch wenn ein früherer flüssiger war. Ist der letzte durch Pausen zerstückelt, bleibt er trotzdem, die Pausen schneidet die Pipeline.
- Bad Takes sind: abgebrochene Sätze, Fehlstarts („Vor ein paar Jahren hatte – vor ein paar Jahren …“), wiederholte Sätze oder Satzanfänge, Übungsanläufe, „nochmal“-Momente, Gemurmel vor dem ersten richtigen Satz.
- **Versprecher auf Wortebene** („nach Mün– nach Berlin“, „darf er bei der Taillenumfang“) sind auch `badtake`: das falsche Wort bzw. den falschen Anlauf schneiden.
- **Jede Stelle aus `verdacht.json` prüfen.** Whisper verschluckt Wiederholungen und dehnt dann ein Wort über den Neuanfang (z. B. „2900“ über 8 s). Der neu transkribierte Text der Stelle zeigt, was wirklich gesagt wurde („dafür hab ich mir – dafür hab ich mir mit KI …“). Art `erfunden?` = Whisper hat in der Stille Wörter erfunden („Vielen Dank.“) → mitschneiden. Art `ohne Wort` = Gemurmel oder „Hm“ → meist schneiden.
- **`verdacht.json` findet nicht alles** (es meldet erst ab ≥ 2 Sprechstücken à 0,2 s in einem Wort oder > 1,5 s Sprechzeit). Kürzere verschluckte Wiederholungen gezielt nachhören:
  `PY ~/Claude/cutter/pipeline/nachhoeren.py <proj> <von> <bis> [<von> <bis> …]`
  Kandidaten: Wörter, die eine kurze Pause überspannen (z. B. „mein“ 1,2 s mit Pause darin), Satzanfänge direkt nach einer Pause, Stellen, an denen der Text holpert oder ein Satz neu ansetzt. Im Zweifel lieber einmal mehr nachhören.
- Nicht schneiden: Inhalte, die nur ähnlich klingen, aber Neues sagen. Unsicher → Grund `unklar` statt `badtake`.
- Kanten: Start ~0,2 s vor dem ersten verworfenen Wort, Ende kurz vor dem ersten behaltenen Wort. Die Kanten rasten automatisch an der leisesten Stelle ein (Anfang sucht vorwärts, Ende rückwärts).
- **Begründung ist Pflicht** und nennt, was verworfen und was ab wann behalten wird, z. B. `Abgebrochen („… und merkte, hm.“). Behalten: neuer Anlauf ab 0:27.4.`
- „um“ ist ein deutsches Wort, kein Füllwort.
- **Schnitte mit `byUser` gehören Vladik und werden nie angefasst** (die Skripte schützen sie ohnehin).
- Pausen schneidet die Pipeline selbst. Nach größeren Änderungen an Bad Takes: `PY ~/Claude/cutter/pipeline/build_cutplan.py <proj> --pauses`.

## Maßstab

`PY ~/Claude/cutter/pipeline/bewerten.py` vergleicht für alle fertig gerenderten Videos deinen Vorschlag (`schnitt_claude.json`) mit Vladiks Korrektur. Bei Fragen wie „wie gut ist die Erkennung?“ ausführen und die Tabelle zeigen.
