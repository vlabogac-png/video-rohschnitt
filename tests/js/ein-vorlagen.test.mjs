import { test } from "node:test";
import assert from "node:assert/strict";
import { FARBEN, ICONS, TYPEN, ereignisse, sicheresSvg, vorlageHTML } from "../../app/public/ein-vorlagen.mjs";

const ctx = { base: "", platz: { x: 60, y: 870, w: 790, h: 280 } };
const ein = (type, params = {}, start = 0, end = 3) => ({ id: "e1", stil: "sw", type, start, end, params });

test("jede Vorlage rendert ohne Fehler", () => {
  for (const type of Object.keys(TYPEN)) {
    const html = vorlageHTML(ein(type), ctx);
    assert.equal(typeof html, "string", type);
    assert.ok(html.length > 0, type);
  }
  assert.equal(Object.keys(TYPEN).sort().join(","), "bild,broll,callout,checkliste,icon,liste,pfeil,schlagwort,vergleich,zahl");
});

test("nur erlaubte Farben", () => {
  const erlaubt = new Set(FARBEN.map((f) => f.toLowerCase()));
  for (const type of Object.keys(TYPEN)) {
    for (const hex of vorlageHTML(ein(type), ctx).match(/#[0-9a-f]{3,8}\b/gi) || []) assert.ok(erlaubt.has(hex.toLowerCase()), `${type}: ${hex}`);
  }
});

test("Text wird escaped", () => {
  const html = vorlageHTML(ein("schlagwort", { text: "<script>alert(1)</script>" }), ctx);
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("ereignisse checkliste 3 Punkte", () => {
  assert.deepEqual(ereignisse(ein("checkliste", { punkte: ["a", "b", "c"] }, 10, 13)), [0, 0.45, 0.9, 1.35, 3]);
});

test("ereignisse zahl mit zaehlen enthält 0.8", () => {
  const e = ereignisse(ein("zahl", { wert: 2900, zaehlen: true }));
  assert.ok(e.includes(0.8));
  assert.equal(e[0], 0);
  assert.equal(e.at(-1), 3);
});

test("ereignisse sind sortiert, eindeutig und innerhalb der Dauer", () => {
  for (const type of Object.keys(TYPEN)) {
    const e = ereignisse(ein(type, { punkte: ["a", "b", "c", "d", "e", "f", "g", "h"] }, 0, 1));
    assert.deepEqual(e, [...new Set(e)].sort((a, b) => a - b), type);
    assert.ok(e.every((t) => t >= 0 && t <= 1), type);
  }
});

test("sicheresSvg entfernt script und on*", () => {
  const s = sicheresSvg('<svg viewBox="0 0 120 120"><script>x</script><path d="M0 0 L10 10" onload="x" fill="red" style="x"/><foreignObject>y</foreignObject></svg>');
  assert.ok(!/script|onload|foreignObject|style=/i.test(s), s);
  assert.ok(s.includes('d="M0 0 L10 10"'));
  assert.ok(s.includes('fill="#191919"'));
});

test("ICONS enthält die 18 Namen", () => {
  for (const n of ["hantel", "teller", "uhr", "haus", "herz", "blitz", "buch", "waage", "kalender", "haken", "kreuz", "stern", "ziel", "wecker", "handy", "bett", "laufen", "glas"]) assert.ok(ICONS[n], n);
});

test("Icon mit eigenem SVG wird bereinigt", () => {
  const html = vorlageHTML(ein("icon", { svg: '<path d="M1 1" onclick="x"/>', text: "Neu" }), ctx);
  assert.ok(!html.includes("onclick"));
});

test("sicheresSvg nimmt einfache Anführungszeichen (Format im Prompt)", () => {
  const s = sicheresSvg("<svg viewBox='0 0 120 120'><path d='M10 10 L100 100' fill='none'/></svg>");
  assert.match(s, /viewBox="0 0 120 120"/);
  assert.match(s, /d="M10 10 L100 100"/);
});

test("Stil fein ist Standard, kräftig hat dicke Rahmen und harten Schatten", () => {
  const fein = vorlageHTML(ein("zahl", { wert: 5 }), ctx), standard = vorlageHTML(ein("zahl", { wert: 5 }), { ...ctx, stil: "fein" });
  const dick = vorlageHTML(ein("zahl", { wert: 5 }), { ...ctx, stil: "kraeftig" });
  assert.equal(fein, standard);
  assert.ok(!/border:6px/.test(fein) && !/12px 12px 0/.test(fein));
  assert.ok(/border:6px/.test(dick) && /12px 12px 0/.test(dick));
});

test("jede Vorlage rendert in beiden Stilen", () => {
  for (const stil of ["fein", "kraeftig"]) for (const type of Object.keys(TYPEN)) {
    assert.ok(vorlageHTML(ein(type), { ...ctx, stil }).length > 0, `${stil}/${type}`);
  }
});

test("fein: langes Schlagwort bleibt einzeilig und wird kleiner", () => {
  const kurz = vorlageHTML(ein("schlagwort", { text: "Konsum." }), ctx);
  const lang = vorlageHTML(ein("schlagwort", { text: "Storyboard zuerst und dann erst rendern" }), ctx);
  const px = (h) => Number(/font:700 (\d+)px\/\.98/.exec(h)[1]);
  assert.ok(/white-space:nowrap/.test(lang));
  assert.ok(px(lang) < px(kurz));
  assert.ok(px(lang) * 0.6 * "Storyboard zuerst und dann erst rendern".length <= ctx.platz.w + 1);
});
