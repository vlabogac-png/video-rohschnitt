// Gemeinsamer Zugriff auf schnitt.json – gleiches Sperr-Protokoll wie pipeline/plan_store.py:
// Sperre = Verzeichnis ".schnitt.lock" (mkdir ist atomar), Warten alle 20 ms, höchstens 3 s,
// Sperre älter als 10 s gilt als verwaist. Gespeichert wird atomar über schnitt.json.tmp + rename.
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export { applyOps } from "./public/schnitt-core.mjs";

const LOCK_NAME = ".schnitt.lock", WAIT = 20, TIMEOUT = 3000, STALE = 10000;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// PUT der alten Oberfläche (ganzer Plan). Hat seitdem jemand anderes gespeichert (Claude oder die
// Schnitt-Seite), gewinnt der neuere Stand auf der Platte → Konflikt. Sonst zählt die Version immer hoch.
export function wholePlanPut(disk, incoming) {
  if (disk.savedBy !== "ui" && (disk.version || 0) >= (incoming.version || 0)) return { conflict: disk.version };
  return { plan: { ...incoming, version: disk.version || 0 } };
}

async function acquire(lock) {
  const deadline = Date.now() + TIMEOUT;
  for (;;) {
    try { mkdirSync(lock); return; } catch (e) { if (e.code !== "EEXIST") throw e; }
    try { if (Date.now() - statSync(lock).mtimeMs > STALE) { rmdirSync(lock); continue; } } catch { continue; }
    if (Date.now() > deadline) throw new Error("Schnittplan gesperrt");
    await sleep(WAIT);
  }
}

// Plan unter der Sperre lesen, mit fn ändern und als savedBy "ui" speichern.
export async function withPlanLock(dir, fn, savedBy = "ui") {
  const lock = join(dir, LOCK_NAME), file = join(dir, "schnitt.json");
  await acquire(lock);
  try {
    const plan = fn(JSON.parse(readFileSync(file, "utf8")));
    plan.savedBy = savedBy; plan.savedAt = new Date().toISOString(); plan.version = (plan.version || 0) + 1;
    plan.cuts.sort((a, b) => a.start - b.start);
    writeFileSync(file + ".tmp", JSON.stringify(plan, null, 1));
    renameSync(file + ".tmp", file);
    return plan;
  } finally {
    try { rmdirSync(lock); } catch {}
  }
}
