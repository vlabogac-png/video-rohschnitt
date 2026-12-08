import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "pipeline"))
from vorbereiten import namenskonflikte, neue_videos, pruefe_quelle  # noqa: E402


class NeueVideosTest(unittest.TestCase):
    def test_nur_videos_ohne_projekt(self):
        with tempfile.TemporaryDirectory() as t:
            eingang, projekte = Path(t) / "schnitt", Path(t) / "projekte"
            (eingang / "fertig").mkdir(parents=True)
            (projekte / "ALT").mkdir(parents=True)
            for n in ["NEU.MOV", "ALT.mov", "clip.mp4", "notiz.txt", "fertig/ALT2.mp4", ".DS_Store"]:
                (eingang / n).write_bytes(b"x")
            self.assertEqual([p.name for p in neue_videos(eingang, projekte)], ["clip.mp4", "NEU.MOV"])


    def test_namenskonflikt_wird_gemeldet(self):
        with tempfile.TemporaryDirectory() as t:
            eingang, projekte = Path(t) / "schnitt", Path(t) / "projekte"
            eingang.mkdir()
            (projekte / "IMG_1").mkdir(parents=True)
            alt = Path(t) / "alt.MOV"
            alt.write_bytes(b"a")
            (projekte / "IMG_1" / "source.MOV").symlink_to(alt)
            (eingang / "IMG_1.MOV").write_bytes(b"neu")
            (projekte / "IMG_2").mkdir()
            (eingang / "IMG_2.MOV").write_bytes(b"x")
            (projekte / "IMG_2" / "source.MOV").symlink_to(eingang / "IMG_2.MOV")
            self.assertEqual([p.name for p in namenskonflikte(eingang, projekte)], ["IMG_1.MOV"])

    def test_pruefe_quelle_verweigert_fremdes_projekt(self):
        with tempfile.TemporaryDirectory() as t:
            proj = Path(t) / "IMG_1"
            proj.mkdir()
            alt, neu = Path(t) / "alt.MOV", Path(t) / "IMG_1.MOV"
            alt.write_bytes(b"a")
            neu.write_bytes(b"b")
            (proj / "source.MOV").symlink_to(alt)
            with self.assertRaises(SystemExit):
                pruefe_quelle(neu, proj)
            pruefe_quelle(alt, proj)              # gleiche Quelle: ok
            pruefe_quelle(neu, Path(t) / "NEU")   # noch kein Projekt: ok


if __name__ == "__main__":
    unittest.main()
