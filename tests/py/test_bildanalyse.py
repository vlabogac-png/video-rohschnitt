import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pipeline"))
from bildanalyse import FALLBACK, bewegungs_zeiten, box_aus_vision, gesicht  # noqa: E402

FPS, H, W = 10.0, 170, 96


def ruhig(n, rng):
    return np.clip(0.4 + rng.normal(0, 0.01, (n, H, W)), 0, 1)


class BewegungTest(unittest.TestCase):
    def test_ruhe_ergibt_keine_bewegung(self):
        self.assertEqual(bewegungs_zeiten(ruhig(40, np.random.default_rng(1)), FPS), [])

    def test_handbewegung_wird_erkannt(self):
        f = ruhig(40, np.random.default_rng(2))
        f[10:, 60:110, 20:60] = 1.0  # „Hand“ (12 % des Bildes) kommt bei t = 1,0 s ins Bild und bleibt
        z = bewegungs_zeiten(f, FPS)
        self.assertEqual(len(z), 1, z)
        self.assertAlmostEqual(z[0], 1.0, delta=0.11)

    def test_kleine_bewegung_zaehlt_nicht(self):
        f = ruhig(40, np.random.default_rng(4))
        f[10:, 60:80, 40:55] = 1.0  # kleine Änderung (2 % des Bildes), z. B. Mund/Finger
        self.assertEqual(bewegungs_zeiten(f, FPS), [])

    def test_mindestabstand(self):
        f = ruhig(60, np.random.default_rng(3))
        for i in range(60):  # Quadrat wandert ständig
            y = (i * 53) % (H - 50)  # springt deutlich (> 8 % des Bildes ändern sich)
            f[i, y:y + 50, 20:60] = 1.0
        z = bewegungs_zeiten(f, FPS)
        self.assertGreaterEqual(len(z), 5)
        self.assertTrue(all(b - a >= 0.5 - 1e-9 for a, b in zip(z, z[1:])), z)


class GesichtTest(unittest.TestCase):
    def test_vision_box_umrechnung(self):
        # gemessen an IMG_0721: Vision liefert Augenbrauen bis Kinn, Ursprung unten links
        g = box_aus_vision([[0.26, 0.50, 0.33, 0.19]] * 3)
        self.assertEqual((g["x"], g["y"], g["w"], g["h"], g["quelle"]), (281, 376, 356, 620, "vision"))

    def test_vision_box_median_gegen_ausreisser(self):
        g = box_aus_vision([[0.26, 0.50, 0.33, 0.19], [0.27, 0.51, 0.33, 0.19], [0.40, 0.33, 0.48, 0.27]])
        self.assertEqual(g["x"], 292)

    def test_gesicht_fallback_ohne_vision(self):
        with tempfile.TemporaryDirectory() as t:
            g = gesicht(Path(t), swift="/gibt/es/nicht")
        self.assertEqual(g["quelle"], "fallback")
        self.assertEqual({k: g[k] for k in ("x", "y", "w", "h")}, FALLBACK)


if __name__ == "__main__":
    unittest.main()
