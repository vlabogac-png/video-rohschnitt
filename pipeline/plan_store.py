"""Gemeinsamer Zugriff auf schnitt.json für alle Schreiber (Claude-Skripte und Server).

Sperre = Verzeichnis LOCK_NAME im Projektordner (mkdir ist atomar, auch aus Node nutzbar).
Warten alle 20 ms, höchstens 3 s; eine Sperre älter als 10 s gilt als verwaist.
Gespeichert wird atomar über schnitt.json.tmp + rename.
"""
import datetime
import json
import os
import re
import time
from contextlib import contextmanager
from pathlib import Path

LOCK_NAME = ".schnitt.lock"
WAIT, TIMEOUT, STALE = 0.02, 3.0, 10.0


def read_plan(proj: Path) -> dict:
    return json.loads((Path(proj) / "schnitt.json").read_text())


def _acquire(lock: Path):
    deadline = time.time() + TIMEOUT
    while True:
        try:
            lock.mkdir()
            return
        except FileExistsError:
            try:
                if time.time() - lock.stat().st_mtime > STALE:
                    lock.rmdir()
                    continue
            except FileNotFoundError:
                continue
            if time.time() > deadline:
                raise TimeoutError(f"Schnittplan gesperrt: {lock}")
            time.sleep(WAIT)


def write_plan(proj: Path, plan: dict, saved_by: str):
    plan["savedBy"] = saved_by
    plan["savedAt"] = datetime.datetime.now().isoformat()
    plan["version"] = plan.get("version", 0) + 1
    plan["cuts"].sort(key=lambda c: c["start"])
    tmp = Path(proj) / "schnitt.json.tmp"
    tmp.write_text(json.dumps(plan, ensure_ascii=False, indent=1))
    os.replace(tmp, Path(proj) / "schnitt.json")


@contextmanager
def edit_plan(proj: Path, saved_by: str = "claude"):
    lock = Path(proj) / LOCK_NAME
    _acquire(lock)
    try:
        plan = read_plan(proj)
        yield plan
        write_plan(proj, plan, saved_by)
    finally:
        try:
            lock.rmdir()
        except FileNotFoundError:
            pass


def new_cut_id(plan: dict) -> str:
    nums = [int(m.group(1)) for c in plan["cuts"] if (m := re.fullmatch(r"c(\d+)", str(c.get("id", ""))))]
    return f"c{max(nums, default=0) + 1}"
