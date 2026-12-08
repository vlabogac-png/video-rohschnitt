import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

PIPE = Path(__file__).resolve().parents[2] / "pipeline"
sys.path.insert(0, str(PIPE))

from build_cutplan import FILLERS  # noqa: E402
from plan_store import edit_plan, new_cut_id, read_plan  # noqa: E402


def run_script(name, proj, *args):
    r = subprocess.run([sys.executable, str(PIPE / name), str(proj), *args], capture_output=True, text=True)
    if r.returncode != 0:
        raise AssertionError(r.stdout + r.stderr)
    return r.stdout


class PlanStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.proj = Path(self.tmp.name) / "P"
        self.proj.mkdir()
        plan = {"project": "P", "duration": 10.0, "transcript": "filler", "version": 1, "cuts": [
            {"id": "c1", "start": 1.0, "end": 2.0, "reason": "pause", "active": True},
            {"id": "c2", "start": 4.0, "end": 6.0, "reason": "badtake", "active": True, "byUser": True},
        ]}
        (self.proj / "schnitt.json").write_text(json.dumps(plan))
        (self.proj / "silence.json").write_text(json.dumps({"pauses": [], "rms_db": [-30.0] * 1000}))

    def tearDown(self):
        self.tmp.cleanup()

    def test_edit_plan_erhoeht_version_und_setzt_savedBy(self):
        with edit_plan(self.proj) as p:
            p["cuts"].append({"id": "c9", "start": 1, "end": 2, "reason": "badtake", "active": True})
        d = read_plan(self.proj)
        self.assertEqual(d["version"], 2)
        self.assertEqual(d["savedBy"], "claude")
        self.assertFalse((self.proj / ".schnitt.lock").exists())

    def test_fehler_im_block_speichert_nicht_und_gibt_sperre_frei(self):
        with self.assertRaises(RuntimeError):
            with edit_plan(self.proj) as p:
                p["cuts"] = []
                raise RuntimeError("x")
        self.assertEqual(len(read_plan(self.proj)["cuts"]), 2)
        self.assertFalse((self.proj / ".schnitt.lock").exists())

    def test_sperre_blockiert_bis_timeout(self):
        (self.proj / ".schnitt.lock").mkdir()
        with self.assertRaises(TimeoutError):
            with edit_plan(self.proj):
                pass

    def test_verwaiste_sperre_wird_entfernt(self):
        lock = self.proj / ".schnitt.lock"
        lock.mkdir()
        os.utime(lock, (time.time() - 20, time.time() - 20))
        with edit_plan(self.proj):
            pass

    def test_new_cut_id_nimmt_groesste_zahl(self):
        self.assertEqual(new_cut_id({"cuts": [{"id": "c3"}, {"id": "u1x"}, {"id": "c12"}]}), "c13")

    def test_remove_ueberspringt_byUser(self):
        out = run_script("plan_edit.py", self.proj, "remove", "c1", "c2")
        self.assertEqual([c["id"] for c in read_plan(self.proj)["cuts"]], ["c2"])
        self.assertIn("c2", out)

    def test_reason_ueberspringt_byUser(self):
        run_script("plan_edit.py", self.proj, "reason", "badtake", "pause")
        self.assertEqual([c["id"] for c in read_plan(self.proj)["cuts"]], ["c2"])

    def test_rebuild_pauses_behaelt_byUser(self):
        plan = read_plan(self.proj)
        plan["cuts"].append({"id": "c3", "start": 7.0, "end": 8.0, "reason": "pause", "active": False, "byUser": True})
        (self.proj / "schnitt.json").write_text(json.dumps(plan))
        (self.proj / "silence.json").write_text(json.dumps({"pauses": [{"start": 0.0, "end": 0.5}, {"start": 9.0, "end": 10.0}],
                                                            "rms_db": [-30.0] * 1000}))
        run_script("build_cutplan.py", self.proj, "--pauses")
        cuts = read_plan(self.proj)["cuts"]
        ids = [c["id"] for c in cuts]
        self.assertNotIn("c1", ids)  # alte Claude-Pause ersetzt
        c3 = next(c for c in cuts if c["id"] == "c3")
        self.assertFalse(c3["active"])
        self.assertEqual(len(set(ids)), len(ids))
        self.assertEqual(sum(1 for c in cuts if c["reason"] == "pause"), 3)

    def test_rebuild_pauses_bringt_aufgehobene_und_gekuerzte_pausen_nicht_zurueck(self):
        plan = read_plan(self.proj)
        plan["cuts"] += [{"id": "c3", "start": 7.0, "end": 8.0, "reason": "pause", "active": False, "byUser": True},
                         {"id": "c4", "start": 3.0, "end": 3.6, "reason": "pause", "active": True, "byUser": True}]
        (self.proj / "schnitt.json").write_text(json.dumps(plan))
        # silence.json enthält genau die Pausen, die Vladik aufgehoben bzw. gekürzt hat
        (self.proj / "silence.json").write_text(json.dumps({"pauses": [{"start": 1.0, "end": 2.0}, {"start": 3.0, "end": 3.9},
                                                                       {"start": 7.0, "end": 8.0}], "rms_db": [-30.0] * 1000}))
        run_script("build_cutplan.py", self.proj, "--pauses")
        cuts = read_plan(self.proj)["cuts"]
        aktiv_7_8 = [c for c in cuts if c["active"] and c["start"] < 8.0 and c["end"] > 7.0]
        self.assertEqual(aktiv_7_8, [])
        self.assertEqual([(c["start"], c["end"]) for c in cuts if c["reason"] == "pause" and c["active"] and c["start"] < 3.9 and c["end"] > 3.0],
                         [(3.0, 3.6)])

    def test_rebuild_pauses_behaelt_ids_unveraenderter_pausen(self):
        (self.proj / "silence.json").write_text(json.dumps({"pauses": [{"start": 1.0, "end": 2.0}], "rms_db": [-30.0] * 1000}))
        run_script("build_cutplan.py", self.proj, "--pauses")
        self.assertIn("c1", [c["id"] for c in read_plan(self.proj)["cuts"]])

    def test_rebuild_pauses_keine_doppelte_id_bei_wiederverwendung(self):
        plan = read_plan(self.proj)
        plan["cuts"].append({"id": "c3", "start": 9.0, "end": 10.0, "reason": "pause", "active": True})
        (self.proj / "schnitt.json").write_text(json.dumps(plan))
        (self.proj / "silence.json").write_text(json.dumps({"pauses": [{"start": 0.2, "end": 0.5}, {"start": 9.0, "end": 10.0}],
                                                            "rms_db": [-30.0] * 1000}))
        run_script("build_cutplan.py", self.proj, "--pauses")
        ids = [c["id"] for c in read_plan(self.proj)["cuts"]]
        self.assertEqual(len(set(ids)), len(ids), ids)

    def test_um_ist_kein_fuellwort(self):
        self.assertNotIn("um", FILLERS)
        self.assertNotIn("em", FILLERS)

    def test_snapshot_und_review_done(self):
        run_script("plan_edit.py", self.proj, "snapshot")
        self.assertTrue((self.proj / "schnitt_claude.json").exists())
        run_script("plan_edit.py", self.proj, "review-done")
        self.assertIn("reviewDone", read_plan(self.proj))


if __name__ == "__main__":
    unittest.main()
