import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpQueue, cutForWord, inverseOps, keepRanges, keptDuration, lautheitModus, snapTime, tonZeile, wordCut } from "../../app/public/schnitt-core.mjs";

const c = (start, end, active = true, extra = {}) => ({ id: `c${start}`, start, end, reason: "badtake", active, ...extra });

test("keepRanges mit Überlappung", () => {
  assert.deepEqual(keepRanges(10, [c(1, 3), c(2, 4), c(3.5, 5), c(8, 9, false)]), [[0, 1], [5, 10]]);
});

test("keepRanges ignoriert Reste unter 0,02 s", () => {
  assert.deepEqual(keepRanges(10, [c(0.01, 3), c(3.01, 10)]), []);
});

test("keptDuration", () => assert.equal(keptDuration(10, [c(1, 3), c(2, 4)]), 7));

test("wordCut: Wortanfang in Pause, Wort bleibt", () => assert.equal(wordCut({ start: 1.8, end: 2.4 }, [c(1, 2.1)]), false));
test("wordCut: nur 50 ms übrig → geschnitten", () => assert.equal(wordCut({ start: 1.0, end: 2.05 }, [c(0, 2)]), true));
test("wordCut: aufgehobener Schnitt zählt nicht", () => assert.equal(wordCut({ start: 1, end: 2 }, [c(0, 3, false)]), false));
test("wordCut: zwei Schnitte decken das Wort", () => assert.equal(wordCut({ start: 1, end: 3 }, [c(0.5, 2), c(1.95, 4)]), true));

test("cutForWord nimmt größte Überlappung", () => {
  const a = c(0, 1.2), b = c(1.2, 5);
  assert.equal(cutForWord({ start: 1, end: 2 }, [a, b]), b);
  assert.equal(cutForWord({ start: 6, end: 7 }, [a, b]), null);
});

test("snapTime rastet auf Wortgrenze", () => {
  assert.equal(snapTime(2.03, { words: [{ start: 2.0, end: 2.5 }], rms: [], tol: 0.1, edge: "end" }), 2.0);
});

test("snapTime ohne Wort nimmt leisesten Frame", () => {
  const rms = Array(400).fill(-20); rms[205] = -60;
  assert.equal(snapTime(2.0, { words: [], rms, tol: 0.1, edge: "start" }), 2.05);
});

test("snapTime ohne Kandidat bleibt", () => assert.equal(snapTime(2.0, { words: [], rms: [], tol: 0.1, edge: "start" }), 2.0));

test("inverseOps set stellt alte Kanten her", () => {
  const plan = { cuts: [c(4, 6)] };
  assert.deepEqual(inverseOps(plan, [{ op: "set", id: "c4", end: 7 }]), [{ op: "set", id: "c4", start: 4, end: 6 }]);
});

test("inverseOps add/active/delete", () => {
  const plan = { cuts: [c(4, 6), { id: "u1", start: 7, end: 8, reason: "manual", active: true, byUser: true }] };
  assert.deepEqual(inverseOps(plan, [{ op: "add", id: "u2", start: 1, end: 2 }]), [{ op: "delete", id: "u2" }]);
  assert.deepEqual(inverseOps(plan, [{ op: "active", id: "c4", value: false }]), [{ op: "active", id: "c4", value: true }]);
  assert.deepEqual(inverseOps(plan, [{ op: "delete", id: "u1" }]), [{ op: "add", id: "u1", start: 7, end: 8 }]);
});

test("inverseOps mehrerer Ops in umgekehrter Reihenfolge", () => {
  const plan = { cuts: [c(4, 6)] };
  assert.deepEqual(inverseOps(plan, [{ op: "add", id: "u2", start: 1, end: 2 }, { op: "active", id: "c4", value: false }]),
    [{ op: "active", id: "c4", value: true }, { op: "delete", id: "u2" }]);
});

test("OpQueue behält Ops bei Fehler", async () => {
  const states = [], sent = [];
  let fail = true;
  const q = createOpQueue(async (ops) => { sent.push(ops); if (fail) { fail = false; throw new Error("weg"); } return { version: 2 }; },
    (s) => states.push(s), 10);
  q.push([{ op: "reviewDone" }]);
  await new Promise((ok) => setTimeout(ok, 60));
  assert.deepEqual(states, ["speichert", "fehler", "speichert", "gespeichert"]);
  assert.deepEqual(sent, [[{ op: "reviewDone" }], [{ op: "reviewDone" }]]);
});

test("OpQueue sendet nacheinander", async () => {
  let inFlight = 0, maxInFlight = 0;
  const q = createOpQueue(async () => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await new Promise((ok) => setTimeout(ok, 5)); inFlight--; return {}; },
    () => {}, 10);
  q.push([{ op: "a" }]); q.push([{ op: "b" }]); q.push([{ op: "c" }]);
  await new Promise((ok) => setTimeout(ok, 60));
  assert.equal(maxInFlight, 1);
});

import { applyOps as applyOpsCore } from "../../app/public/schnitt-core.mjs";

test("color-Op schaltet die Farboptimierung", () => {
  const plan = { duration: 10, cuts: [] };
  const an = applyOpsCore(plan, [{ op: "color", auto: true }]);
  assert.equal(an.applied, 1);
  assert.equal(an.plan.color.auto, true);
  assert.equal(plan.color, undefined);
  assert.equal(applyOpsCore(an.plan, [{ op: "color", auto: false }]).plan.color.auto, false);
});

test("ton-Op speichert die Lautstärke-Auswahl, Standard ist maximal", () => {
  const plan = { duration: 10, cuts: [] };
  assert.equal(lautheitModus(plan), "maximal");
  const r = applyOpsCore(plan, [{ op: "ton", lautheit: "normal" }]);
  assert.equal(r.applied, 1);
  assert.equal(r.plan.ton.lautheit, "normal");
  assert.equal(lautheitModus(r.plan), "normal");
  assert.equal(plan.ton, undefined);
  const falsch = applyOpsCore(plan, [{ op: "ton", lautheit: "laut" }]);
  assert.equal(falsch.applied, 0);
  assert.equal(falsch.skipped.length, 1);
});

test("inverseOps ton stellt die alte Auswahl her", () => {
  assert.deepEqual(inverseOps({ cuts: [] }, [{ op: "ton", lautheit: "normal" }]), [{ op: "ton", lautheit: "maximal" }]);
  assert.deepEqual(inverseOps({ cuts: [], ton: { lautheit: "normal" } }, [{ op: "ton", lautheit: "maximal" }]), [{ op: "ton", lautheit: "normal" }]);
});

test("inverseOps color stellt den alten Zustand her", () => {
  assert.deepEqual(inverseOps({ cuts: [] }, [{ op: "color", auto: true }]), [{ op: "color", auto: false }]);
  assert.deepEqual(inverseOps({ cuts: [], color: { auto: true } }, [{ op: "color", auto: false }]), [{ op: "color", auto: true }]);
});

test("tonZeile fasst das Render-Protokoll für die Statuszeile zusammen", () => {
  const log = "frame= 100 time=00:00:54.70\rTon: maximal, -29.37 LUFS → -13.02 LUFS, True Peak -2.17 dBTP (Limiter …)\nKopie: x\nfertig: y\n";
  assert.equal(tonZeile(log), "Ton: maximal, −13,0 LUFS");
  assert.equal(tonZeile("Ton: normal, -29.4 LUFS → -14.27 LUFS, True Peak -1.50 dBTP (dynamic)\n"), "Ton: normal, −14,3 LUFS");
  assert.equal(tonZeile("Ton: maximal ergab nur -16.43 LUFS – nehme normal\nTon: normal, -27.33 LUFS → -14.34 LUFS, True Peak -1.50 dBTP\n"),
    "Ton: normal, −14,3 LUFS (maximal klang hier nicht sauber)");
  assert.equal(tonZeile("Ton: still – keine Lautheitsangleichung\n"), "Ton: still");
  assert.equal(tonZeile("fertig: y"), "");
});
