import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

PIPELINE = Path(__file__).resolve().parents[2] / "pipeline"
RENDER = PIPELINE / "render_cut.py"
sys.path.insert(0, str(PIPELINE))
from lautheit import DECKE_DB, MAX_ANTEIL, MAX_GR, limiter_last, maximal_gain  # noqa: E402


def messen(f):
    """Integrierte Lautheit (LUFS) und True Peak (dBTP) per ebur128."""
    err = subprocess.run(["ffmpeg", "-nostats", "-hide_banner", "-i", str(f), "-map", "0:a:0", "-af", "ebur128=peak=true",
                          "-f", "null", "-"], capture_output=True, text=True, check=True).stderr
    summary = err[err.rindex("Summary:"):]
    return (float(re.search(r"I:\s+(-?[\d.]+) LUFS", summary).group(1)),
            float(re.search(r"True peak:\s+Peak:\s+(-?[\d.]+) dBFS", summary).group(1)))


class MaximalGainTest(unittest.TestCase):
    """Die Wahl der Verstärkung: so viel wie möglich, solange der Limiter nur selten und wenig eingreift."""

    def test_limiter_last(self):
        spitzen = np.array([-20.0] * 90 + [-8.0] * 10)  # 10 % der Fenster deutlich lauter
        anteil, maximum = limiter_last(spitzen, gain_db=10.0, decke_db=-2.0)
        self.assertAlmostEqual(anteil, 0.10)  # nur die lauten Fenster müssen um 4 dB runter
        self.assertAlmostEqual(maximum, 4.0)

    def test_gleichmaessige_stimme_bekommt_die_obergrenze(self):
        spitzen = np.full(1000, -20.0)
        self.assertEqual(maximal_gain(spitzen, gain_min=5.0, gain_max=9.0), 9.0)

    def test_spitze_stimme_bekommt_weniger(self):
        rng = np.random.default_rng(1)
        spitzen = np.concatenate([np.full(900, -20.0), rng.uniform(-14, -6, 100)])
        g = maximal_gain(spitzen, gain_min=5.0, gain_max=15.0)
        self.assertGreater(g, 5.0)
        self.assertLess(g, 15.0)
        anteil, maximum = limiter_last(spitzen, g, DECKE_DB)
        self.assertLessEqual(anteil, MAX_ANTEIL)
        self.assertLessEqual(maximum, MAX_GR)

    def test_nie_unter_gain_min(self):
        spitzen = np.full(1000, -3.0)  # schon an der Decke: eigentlich gar kein Platz
        self.assertEqual(maximal_gain(spitzen, gain_min=4.0, gain_max=8.0), 4.0)


class LautheitRenderTest(unittest.TestCase):
    """Das fertige Video: „normal“ bei −14 LUFS, „maximal“ pro Video gemessen zwischen −14 und −10 LUFS."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.proj = Path(self.tmp.name) / "P"
        self.proj.mkdir()
        self.quelle("sine=f=220:d=8,volume=-20dB")  # leiser, gleichmäßiger Ton wie beim iPhone (ca. −38 LUFS)

    def tearDown(self):
        self.tmp.cleanup()

    def quelle(self, ton, lautheit=None):
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1080x1920:rate=30:d=8",
                        "-f", "lavfi", "-i", ton, "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        str(self.proj / "source.mp4")], check=True)
        plan = {"project": "P", "duration": 8.0, "transcript": "filler", "version": 1,
                "output": {"width": 1080, "height": 1920, "fps": 30}, "graphics": [],
                "cuts": [{"id": "c1", "start": 3.0, "end": 4.0, "reason": "badtake", "active": True}]}
        if lautheit:
            plan["ton"] = {"lautheit": lautheit}
        (self.proj / "schnitt.json").write_text(json.dumps(plan))

    def render(self):
        r = subprocess.run([sys.executable, str(RENDER), str(self.proj), "final", "--nur-schnitt"], check=True,
                           capture_output=True, text=True)
        self.assertEqual(list(self.proj.glob("*.roh.*")) + list(self.proj.glob("*.ton.*")), [])  # Zwischendateien weg
        return r.stdout

    def test_normal_auf_minus_14_lufs(self):
        self.quelle("sine=f=220:d=8,volume=-20dB", "normal")
        log = self.render()
        lufs, tp = messen(self.proj / "rohschnitt_final.mp4")
        self.assertAlmostEqual(lufs, -14.0, delta=1.0)
        self.assertLessEqual(tp, -1.0)
        self.assertIn("Ton: normal", log)
        streams = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name,sample_rate", "-of", "csv=p=0",
                                  str(self.proj / "rohschnitt_final.mp4")], capture_output=True, text=True, check=True).stdout
        self.assertIn("aac,48000", streams)

    def test_maximal_ist_standard_und_lauter(self):
        log = self.render()  # kein ton-Feld im Plan → maximal
        lufs, tp = messen(self.proj / "rohschnitt_final.mp4")
        self.assertIn("Ton: maximal", log)
        self.assertGreater(lufs, -13.0)  # gleichmäßiger Ton: viel Platz nach oben
        self.assertLessEqual(lufs, -9.5)
        self.assertLessEqual(tp, -1.5)

    def test_maximal_bleibt_bei_spitzem_ton_vorsichtig(self):
        # leiser Grundton mit harten kurzen Spitzen alle 0,25 s (wie Plosive bei nahem Mikro): kaum Platz nach oben
        self.quelle("aevalsrc='0.05*sin(2*PI*220*t)+0.5*lt(mod(t\\,0.25)\\,0.001)':s=48000:d=8", "maximal")
        log = self.render()
        lufs, tp = messen(self.proj / "rohschnitt_final.mp4")
        self.assertIn("nehme normal", log)  # Limiter würde die Lautheit unter normal drücken → Rückfall auf normal
        self.assertAlmostEqual(lufs, -14.0, delta=1.0)
        self.assertLessEqual(tp, -1.0)

    def test_stille_bricht_nicht_ab(self):
        for modus in ("normal", "maximal"):
            self.quelle("anullsrc=r=48000:cl=stereo:d=8", modus)
            self.render()
            self.assertTrue((self.proj / "rohschnitt_final.mp4").exists())


if __name__ == "__main__":
    unittest.main()
