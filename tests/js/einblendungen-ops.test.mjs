import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOps, inverseOps } from "../../app/public/schnitt-core.mjs";

const plan = () => ({ duration: 10, cuts: [], graphics: [
  { id: "e1", stil: "sw", type: "schlagwort", start: 2, end: 4, params: {}, status: "vorschlag" },
  { id: "g1", type: "keyword", start: 1, end: 2, params: {}, status: "angenommen" },
] });
const g = (p, id) => p.graphics.find((x) => x.id === id);

test("gfxStatus setzt Status und byUser", () => {
  const r = applyOps(plan(), [{ op: "gfxStatus", id: "e1", status: "angenommen" }]);
  assert.equal(r.applied, 1);
  assert.equal(g(r.plan, "e1").status, "angenommen");
  assert.equal(g(r.plan, "e1").byUser, true);
});

test("gfxStatus ignoriert alten Stil", () => {
  const r = applyOps(plan(), [{ op: "gfxStatus", id: "g1", status: "abgelehnt" }]);
  assert.equal(r.skipped.length, 1);
  assert.equal(g(r.plan, "g1").status, "angenommen");
});

test("gfxStatus nur gültige Werte", () => {
  assert.equal(applyOps(plan(), [{ op: "gfxStatus", id: "e1", status: "egal" }]).skipped.length, 1);
});

test("gfxSet klemmt und Mindestlänge 0,3 s", () => {
  const r = applyOps(plan(), [{ op: "gfxSet", id: "e1", start: -1, end: 99 }]);
  assert.deepEqual([g(r.plan, "e1").start, g(r.plan, "e1").end, g(r.plan, "e1").byUser], [0, 10, true]);
  const kurz = applyOps(plan(), [{ op: "gfxSet", id: "e1", end: 2.2 }]);
  assert.equal(kurz.skipped.length, 1);
  assert.equal(g(kurz.plan, "e1").end, 4);
});

test("stufeFertig setzt Zeitstempel", () => {
  const now = new Date("2026-10-16T10:00:00Z");
  assert.equal(applyOps(plan(), [{ op: "stufeFertig", stufe: "einblendungen" }], now).plan.stufen.einblendungen.fertig, "2026-10-16T10:00:00.000Z");
});

test("inverseOps gfxStatus und gfxSet", () => {
  assert.deepEqual(inverseOps(plan(), [{ op: "gfxStatus", id: "e1", status: "abgelehnt" }]), [{ op: "gfxStatus", id: "e1", status: "vorschlag" }]);
  assert.deepEqual(inverseOps(plan(), [{ op: "gfxSet", id: "e1", end: 5 }]), [{ op: "gfxSet", id: "e1", start: 2, end: 4 }]);
});

test("einStil setzt den Look, nur gültige Werte, rückgängig", () => {
  const p = plan();
  const r = applyOps(p, [{ op: "einStil", wert: "kraeftig" }]);
  assert.equal(r.plan.einStil, "kraeftig");
  assert.deepEqual(inverseOps(p, [{ op: "einStil", wert: "kraeftig" }]), [{ op: "einStil", wert: "fein" }]);
  const bad = applyOps(p, [{ op: "einStil", wert: "bunt" }]);
  assert.equal(bad.applied, 0);
  assert.equal(bad.skipped.length, 1);
});
