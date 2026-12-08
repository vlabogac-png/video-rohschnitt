import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pipeline"))
from bewerten import compare  # noqa: E402


def cut(reason, start, end, active=True):
    return {"id": f"{reason}{start}", "start": start, "end": end, "reason": reason, "active": active}


def bt(start, end, active=True):
    return cut("badtake", start, end, active)


def plan(cuts, duration=10.0):
    return {"duration": duration, "cuts": cuts}


class CompareTest(unittest.TestCase):
    def test_identisch(self):
        r = compare(plan([bt(1, 3)]), plan([bt(1, 3)]))
        self.assertEqual((r["uebersehen_s"], r["zuviel_s"]), (0, 0))
        self.assertAlmostEqual(r["gefunden_s"], 2.0, 2)

    def test_uebersehen(self):
        r = compare(plan([bt(1, 3), cut("manual", 5, 6)]), plan([bt(1, 3)]))
        self.assertAlmostEqual(r["uebersehen_s"], 1.0, 2)
        self.assertEqual(r["uebersehen_stellen"], 1)

    def test_zuviel_durch_behalten(self):
        r = compare(plan([bt(1, 3, active=False)]), plan([bt(1, 3)]))
        self.assertAlmostEqual(r["zuviel_s"], 2.0, 2)
        self.assertEqual(r["zuviel_stellen"], 1)

    def test_kleine_abweichung_ist_keine_stelle(self):
        r = compare(plan([bt(1, 3.1)]), plan([bt(1, 3)]))
        self.assertEqual(r["uebersehen_stellen"], 0)

    def test_kanten(self):
        r = compare(plan([bt(1.05, 3)]), plan([bt(1, 3)]))
        self.assertEqual(r["kanten_ms_median"], 25)

    def test_kanten_ohne_paar(self):
        self.assertIsNone(compare(plan([bt(1, 2)]), plan([bt(5, 6)]))["kanten_ms_median"])

    def test_kanten_am_videorand_zaehlen_nicht(self):
        r = compare(plan([bt(0, 3)]), plan([bt(0, 3.1)]))
        self.assertEqual(r["kanten_ms_median"], 100)

    def test_pausen_getrennt(self):
        r = compare(plan([cut("pause", 1, 2)]), plan([]))
        self.assertEqual(r["uebersehen_s"], 0)
        self.assertAlmostEqual(r["pausen_uebersehen_s"], 1.0, 2)

    def test_unklar_nur_aktiv(self):
        r = compare(plan([]), plan([cut("unklar", 1, 2, active=False)]))
        self.assertEqual(r["zuviel_s"], 0)


if __name__ == "__main__":
    unittest.main()
