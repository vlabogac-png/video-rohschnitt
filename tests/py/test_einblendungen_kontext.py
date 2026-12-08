import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PIPE = Path(__file__).resolve().parents[2] / "pipeline"
sys.path.insert(0, str(PIPE))
from einblendungen_kontext import kontext, luecken_py  # noqa: E402


class KontextTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = Path(self.tmp.name)
        self.proj, bib = t / "P", t / "bib"
        self.proj.mkdir()
        bib.mkdir()
        (bib / "index.json").write_text(json.dumps({"eintraege": {"abcabcabcabc": {
            "hash": "abcabcabcabc", "pfad": "/x/gym.mov", "art": "broll", "dauer": 4.0, "breite": 1080, "hoehe": 1920,
            "beschreibung": "Kniebeugen im Gym", "schlagworte": ["gym"]}}}))
        os.environ["CUTTER_BIBLIOTHEK"] = str(bib)
        (self.proj / "schnitt.json").write_text(json.dumps({
            "duration": 10.0, "transcript": "filler",
            "cuts": [{"id": "c1", "start": 2.0, "end": 5.0, "reason": "badtake", "active": True}],
            "graphics": [{"id": "e1", "stil": "sw", "type": "zahl", "start": 6.5, "end": 7.5, "params": {"wert": 78},
                          "status": "abgelehnt", "note": "Gewicht"}],
            "untertitel": {"zonen": [{"start": 0, "end": 10, "pos": "oben"}]}}))
        (self.proj / "transcript_filler.json").write_text(json.dumps({"words": [
            {"w": "Hallo", "start": 0.2, "end": 0.6}, {"w": "Plan", "start": 6.0, "end": 6.4}]}))
        (self.proj / "bildanalyse.json").write_text(json.dumps({"bewegung": [], "gesicht": {"x": 300, "y": 400, "w": 400, "h": 600, "quelle": "vision"}}))

    def tearDown(self):
        os.environ.pop("CUTTER_BIBLIOTHEK", None)
        self.tmp.cleanup()

    def test_kontext_zeigt_ergebniszeit(self):
        k = kontext(self.proj)
        zeile = next(z for z in k.splitlines() if "Plan" in z)
        self.assertIn("0:03.0", zeile)  # Ergebniszeit (6,0 − 3 s Schnitt)
        self.assertIn("6.00", zeile)    # Originalzeit für plan_edit

    def test_kontext_listet_luecken(self):
        self.assertIn("0:02.0–0:07.0 (5.0 s)", kontext(self.proj))

    def test_luecken_py_gleich_js(self):
        self.assertEqual(luecken_py([0, 1, 3.6, 5], 5), [{"start": 1, "end": 3.6, "dauer": 2.6}])
        self.assertEqual(luecken_py([0, 2, 4], 4), [])

    def test_kontext_zeigt_abgelehnte(self):
        k = kontext(self.proj)
        self.assertIn("abgelehnt", k)
        self.assertIn("Gewicht", k)

    def test_kontext_zeigt_sammlung_und_zone(self):
        k = kontext(self.proj)
        self.assertIn("Kniebeugen im Gym", k)
        self.assertIn("oben", k)

    def test_cli(self):
        out = subprocess.run([sys.executable, str(PIPE / "einblendungen_kontext.py"), str(self.proj)], capture_output=True, text=True,
                             env={**os.environ}).stdout
        self.assertIn("Lücken", out)


if __name__ == "__main__":
    unittest.main()
