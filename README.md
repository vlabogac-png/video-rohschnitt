# Video-Rohschnitt

Mit diesem Werkzeug schneide ich meine Instagram-Reels. Ich spreche frei in die Kamera und brauche für manche Sätze mehrere Anläufe. Das Programm findet misslungene Takes, Versprecher und Pausen und schneidet sie raus. Danach prüfe ich alles in einer Weboberfläche und rendere das fertige Video.

<img src="bilder/editor.jpg" width="800" alt="Schnitt-Oberfläche mit Transkript, Claudes Vorschlägen und Timeline">

## So läuft ein Schnitt

1. `pipeline/vorbereiten.py` legt ein Projekt an, transkribiert das Video mit Whisper und sucht die Pausen.
2. Claude liest das Transkript und trägt die Bad Takes mit Begründung in den Schnittplan ein. Es bleibt immer der letzte vollständige Take. Die Regeln dafür stehen in `skill/rohschnitt/SKILL.md`.
3. In der Oberfläche höre ich mir die Vorschläge an und nehme sie an oder lehne sie ab. Über das Chatfeld kann ich Claude auch selbst um Änderungen bitten.
4. `pipeline/render_cut.py` schneidet das Video mit ffmpeg. Danach kommen bei Bedarf Untertitel, Einblendungen, Farbkorrektur und Lautheit dazu.

## Technik

Die Pipeline ist in Python geschrieben, Server und Oberfläche in Node.js ohne Framework. Gerendert wird mit ffmpeg. Transkribiert wird lokal mit mlx-whisper, deshalb braucht es einen Mac mit Apple Silicon.

Das Werkzeug ist auf meinen Rechner zugeschnitten. Die Projekte liegen unter `~/Claude/video/projekte`.

```bash
node app/server.mjs          # Oberfläche auf http://localhost:4317
node --test 'tests/js/*.test.mjs'
python3 -m unittest discover -s tests/py
```
