import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyOps, withPlanLock } from "../../app/plan_store.mjs";

const fixture = () => ({ project: "P", duration: 10, version: 3, cuts: [
  { id: "c1", start: 1, end: 2, reason: "pause", active: true },
  { id: "c2", start: 4, end: 6, reason: "badtake", active: true },
] });
const byId = (plan, id) => plan.cuts.find((c) => c.id === id);

test("add legt manual-Schnitt mit byUser an", () => {
  const { plan, applied } = applyOps(fixture(), [{ op: "add", id: "u1", start: 7, end: 8 }]);
  assert.equal(applied, 1);
  assert.deepEqual(byId(plan, "u1"), { id: "u1", start: 7, end: 8, reason: "manual", active: true, byUser: true, reviewed: true });
});

test("applyOps verändert den Eingabeplan nicht", () => {
  const p = fixture();
  applyOps(p, [{ op: "set", id: "c2", start: 3 }]);
  assert.equal(byId(p, "c2").start, 4);
});

test("set klemmt auf 0..duration", () => {
  const c = byId(applyOps(fixture(), [{ op: "set", id: "c2", start: -3, end: 99 }]).plan, "c2");
  assert.equal(c.start, 0); assert.equal(c.end, 10);
  assert.equal(c.edited, true); assert.equal(c.byUser, true);
});

test("set an manual-Schnitt setzt kein edited", () => {
  const { plan } = applyOps(fixture(), [{ op: "add", id: "u1", start: 7, end: 8 }, { op: "set", id: "u1", end: 9 }]);
  assert.equal(byId(plan, "u1").end, 9); assert.equal(byId(plan, "u1").edited, undefined);
});

test("zu kurzer Schnitt wird verworfen", () => {
  const r = applyOps(fixture(), [{ op: "add", id: "u1", start: 3, end: 3.01 }]);
  assert.equal(r.skipped.length, 1); assert.equal(r.plan.cuts.length, 2);
  const r2 = applyOps(fixture(), [{ op: "set", id: "c2", start: 6.5 }]);
  assert.equal(r2.skipped.length, 1); assert.equal(byId(r2.plan, "c2").start, 4);
});

test("unbekannte id wird übersprungen", () => {
  const r = applyOps(fixture(), [{ op: "set", id: "c99", start: 1 }, { op: "active", id: "c98", value: false }]);
  assert.equal(r.skipped.length, 2); assert.equal(r.applied, 0);
  assert.deepEqual(r.plan.cuts, fixture().cuts);
});

test("vorhandene id bei add wird übersprungen", () => {
  assert.equal(applyOps(fixture(), [{ op: "add", id: "c1", start: 7, end: 8 }]).skipped.length, 1);
});

test("delete nur für eigene manual-Schnitte", () => {
  assert.equal(applyOps(fixture(), [{ op: "delete", id: "c2" }]).skipped.length, 1);
  const { plan } = applyOps(fixture(), [{ op: "add", id: "u1", start: 7, end: 8 }, { op: "delete", id: "u1" }]);
  assert.equal(byId(plan, "u1"), undefined);
});

test("active false setzt byUser und reviewed", () => {
  const c = byId(applyOps(fixture(), [{ op: "active", id: "c2", value: false }]).plan, "c2");
  assert.equal(c.active, false); assert.equal(c.byUser, true); assert.equal(c.reviewed, true);
});

test("reviewDone setzt Zeitstempel", () => {
  const now = new Date("2026-10-14T12:00:00Z");
  assert.equal(applyOps(fixture(), [{ op: "reviewDone" }], now).plan.reviewDone, "2026-10-14T12:00:00.000Z");
});

test("withPlanLock wartet auf freie Sperre und schreibt version+1", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plan-"));
  writeFileSync(join(dir, "schnitt.json"), JSON.stringify(fixture()));
  mkdirSync(join(dir, ".schnitt.lock"));
  const t0 = Date.now();
  setTimeout(() => rmdirSync(join(dir, ".schnitt.lock")), 100);
  const plan = await withPlanLock(dir, (p) => applyOps(p, [{ op: "active", id: "c1", value: false }]).plan);
  assert.ok(Date.now() - t0 >= 90);
  const disk = JSON.parse(readFileSync(join(dir, "schnitt.json"), "utf8"));
  assert.equal(disk.version, 4); assert.equal(disk.savedBy, "ui"); assert.equal(plan.version, 4);
  assert.equal(byId(disk, "c1").active, false);
  assert.equal(existsSync(join(dir, ".schnitt.lock")), false);
});

test("withPlanLock gibt Sperre auch bei Fehler frei", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plan-"));
  writeFileSync(join(dir, "schnitt.json"), JSON.stringify(fixture()));
  await assert.rejects(withPlanLock(dir, () => { throw new Error("x"); }));
  assert.equal(existsSync(join(dir, ".schnitt.lock")), false);
  assert.equal(JSON.parse(readFileSync(join(dir, "schnitt.json"), "utf8")).version, 3);
});

import { wholePlanPut } from "../../app/plan_store.mjs";

test("PUT der alten Oberfläche: Konflikt, wenn die Schnitt-Seite neuer gespeichert hat", () => {
  const disk = { ...fixture(), version: 7, savedBy: "schnitt" };
  assert.deepEqual(wholePlanPut(disk, { ...fixture(), version: 5 }), { conflict: 7 });
});

test("PUT der alten Oberfläche: Konflikt, wenn Claude neuer gespeichert hat", () => {
  assert.deepEqual(wholePlanPut({ ...fixture(), version: 7, savedBy: "claude" }, { ...fixture(), version: 7 }), { conflict: 7 });
});

test("PUT der alten Oberfläche auf eigenen Stand: Version zählt immer hoch", () => {
  const r = wholePlanPut({ ...fixture(), version: 9, savedBy: "ui" }, { ...fixture(), version: 4 });
  assert.equal(r.conflict, undefined);
  assert.equal(r.plan.version, 9); // withPlanLock macht daraus 10
});

test("withPlanLock speichert unter dem übergebenen Namen", async () => {
  const dir = mkdtempSync(join(tmpdir(), "plan-"));
  writeFileSync(join(dir, "schnitt.json"), JSON.stringify(fixture()));
  await withPlanLock(dir, (p) => p, "schnitt");
  assert.equal(JSON.parse(readFileSync(join(dir, "schnitt.json"), "utf8")).savedBy, "schnitt");
});
