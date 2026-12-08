import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pipeline"))
from verdacht import find_suspects  # noqa: E402

DUR = 447.4


def w(text, start, end):
    return {"w": text, "start": start, "end": end}


def pausen_um(*stuecke):
    """Pausen als Komplement der angegebenen Sprechstücke (wie silence.json sie liefert)."""
    pauses, pos = [], 0.0
    for a, b in stuecke:
        if a > pos:
            pauses.append({"start": pos, "end": a})
        pos = b
    pauses.append({"start": pos, "end": DUR})
    return pauses


class FindSuspectsTest(unittest.TestCase):
    def test_2900_ist_verdaechtig(self):
        r = find_suspects([w("2900", 325.32, 333.10)], pausen_um((325.32, 325.35), (328.31, 329.32), (329.91, 333.10)), DUR)
        self.assertEqual([(x["art"], x["wort"]) for x in r], [("wiederholung?", "2900")])

    def test_handgelenk_zwei_stuecke(self):
        r = find_suspects([w("Handgelenk", 204.88, 210.70)], pausen_um((204.88, 205.12), (209.76, 210.70)), DUR)
        self.assertEqual([x["art"] for x in r], ["wiederholung?"])

    def test_ueberschreiten_lange_sprechzeit(self):
        r = find_suspects([w("überschreiten,", 347.22, 351.88)], pausen_um((347.22, 347.32), (348.04, 351.88)), DUR)
        self.assertEqual([x["art"] for x in r], ["wiederholung?"])

    def test_das_mit_einem_stueck_nicht(self):
        self.assertEqual(find_suspects([w("das...", 384.56, 385.88)], pausen_um((384.56, 385.19)), DUR), [])

    def test_sprechstueck_ohne_wort(self):
        r = find_suspects([w("sich.", 220.9, 221.48)], pausen_um((220.9, 221.48), (222.40, 223.31)), DUR)
        self.assertEqual([(x["art"], round(x["start"], 2), round(x["end"], 2)) for x in r], [("ohne Wort", 222.40, 223.31)])

    def test_kurzes_stueck_ohne_wort_nicht(self):
        self.assertEqual(find_suspects([], pausen_um((100.0, 100.2)), DUR), [])

    def test_vielen_dank_in_stille(self):
        r = find_suspects([w("Vielen", 4.3, 5.7)], pausen_um((119.0, 120.0)), DUR)
        self.assertIn(("erfunden?", "Vielen"), [(x["art"], x["wort"]) for x in r])

    def test_normales_wort_nicht(self):
        self.assertEqual(find_suspects([w("Monaten", 179.36, 179.76)], pausen_um((179.3, 179.8)), DUR), [])


if __name__ == "__main__":
    unittest.main()
