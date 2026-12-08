import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

RENDER = Path(__file__).resolve().parents[2] / "pipeline" / "render_cut.py"


def duration(f):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)],
                         capture_output=True, text=True, check=True).stdout
    return float(out)


class RenderNurSchnittTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.proj = self.root / "P"
        self.proj.mkdir()
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1080x1920:rate=30:d=3",
                        "-f", "lavfi", "-i", "sine=d=3", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                        str(self.proj / "source.mp4")], check=True)
        plan = {"project": "P", "duration": 3.0, "transcript": "filler", "version": 1,
                "output": {"width": 1080, "height": 1920, "fps": 30},
                "style": {"captions": True, "look": "punchy"},
                "graphics": [{"id": "g1", "type": "zoom", "start": 0.0, "end": 0.9, "params": {"scale": 1.2}, "status": "angenommen"}],
                "cuts": [{"id": "c1", "start": 1.0, "end": 2.0, "reason": "badtake", "active": True}]}
        (self.proj / "schnitt.json").write_text(json.dumps(plan))
        (self.proj / "transcript_filler.json").write_text(json.dumps({"words": [{"w": "Hallo", "start": 0.1, "end": 0.6}]}))

    def tearDown(self):
        self.tmp.cleanup()

    def test_nur_schnitt(self):
        kopie = self.root / "fertig" / "x.mp4"
        subprocess.run([sys.executable, str(RENDER), str(self.proj), "final", "--nur-schnitt", "--kopie", str(kopie)],
                       check=True, capture_output=True)
        self.assertAlmostEqual(duration(self.proj / "rohschnitt_final.mp4"), 2.0, delta=0.1)
        graph = (self.proj / "render_graph.txt").read_text()
        self.assertNotIn("ass=", graph)
        self.assertNotIn("crop=1080:1920:(iw-1080)/2:(ih-1920)*0.35", graph)
        self.assertNotIn("eq=contrast", graph)
        self.assertTrue(kopie.exists())

    def _farbe(self, auto):
        plan = json.loads((self.proj / "schnitt.json").read_text())
        plan["color"] = {"auto": auto}
        (self.proj / "schnitt.json").write_text(json.dumps(plan))
        (self.proj / "farbe.json").write_text(json.dumps({"ffmpeg": "colorchannelmixer=rr=1.000:gg=1.000:bb=1.000,eq=gamma=1.000:contrast=1.050:saturation=1.060"}))

    def test_farbe_an_wird_angewendet(self):
        self._farbe(True)
        subprocess.run([sys.executable, str(RENDER), str(self.proj), "final", "--nur-schnitt"], check=True, capture_output=True)
        self.assertIn("eq=gamma=1.000:contrast=1.050:saturation=1.060", (self.proj / "render_graph.txt").read_text())
        self.assertAlmostEqual(duration(self.proj / "rohschnitt_final.mp4"), 2.0, delta=0.1)

    def test_farbe_aus_wird_nicht_angewendet(self):
        self._farbe(False)
        subprocess.run([sys.executable, str(RENDER), str(self.proj), "final", "--nur-schnitt"], check=True, capture_output=True)
        self.assertNotIn("colorchannelmixer", (self.proj / "render_graph.txt").read_text())

    def test_mit_stil_bleibt_wie_bisher(self):
        subprocess.run([sys.executable, str(RENDER), str(self.proj), "final"], check=True, capture_output=True)
        graph = (self.proj / "render_graph.txt").read_text()
        self.assertIn("ass=", graph)
        self.assertIn("eq=contrast", graph)
        self.assertAlmostEqual(duration(self.proj / "rohschnitt_final.mp4"), 2.0, delta=0.1)


if __name__ == "__main__":
    unittest.main()
