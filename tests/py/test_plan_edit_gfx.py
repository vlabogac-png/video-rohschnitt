import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

PIPE = Path(__file__).resolve().parents[2] / "pipeline"
sys.path.insert(0, str(PIPE))
from plan_store import read_plan  # noqa: E402


def pe(proj, *args):
    return subprocess.run([sys.executable, str(PIPE / "plan_edit.py"), str(proj), *args], capture_output=True, text=True)


class GfxTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.proj = Path(self.tmp.name) / "P"
        self.proj.mkdir()
        plan = {"project": "P", "duration": 30.0, "version": 1, "cuts": [], "graphics": [
            {"id": "g1", "type": "keyword", "start": 1, "end": 2, "params": {}, "status": "vorschlag"}]}
        (self.proj / "schnitt.json").write_text(json.dumps(plan))
        (self.proj / "silence.json").write_text(json.dumps({"pauses": [], "rms_db": [-30.0] * 3000}))

    def tearDown(self):
        self.tmp.cleanup()

    def sw(self):
        return [g for g in read_plan(self.proj)["graphics"] if g.get("stil") == "sw"]

    def test_einstil_setzen_und_ungueltig(self):
        r = pe(self.proj, "einstil", "kraeftig")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(read_plan(self.proj)["einStil"], "kraeftig")
        bad = pe(self.proj, "einstil", "bunt")
        self.assertNotEqual(bad.returncode, 0)
        self.assertEqual(read_plan(self.proj)["einStil"], "kraeftig")

    def test_gfx_add_vorschlag(self):
        r = pe(self.proj, "gfx", "add", "schlagwort", "3", "5", '{"text":"180 TAGE"}', "Hook verdeutlichen")
        self.assertEqual(r.returncode, 0, r.stderr)
        g = self.sw()[0]
        self.assertEqual((g["id"], g["type"], g["status"], g["quelle"], g["note"]), ("e1", "schlagwort", "vorschlag", "grafik", "Hook verdeutlichen"))
        self.assertNotIn("byUser", g)

    def test_gfx_add_komplett_im_schnitt_wird_abgelehnt(self):
        plan = json.loads((self.proj / "schnitt.json").read_text())
        plan["cuts"] = [{"id": "c1", "start": 5.0, "end": 10.0, "reason": "pause", "active": True}]
        (self.proj / "schnitt.json").write_text(json.dumps(plan))
        r = pe(self.proj, "gfx", "add", "broll", "6", "8", "{}", "Gym", "--datei", "abc123")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("Schnitt", r.stdout + r.stderr)
        self.assertEqual(self.sw(), [])
        ok = pe(self.proj, "gfx", "add", "schlagwort", "4", "7", '{"text":"x"}', "teilweise sichtbar")
        self.assertEqual(ok.returncode, 0, ok.stderr)

    def test_gfx_add_vom_nutzer_angenommen_byUser(self):
        pe(self.proj, "gfx", "add", "broll", "3", "5", "{}", "Gym", "--vom-nutzer", "--datei", "abc123", "--clip-start", "1.5")
        g = self.sw()[0]
        self.assertEqual((g["status"], g["byUser"], g["quelle"], g["datei"], g["clipStart"]), ("angenommen", True, "sammlung", "abc123", 1.5))

    def test_gfx_add_ungueltig_schreibt_nichts(self):
        for args in (["foo", "3", "5", "{}", "x"], ["schlagwort", "3", "5", "{", "x"], ["schlagwort", "5", "4", "{}", "x"],
                     ["schlagwort", "29", "31", "{}", "x"]):
            r = pe(self.proj, "gfx", "add", *args)
            self.assertEqual(r.returncode, 2, args)
            self.assertTrue(r.stderr.strip(), args)
        self.assertEqual(read_plan(self.proj)["version"], 1)

    def test_gfx_set_schuetzt_byUser(self):
        pe(self.proj, "gfx", "add", "zahl", "3", "5", '{"wert":"2900"}', "x", "--vom-nutzer")
        r = pe(self.proj, "gfx", "set", "e1", "start=4")
        self.assertIn("von Vladik", r.stdout)
        self.assertEqual(self.sw()[0]["start"], 3)
        pe(self.proj, "gfx", "set", "e1", "start=4", "params.wert=3000", "--vom-nutzer")
        g = self.sw()[0]
        self.assertEqual((g["start"], g["params"]["wert"], g["status"], g["byUser"]), (4, 3000, "angenommen", True))

    def test_gfx_remove_schuetzt_byUser(self):
        pe(self.proj, "gfx", "add", "zahl", "3", "5", "{}", "x", "--vom-nutzer")
        pe(self.proj, "gfx", "remove", "e1")
        self.assertEqual(len(self.sw()), 1)
        pe(self.proj, "gfx", "remove", "e1", "--vom-nutzer")
        self.assertEqual(len(self.sw()), 0)

    def test_clear_proposals_nur_offene_sw(self):
        pe(self.proj, "gfx", "add", "zahl", "3", "5", "{}", "offen")
        pe(self.proj, "gfx", "add", "zahl", "6", "8", "{}", "vom nutzer", "--vom-nutzer")
        pe(self.proj, "gfx", "clear-proposals")
        plan = read_plan(self.proj)
        self.assertEqual([g["note"] for g in plan["graphics"] if g.get("stil") == "sw"], ["vom nutzer"])
        self.assertEqual([g["id"] for g in plan["graphics"] if g.get("stil") != "sw"], ["g1"])  # alter Stil unberührt

    def test_zone_teilt_abschnitt(self):
        pe(self.proj, "zone", "10", "20", "oben")
        self.assertEqual(read_plan(self.proj)["untertitel"]["zonen"],
                         [{"start": 0.0, "end": 10.0, "pos": "unten"}, {"start": 10.0, "end": 20.0, "pos": "oben"},
                          {"start": 20.0, "end": 30.0, "pos": "unten"}])
        pe(self.proj, "zone", "15", "25", "unten")
        self.assertEqual(read_plan(self.proj)["untertitel"]["zonen"],
                         [{"start": 0.0, "end": 10.0, "pos": "unten"}, {"start": 10.0, "end": 15.0, "pos": "oben"},
                          {"start": 15.0, "end": 30.0, "pos": "unten"}])

    def test_snapshot_einblendungen_einmalig(self):
        pe(self.proj, "gfx", "add", "zahl", "3", "5", "{}", "erster")
        pe(self.proj, "snapshot-einblendungen")
        pe(self.proj, "gfx", "add", "zahl", "6", "8", "{}", "zweiter")
        pe(self.proj, "snapshot-einblendungen")
        snap = json.loads((self.proj / "einblendungen_claude.json").read_text())
        self.assertEqual([g["note"] for g in snap["graphics"]], ["erster"])


if __name__ == "__main__":
    unittest.main()
