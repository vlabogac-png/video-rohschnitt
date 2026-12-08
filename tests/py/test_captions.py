import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pipeline"))
from captions import build_chunks  # noqa: E402


def woerter(*ws):
    return [{"w": w, "start": s, "end": e} for w, s, e in ws]


class BuildChunksTest(unittest.TestCase):
    def test_wort_mit_laenge_null_bleibt(self):
        # IMG_1217: Whisper gibt „der“ 6.02–6.02 – vorher fiel es aus den Untertiteln
        plan = {"duration": 10.0, "cuts": []}
        w = woerter(("Mensch,", 5.64, 5.9), ("der", 6.02, 6.02), ("will", 6.02, 6.1))
        text = [x["w"] for c in build_chunks(plan, w, {"words": 3}) for x in c["words"]]
        self.assertEqual(text, ["Mensch,", "der", "will"])

    def test_wort_im_schnitt_faellt_weg(self):
        plan = {"duration": 10.0, "cuts": [{"start": 2.0, "end": 4.0}]}
        w = woerter(("weg", 2.5, 3.0), ("bleibt", 4.5, 5.0))
        text = [x["w"] for c in build_chunks(plan, w, {"words": 3}) for x in c["words"]]
        self.assertEqual(text, ["bleibt"])


if __name__ == "__main__":
    unittest.main()
