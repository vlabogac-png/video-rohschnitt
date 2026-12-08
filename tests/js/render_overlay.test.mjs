import { test } from "node:test";
import assert from "node:assert/strict";
import { bildzeiten, cdpFrames } from "../../app/render_overlay.mjs";

test("bildzeiten 1 s bei 30 fps = 30 Zeiten ab 0", () => {
  const z = bildzeiten(1, 30);
  assert.equal(z.length, 30);
  assert.equal(z[0], 0);
  assert.ok(Math.abs(z[29] - 29 / 30) < 1e-9);
});

test("bildzeiten mindestens ein Bild", () => assert.equal(bildzeiten(0.01, 30).length, 1));

test("cdpFrames ruft Aufnahme je Zeit in Reihenfolge", async () => {
  const aufrufe = [];
  const bilder = await cdpFrames([0, 0.5, 1], async (t) => { aufrufe.push(t); return Buffer.from(String(t)); });
  assert.deepEqual(aufrufe, [0, 0.5, 1]);
  assert.deepEqual(bilder.map(String), ["0", "0.5", "1"]);
});
