import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pipeline"))
from sammlung import liste, scan, setze, zusammenfuehren  # noqa: E402


def clip(pfad, sek=1.0, farbe="red"):
    pfad.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c={farbe}:s=320x568:d={sek}", "-c:v", "libx264",
                    "-pix_fmt", "yuv420p", str(pfad)], check=True)


class SammlungTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        t = Path(self.tmp.name)
        self.broll, self.bilder, self.cache = t / "bibliothek/broll", t / "bibliothek/bilder", t / "bibliothek/.cache"
        self.bilder.mkdir(parents=True)
        clip(self.broll / "gym.mp4")
        Image.new("RGB", (400, 300), "white").save(self.bilder / "teller.png")
        self.index = {"eintraege": {}}

    def tearDown(self):
        self.tmp.cleanup()

    def roots(self):
        return [self.broll, self.bilder]

    def test_scan_findet_neue(self):
        neu = scan(self.roots(), self.index, self.cache)
        arten = sorted((e["art"], Path(e["pfad"]).name) for e in neu)
        self.assertEqual(arten, [("bild", "teller.png"), ("broll", "gym.mp4")])
        b = next(e for e in neu if e["art"] == "broll")
        self.assertAlmostEqual(b["dauer"], 1.0, delta=0.1)
        self.assertEqual((b["breite"], b["hoehe"], b["beschreibung"], b["schlagworte"]), (320, 568, "", []))

    def test_unlesbare_datei_bricht_scan_nicht_ab(self):
        (self.bilder / "kaputt.heic").write_bytes(b"kein bild")
        neu = scan(self.roots(), self.index, self.cache)
        self.assertEqual(sorted(Path(e["pfad"]).name for e in neu), ["gym.mp4", "teller.png"])

    def test_doppelter_clip_ein_eintrag(self):
        anderer = Path(self.tmp.name) / "eingang/disziplin/broll"
        anderer.mkdir(parents=True)
        shutil.copy(self.broll / "gym.mp4", anderer / "gym_kopie.mp4")
        scan(self.roots() + [anderer], self.index, self.cache)
        self.assertEqual(sum(1 for e in self.index["eintraege"].values() if e["art"] == "broll"), 1)

    def test_scan_ueberspringt_bekannte(self):
        scan(self.roots(), self.index, self.cache)
        self.assertEqual(scan(self.roots(), self.index, self.cache), [])

    def test_setze_beschreibung(self):
        neu = scan(self.roots(), self.index, self.cache)
        h = next(e["hash"] for e in neu if e["art"] == "broll")
        setze(self.index, h, "Hanteltraining im Gym", ["gym", "hantel"])
        e = self.index["eintraege"][h]
        self.assertEqual((e["beschreibung"], e["schlagworte"]), ("Hanteltraining im Gym", ["gym", "hantel"]))
        self.assertIn("Hanteltraining im Gym", liste(self.index))

    def test_fehlende_datei_markiert(self):
        scan(self.roots(), self.index, self.cache)
        (self.broll / "gym.mp4").unlink()
        scan(self.roots(), self.index, self.cache)
        b = next(e for e in self.index["eintraege"].values() if e["art"] == "broll")
        self.assertTrue(b["fehlt"])
        self.assertIn("FEHLT", liste(self.index))

    def test_zusammenfuehren_behaelt_parallel_geschriebene_beschreibung(self):
        auf_platte = {"eintraege": {"aaa": {"hash": "aaa", "beschreibung": "Gym", "schlagworte": ["gym"], "fehlt": False}}}
        gescannt = {"eintraege": {"aaa": {"hash": "aaa", "beschreibung": "", "schlagworte": [], "fehlt": True},
                                  "bbb": {"hash": "bbb", "beschreibung": "", "schlagworte": []}}}
        z = zusammenfuehren(auf_platte, gescannt)
        self.assertEqual((z["eintraege"]["aaa"]["beschreibung"], z["eintraege"]["aaa"]["schlagworte"], z["eintraege"]["aaa"]["fehlt"]),
                         ("Gym", ["gym"], True))
        self.assertIn("bbb", z["eintraege"])

    def test_vorschau_und_proxy_erzeugt(self):
        neu = scan(self.roots(), self.index, self.cache)
        b = next(e for e in neu if e["art"] == "broll")
        for n in range(3):
            self.assertTrue((self.cache / b["hash"] / f"v{n}.jpg").exists(), n)
        self.assertTrue((self.cache / b["hash"] / "proxy.mp4").exists())
        bild = next(e for e in neu if e["art"] == "bild")
        self.assertTrue((self.cache / bild["hash"] / "v0.jpg").exists())


if __name__ == "__main__":
    unittest.main()
