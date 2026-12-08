import { test } from "node:test";
import assert from "node:assert/strict";
import { ZONEN_Y, ergebnisZeit, freieBaender, luecken, platzFuer, sichtbar, veraenderungen, zoneBei } from "../../app/public/ein-core.mjs";

const keep = [[0, 2], [5, 10]];
const gesicht = { x: 300, y: 250, w: 480, h: 600 };

test("ergebnisZeit", () => {
  assert.equal(ergebnisZeit(1, keep), 1);
  assert.equal(ergebnisZeit(3, keep), null);
  assert.equal(ergebnisZeit(6, keep), 3);
});

test("sichtbar teilweise geschnitten", () => {
  assert.deepEqual(sichtbar({ start: 1, end: 6 }, keep), { start: 1, end: 3 });
});

test("sichtbar ganz im Schnitt null", () => {
  assert.equal(sichtbar({ start: 2.5, end: 4.5 }, keep), null);
});

test("luecken findet 2,6 s", () => {
  assert.deepEqual(luecken([0, 1, 3.6, 5], 5), [{ start: 1, end: 3.6, dauer: 2.6 }]);
});

test("luecken am Ende", () => {
  assert.deepEqual(luecken([0, 1], 4), [{ start: 1, end: 4, dauer: 3 }]);
});

test("luecken genau 2 s ist keine Lücke", () => {
  assert.deepEqual(luecken([0, 2, 4], 4), []);
});

test("veraenderungen enthält Schnittstelle und Listenpunkte", () => {
  const ein = [{ id: "e1", stil: "sw", type: "checkliste", start: 5.5, end: 8.5, status: "vorschlag", params: { punkte: ["a", "b"] } }];
  const z = veraenderungen({ keep, einblendungen: ein, bewegung: [] });
  assert.ok(z.includes(2), "Schnittstelle bei Ergebniszeit 2");
  for (const t of [2.5, 2.95, 3.4, 5.5]) assert.ok(z.includes(t), `Ereignis ${t} in ${z}`);
});

test("veraenderungen ignoriert abgelehnte und alten Stil, rechnet Bewegung um", () => {
  const ein = [{ id: "e1", stil: "sw", type: "schlagwort", start: 6, end: 7, status: "abgelehnt" }, { id: "g1", type: "keyword", start: 6, end: 7 }];
  assert.deepEqual(veraenderungen({ keep, einblendungen: ein, bewegung: [3, 6.5] }), [0, 2, 3.5]);
});

test("zoneBei Standard unten", () => {
  assert.equal(zoneBei(5, undefined), "unten");
  assert.equal(zoneBei(5, [{ start: 0, end: 10, pos: "oben" }]), "oben");
});

test("freieBaender Untertitel unten", () => {
  assert.deepEqual(freieBaender(0, gesicht, []), [{ y: 870, h: 380 }]);
});

test("freieBaender Untertitel oben", () => {
  assert.deepEqual(freieBaender(0, gesicht, [{ start: 0, end: 100, pos: "oben" }]), [{ y: 870, h: 650 }]);
});

test("platzFuer ohne y nimmt freies Band", () => {
  assert.deepEqual(platzFuer({ start: 0, params: {} }, gesicht, []), { x: 60, y: 870, w: 960, h: 380, konflikt: null });
});

test("platzFuer mit y in Untertitelzone meldet Konflikt", () => {
  assert.equal(platzFuer({ start: 0, params: { y: 1200 } }, gesicht, []).konflikt, "untertitel");
  assert.equal(platzFuer({ start: 0, params: { y: 400 } }, gesicht, []).konflikt, "gesicht");
});

test("platzFuer ohne Platz", () => {
  assert.equal(platzFuer({ start: 0, params: {} }, { x: 0, y: 0, w: 1080, h: 1920 }, []).konflikt, "kein-platz");
});

test("ZONEN_Y", () => assert.deepEqual(ZONEN_Y, { unten: { y: 1250, h: 220 }, oben: { y: 280, h: 220 } }));

test("platzFuer bevorzugt das Band über dem Kopf, auch wenn unten mehr Platz ist", () => {
  const kopf = { x: 300, y: 600, w: 480, h: 300 };
  const p = platzFuer({ start: 0, params: {} }, kopf, []);
  assert.equal(p.y, 260);            // direkt am oberen Instagram-Rand, nicht darüber
  assert.equal(p.h, 320);
  assert.ok(freieBaender(0, kopf, []).some((b) => b.y > 900 && b.h > p.h)); // unten wäre mehr Platz
});

test("platzFuer bleibt im erlaubten Bereich (Instagram-Ränder)", () => {
  for (const y of [300, 500, 700, 900]) {
    const p = platzFuer({ start: 0, params: {} }, { x: 300, y, w: 480, h: 400 }, []);
    assert.ok(p.y >= 260 && p.y + p.h <= 1520, `y=${y}: ${p.y}+${p.h}`);
  }
});
