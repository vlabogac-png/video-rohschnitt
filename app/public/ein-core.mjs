// Reine Logik der Einblendungs-Stufe: Original- ↔ Ergebniszeit, Veränderungen und Lücken (2-Sekunden-Regel),
// Untertitel-Zonen und Platzierung. Im Browser, im Render (Node) und in Tests nutzbar.
import { ereignisse } from "./ein-vorlagen.mjs";

const r3 = (t) => Math.round(t * 1000) / 1000;
export const MAX_LUECKE = 2.0;
// Untertitel-Bereich bei 1080×1920 (unten über der Brust bzw. oben), Platz für zwei Zeilen.
// Bewusst schmal: bei Vladiks Bildaufbau (großer Kopf) bliebe sonst unter dem Kinn kein Band für Grafiken.
export const ZONEN_Y = { unten: { y: 1250, h: 220 }, oben: { y: 280, h: 220 } };
const BEREICH = [260, 1520];             // Instagram verdeckt oben ~260 px, unten ~400 px
const X = 60, BREITE = 960;              // waagerecht mittig (Vladik: Einblendungen komplett mittig, 17.10.2026)
const GESICHT_RAND = 20, MIN_BAND = 180, STANDARD_H = 260;

// Originalzeit → Zeit im geschnittenen Video; null, wenn t in einem Schnitt liegt (wie captions.to_output_time)
export function ergebnisZeit(t, keep) {
  let off = 0;
  for (const [a, b] of keep) {
    if (t < a) return null;
    if (t <= b) return r3(off + t - a);
    off += b - a;
  }
  return null;
}

// Sichtbarer Abschnitt einer Einblendung im Ergebnis; null, wenn sie ganz in Schnitten liegt
export function sichtbar(g, keep) {
  let off = 0, start = null, end = null;
  for (const [a, b] of keep) {
    const s = Math.max(a, g.start), e = Math.min(b, g.end);
    if (e > s) {
      if (start === null) start = off + s - a;
      end = off + e - a;
    }
    off += b - a;
  }
  return start === null ? null : { start: r3(start), end: r3(end) };
}

const aktivSw = (g) => g.stil === "sw" && g.status !== "abgelehnt";

// Alle Zeitpunkte (Ergebniszeit), an denen sich etwas ändert: Videostart, Schnittstellen,
// Start/Ende/Animationsschritte von Einblendungen, deutliche Bewegung im Bild
export function veraenderungen({ keep, einblendungen = [], bewegung = [] }) {
  const z = [0];
  let off = 0;
  keep.forEach(([a, b], i) => { off += b - a; if (i < keep.length - 1) z.push(off); });
  for (const g of einblendungen.filter(aktivSw)) {
    const s = sichtbar(g, keep);
    if (!s) continue;
    z.push(s.start, s.end);
    for (const e of ereignisse(g)) { const t = ergebnisZeit(g.start + e, keep); if (t !== null) z.push(t); }
  }
  for (const t of bewegung) { const o = ergebnisZeit(t, keep); if (o !== null) z.push(o); }
  return [...new Set(z.map(r3))].sort((a, b) => a - b);
}

// Strecken ohne Veränderung, die länger als max dauern (inkl. Anfang und Ende des Videos)
export function luecken(zeiten, dauer, max = MAX_LUECKE) {
  const pkt = [...new Set([0, ...zeiten.filter((t) => t >= 0 && t <= dauer), dauer].map(r3))].sort((a, b) => a - b);
  const out = [];
  for (let i = 1; i < pkt.length; i++) {
    const d = r3(pkt[i] - pkt[i - 1]);
    if (d > max + 1e-9) out.push({ start: pkt[i - 1], end: pkt[i], dauer: d });
  }
  return out;
}

export function zoneBei(t, zonen) {
  return (zonen || []).find((z) => t >= z.start && t < z.end)?.pos || "unten";
}

const minus = (stuecke, [a, b]) => stuecke.flatMap(([s, e]) => (b <= s || a >= e ? [[s, e]] : [[s, Math.min(e, a)], [Math.max(s, b), e]].filter(([x, y]) => y > x)));

// Freie waagerechte Bänder: ohne Instagram-Ränder, Gesicht (±20 px) und Untertitel-Zone zum Zeitpunkt t
export function freieBaender(t, gesicht, zonen) {
  let frei = [BEREICH];
  frei = minus(frei, [gesicht.y - GESICHT_RAND, gesicht.y + gesicht.h + GESICHT_RAND]);
  const z = ZONEN_Y[zoneBei(t, zonen)];
  frei = minus(frei, [z.y, z.y + z.h]);
  return frei.filter(([a, b]) => b - a >= MIN_BAND).map(([a, b]) => ({ y: Math.round(a), h: Math.round(b - a) }));
}

const schneidet = (y, h, a, b) => y < b && y + h > a;

// Platz einer Einblendung: fester y-Wert (params.y) oder das größte freie Band zum Start
export function platzFuer(g, gesicht, zonen) {
  const p = g.params || {}, zone = ZONEN_Y[zoneBei(g.start, zonen)];
  const konflikt = (y, h) => schneidet(y, h, gesicht.y, gesicht.y + gesicht.h) ? "gesicht"
    : schneidet(y, h, zone.y, zone.y + zone.h) ? "untertitel" : null;
  if (Number.isFinite(p.y)) {
    const h = Number.isFinite(p.h) ? p.h : STANDARD_H;
    return { x: X, y: p.y, w: BREITE, h, konflikt: konflikt(p.y, h) };
  }
  const baender = freieBaender(g.start, gesicht, zonen);
  if (baender.length) {
    // Bevorzugt über dem Kopf (Look wie im Mexiko-Reel), sonst das größte freie Band; der Instagram-Rand (BEREICH) bleibt tabu
    const groesstes = (liste) => liste.reduce((m, x) => (x.h > m.h ? x : m));
    const oben = baender.filter((b) => b.y + b.h <= gesicht.y);
    const b = oben.length ? groesstes(oben) : groesstes(baender);
    return { x: X, y: b.y, w: BREITE, h: b.h, konflikt: null };
  }
  // kein freier Platz: oben oder unten, je nachdem was das Gesicht weniger überdeckt
  const ueberdeckung = (y) => Math.max(0, Math.min(y + STANDARD_H, gesicht.y + gesicht.h) - Math.max(y, gesicht.y));
  const y = [BEREICH[0], BEREICH[1] - STANDARD_H].reduce((m, x) => (ueberdeckung(x) < ueberdeckung(m) ? x : m));
  return { x: X, y, w: BREITE, h: STANDARD_H, konflikt: "kein-platz" };
}
