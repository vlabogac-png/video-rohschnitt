# Video-Rohschnitt

Ziel des Projekts war ein Werkzeug, das frei gesprochene Instagram-Reels vorschneidet. Bei solchen Aufnahmen braucht man für manche Sätze mehrere Anläufe. Das Programm findet misslungene Takes, Versprecher und Pausen und schneidet sie raus. Anschließend wird alles in einer Weboberfläche geprüft und das fertige Video gerendert.

<img src="bilder/editor.jpg" width="800" alt="Schnitt-Oberfläche mit Transkript, Claudes Vorschlägen und Timeline">

## So läuft ein Schnitt

1. `pipeline/vorbereiten.py` legt ein Projekt an, transkribiert das Video mit Whisper und sucht die Pausen.
2. Claude liest das Transkript und trägt die Bad Takes mit Begründung in den Schnittplan ein. Es bleibt immer der letzte vollständige Take. Die Regeln dafür stehen in `skill/rohschnitt/SKILL.md`.
3. In der Oberfläche lassen sich die Vorschläge anhören und annehmen oder ablehnen. Über das Chatfeld kann man Claude auch direkt um Änderungen bitten.
4. `pipeline/render_cut.py` schneidet das Video mit ffmpeg. Danach kommen bei Bedarf Untertitel, Einblendungen, Farbkorrektur und Lautheit dazu.

## Technik

Die Pipeline ist in Python geschrieben, Server und Oberfläche in Node.js ohne Framework. Gerendert wird mit ffmpeg. Transkribiert wird lokal mit mlx-whisper, deshalb braucht es einen Mac mit Apple Silicon.

Das Werkzeug ist auf einen bestimmten Rechner zugeschnitten. Die Projekte liegen unter `~/Claude/video/projekte`.

```bash
node app/server.mjs          # Oberfläche auf http://localhost:4317
node --test 'tests/js/*.test.mjs'
python3 -m unittest discover -s tests/py
```
