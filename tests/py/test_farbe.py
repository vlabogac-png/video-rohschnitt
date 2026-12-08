import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pipeline"))
from farbe import correction, ffmpeg_filter, measure  # noqa: E402


def bild(r, g, b, n=4):
    """Gleichmäßige Testbilder mit Farbwerten 0..1 (+ etwas Rauschen für eine realistische Streuung)."""
    rng = np.random.default_rng(1)
    f = np.stack([np.full((60, 40), r), np.full((60, 40), g), np.full((60, 40), b)], axis=-1)
    return [np.clip(f + rng.normal(0, 0.12, f.shape), 0, 1) for _ in range(n)]


class FarbeTest(unittest.TestCase):
    def test_measure_mittelwerte(self):
        s = measure(bild(0.5, 0.4, 0.3))
        self.assertAlmostEqual(s["r"], 0.5, delta=0.03)
        self.assertAlmostEqual(s["b"], 0.3, delta=0.03)
        self.assertIn("luma", s)
        self.assertIn("kontrast", s)

    def test_gutes_bild_bekommt_nur_leichten_schub(self):
        k = correction({"r": 0.50, "g": 0.45, "b": 0.40, "luma": 0.45, "kontrast": 0.22, "saettigung": 0.3})
        self.assertEqual((k["r"], k["g"], k["b"], k["gamma"]), (1.0, 1.0, 1.0, 1.0))
        self.assertEqual((k["kontrast"], k["saettigung"]), (1.05, 1.05))

    def test_warmes_zimmer_bleibt_warm(self):
        # echte Messwerte IMG_0721 (Lampenlicht, Haut, beiger Pullover): kein Abkühlen, keine Helligkeitsänderung
        k = correction({"r": 0.5565, "g": 0.4508, "b": 0.3785, "luma": 0.4634, "kontrast": 0.2358, "saettigung": 0.1751})
        self.assertEqual((k["r"], k["g"], k["b"], k["gamma"]), (1.0, 1.0, 1.0, 1.0))

    def test_heller_raum_wird_nicht_abgedunkelt(self):
        # echte Messwerte IMG_0645 (helle Wand, gut belichtet)
        k = correction({"r": 0.6749, "g": 0.6024, "b": 0.5516, "luma": 0.6076, "kontrast": 0.1631, "saettigung": 0.1286})
        self.assertEqual((k["r"], k["b"], k["gamma"]), (1.0, 1.0, 1.0))

    def test_blaustich_wird_waermer(self):
        k = correction({"r": 0.38, "g": 0.45, "b": 0.55, "luma": 0.45, "kontrast": 0.22, "saettigung": 0.3})
        self.assertGreater(k["r"], 1.0)
        self.assertLess(k["b"], 1.0)

    def test_korrektur_bleibt_sanft(self):
        k = correction({"r": 0.1, "g": 0.45, "b": 0.9, "luma": 0.1, "kontrast": 0.02, "saettigung": 0.02})
        for key in ("r", "g", "b"):
            self.assertTrue(0.9 <= k[key] <= 1.1, (key, k[key]))
        self.assertLessEqual(k["gamma"], 1.2)
        self.assertLessEqual(k["kontrast"], 1.1)
        self.assertLessEqual(k["saettigung"], 1.1)

    def test_dunkles_bild_wird_heller(self):
        k = correction({"r": 0.25, "g": 0.25, "b": 0.25, "luma": 0.25, "kontrast": 0.22, "saettigung": 0.3})
        self.assertGreater(k["gamma"], 1.0)

    def test_ueberbelichtetes_bild_wird_dunkler(self):
        k = correction({"r": 0.8, "g": 0.75, "b": 0.7, "luma": 0.76, "kontrast": 0.22, "saettigung": 0.3})
        self.assertLess(k["gamma"], 1.0)

    def test_ffmpeg_filter(self):
        f = ffmpeg_filter({"r": 1.05, "g": 1.0, "b": 0.95, "gamma": 1.1, "kontrast": 1.04, "saettigung": 1.05})
        self.assertEqual(f, "colorchannelmixer=rr=1.050:gg=1.000:bb=0.950,eq=gamma=1.100:contrast=1.040:saturation=1.050")

    def test_ffmpeg_filter_neutral_ist_null(self):
        self.assertEqual(ffmpeg_filter({"r": 1.0, "g": 1.0, "b": 1.0, "gamma": 1.0, "kontrast": 1.0, "saettigung": 1.0}), "null")


if __name__ == "__main__":
    unittest.main()
