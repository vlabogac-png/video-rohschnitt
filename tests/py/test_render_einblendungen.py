import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

RENDER = Path(__file__).resolve().parents[2] / "pipeline" / "render_cut.py"


def ff(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


def pixel(video, t, x, y):
    """RGB eines Pixels im Ausgabevideo zur Zeit t."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t}", "-i", str(video), "-frames:v", "1",
                          "-vf", f"crop=2:2:{x}:{y}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return tuple(raw[:3])


class RenderEinblendungenTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = Path(self.tmp.name)
        self.proj, self.bib = t / "P", t / "bibliothek"
        self.proj.mkdir()
        self.bib.mkdir()
        # Hintergrundvideo blau, 3 s; Schnitt 1–2 s → Ergebnis 2 s (0–1 und 2–3 im Original)
        ff("-f", "lavfi", "-i", "color=c=blue:s=1080x1920:r=30:d=3", "-f", "lavfi", "-i", "sine=d=3", "-shortest",
           "-c:v", "libx264", "-pix_fmt", "yuv420p", str(self.proj / "source.mp4"))
        ff("-f", "lavfi", "-i", "color=c=red:s=1080x1920:r=30:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(self.bib / "rot.mp4"))
        (self.bib / "index.json").write_text(json.dumps({"eintraege": {
            "aaaaaaaaaaaa": {"hash": "aaaaaaaaaaaa", "pfad": str(self.bib / "rot.mp4"), "art": "broll", "dauer": 2.0},
            "bbbbbbbbbbbb": {"hash": "bbbbbbbbbbbb", "pfad": str(self.bib / "gibtsnicht.mp4"), "art": "broll", "dauer": 2.0}}}))
        (self.proj / "transcript_filler.json").write_text(json.dumps({"words": []}))
        self.graphics = []

    def tearDown(self):
        self.tmp.cleanup()

    def plan(self):
        (self.proj / "schnitt.json").write_text(json.dumps({
            "project": "P", "duration": 3.0, "transcript": "filler", "version": 1, "output": {"width": 1080, "height": 1920, "fps": 30},
            "cuts": [{"id": "c1", "start": 1.0, "end": 2.0, "reason": "badtake", "active": True}], "graphics": self.graphics}))

    def broll(self, start, end, status="angenommen", datei="aaaaaaaaaaaa"):
        self.graphics.append({"id": f"e{len(self.graphics) + 1}", "stil": "sw", "type": "broll", "start": start, "end": end,
                              "params": {}, "status": status, "quelle": "sammlung", "datei": datei, "clipStart": 0})

    def render(self):
        self.plan()
        env = {**os.environ, "CUTTER_BIBLIOTHEK": str(self.bib)}
        return subprocess.run([sys.executable, str(RENDER), str(self.proj), "final", "--einblendungen"], capture_output=True, text=True, env=env)

    def out(self):
        return self.proj / "einblendungen_final.mp4"

    def test_broll_vollbild_sichtbar(self):
        self.broll(0.2, 0.8)
        r = self.render()
        self.assertEqual(r.returncode, 0, r.stderr)
        rot = pixel(self.out(), 0.5, 540, 960)
        self.assertGreater(rot[0], 180)
        self.assertLess(rot[2], 80)
        self.assertGreater(pixel(self.out(), 1.5, 540, 960)[2], 180)  # danach wieder blau

    def test_grafik_overlay_sichtbar(self):
        d = self.proj / "einblendungen"
        d.mkdir()
        # volle Bühne mit Alpha: weißes, deckendes Rechteck bei (100,100) 200×100, sonst durchsichtig
        ff("-f", "lavfi", "-i", "color=c=black:s=1080x1920:r=30:d=0.6,format=rgba,"
           "geq=r=255:g=255:b=255:a='if(between(X,100,299)*between(Y,100,199),255,0)'",
           "-c:v", "qtrle", "-pix_fmt", "argb", str(d / "e1.mov"))
        (d / "index.json").write_text(json.dumps({"e1": {"datei": "e1.mov", "start": 0.2, "ende": 0.8}}))
        self.graphics.append({"id": "e1", "stil": "sw", "type": "schlagwort", "start": 0.2, "end": 0.8, "params": {}, "status": "angenommen"})
        r = self.render()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(all(c > 220 for c in pixel(self.out(), 0.5, 200, 150)), pixel(self.out(), 0.5, 200, 150))
        self.assertGreater(pixel(self.out(), 0.5, 540, 960)[2], 180)  # außerhalb der Grafik blau
        self.assertGreater(pixel(self.out(), 1.5, 200, 150)[2], 180)  # nach dem Ende weg

    def test_einblendung_im_schnitt_wird_nicht_gerendert(self):
        self.broll(1.1, 1.9)  # liegt komplett im Schnitt 1–2
        r = self.render()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertGreater(pixel(self.out(), 1.0, 540, 960)[2], 180)

    def test_fehlende_broll_wird_uebersprungen(self):
        self.broll(0.2, 0.8, datei="bbbbbbbbbbbb")
        r = self.render()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("fehlt", r.stdout)
        self.assertGreater(pixel(self.out(), 0.5, 540, 960)[2], 180)

    def test_rohschnitt_bleibt(self):
        (self.proj / "rohschnitt_final.mp4").write_bytes(b"alt")
        self.broll(0.2, 0.8)
        self.assertEqual(self.render().returncode, 0)
        self.assertEqual((self.proj / "rohschnitt_final.mp4").read_bytes(), b"alt")
        self.assertTrue(self.out().exists())

    def test_nur_angenommene(self):
        self.broll(0.2, 0.8, status="vorschlag")
        self.assertEqual(self.render().returncode, 0)
        self.assertGreater(pixel(self.out(), 0.5, 540, 960)[2], 180)


if __name__ == "__main__":
    unittest.main()
