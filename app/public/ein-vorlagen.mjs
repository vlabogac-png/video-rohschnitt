// Einblendungs-Vorlagen im S/W-Stil (Vorlage: Vladiks Logo-Ideen – geometrische Linien, Inter, nur Schwarz/Weiß/Grau).
// Eine Quelle für die Vorschau auf der Seite UND den Render (einblendung-render.html + Chrome).
// Bühne 1080 × 1920 px. Animationen nur als CSS-Animationen ab Zeit 0, damit Vorschau und Render
// sie über document.getAnimations() auf jede Bildzeit stellen können.

export const FARBEN = ["#191919", "#ffffff", "#f7f7f5", "#e9e9e7", "#6f6e69"];
const [INK, WEISS, FLAECHE, LINIE, GRAU] = FARBEN;
const SCHRITT = 0.45; // Abstand zwischen Listenpunkten (s)
const ZAEHLEN = 0.8, ZEICHNEN = 0.6, ZWEITER = 0.45;

export const TYPEN = {
  schlagwort: { name: "Schlagwort", statisch: false, defaults: { text: "SCHLAGWORT", unter: "" } },
  zahl: { name: "Zahl", statisch: false, defaults: { wert: 100, einheit: "", zaehlen: false } },
  checkliste: { name: "Checkliste", statisch: false, defaults: { titel: "", punkte: ["Erstens", "Zweitens", "Drittens"] } },
  callout: { name: "Hinweis", statisch: false, defaults: { text: "Kurzer Hinweis", icon: "blitz" } },
  liste: { name: "Liste", statisch: false, defaults: { titel: "", punkte: ["Erstens", "Zweitens", "Drittens"] } },
  vergleich: { name: "Vergleich", statisch: false, defaults: { links: "Vorher", rechts: "Nachher" } },
  icon: { name: "Icon", statisch: false, defaults: { name: "ziel", text: "" } },
  pfeil: { name: "Pfeil", statisch: false, defaults: { text: "", richtung: "unten" } },
  bild: { name: "Bild", statisch: true, defaults: { karte: false, text: "" } },
  broll: { name: "B-Roll", statisch: true, defaults: {} },
};

// Linien-Icons auf einem 120er-Raster (Striche über CSS: 7 px, eckig). Klasse "voll" = gefüllte Fläche.
export const ICONS = {
  hantel: '<path d="M30 60 H90"/><rect x="18" y="36" width="12" height="48"/><rect x="90" y="36" width="12" height="48"/><path d="M8 48 V72 M112 48 V72"/>',
  teller: '<circle cx="60" cy="62" r="40"/><circle cx="60" cy="62" r="24"/><path d="M14 16 V44 M8 16 V32 M20 16 V32"/><path d="M106 16 V60"/>',
  uhr: '<circle cx="60" cy="60" r="46"/><path d="M60 30 V60 H82"/>',
  haus: '<path d="M14 100 H106 M28 100 V58 L60 28 L92 58 V100 M52 100 V78 H68 V100"/>',
  herz: '<path d="M60 98 L18 56 C6 42 14 18 34 18 C46 18 54 26 60 36 C66 26 74 18 86 18 C106 18 114 42 102 56 Z"/>',
  blitz: '<path d="M68 10 L30 66 H58 L50 110 L90 50 H62 Z"/>',
  buch: '<path d="M60 30 C46 22 28 20 12 24 V96 C28 92 46 94 60 102 C74 94 92 92 108 96 V24 C92 20 74 22 60 30 Z M60 30 V102"/>',
  waage: '<path d="M60 18 V100 M34 100 H86 M22 34 H98"/><path d="M22 34 L8 68 H36 Z M98 34 L84 68 H112 Z"/>',
  kalender: '<rect x="14" y="24" width="92" height="82"/><path d="M14 46 H106 M38 12 V34 M82 12 V34"/><rect class="voll" x="34" y="62" width="14" height="14"/>',
  haken: '<path d="M18 62 L48 92 L104 30"/>',
  kreuz: '<path d="M24 24 L96 96 M96 24 L24 96"/>',
  stern: '<path d="M60 10 L68.5 51.5 L110 60 L68.5 68.5 L60 110 L51.5 68.5 L10 60 L51.5 51.5 Z"/>',
  ziel: '<circle cx="60" cy="60" r="46"/><circle cx="60" cy="60" r="26"/><circle class="voll" cx="60" cy="60" r="8"/>',
  wecker: '<circle cx="60" cy="64" r="38"/><path d="M60 44 V64 H76 M20 30 L36 16 M100 30 L84 16 M34 98 L26 110 M86 98 L94 110"/>',
  handy: '<rect x="34" y="10" width="52" height="100" rx="8"/><path d="M52 94 H68"/>',
  bett: '<path d="M10 92 V30 M10 70 H110 V92 M10 54 H44 V70 M44 54 H110 V70"/>',
  laufen: '<circle class="voll" cx="70" cy="20" r="10"/><path d="M64 36 L50 66 L72 80 L66 108 M50 66 L30 98 M58 44 L80 58 L98 50 M58 44 L36 50 L24 66"/>',
  glas: '<path d="M28 14 H92 L82 108 H38 Z M32 48 C46 40 60 56 88 46"/>',
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const r3 = (t) => Math.round(t * 1000) / 1000;
// Zeitpunkt (s ab Start) für Listenpunkt i: params.zeiten[i], sonst gleichmäßig im Abstand SCHRITT
const punktZeit = (p, i) => r3(Array.isArray(p.zeiten) && Number.isFinite(p.zeiten[i]) ? p.zeiten[i] : (i + 1) * SCHRITT);
const dauerVon = (g) => r3(g.end - g.start);
const params = (g) => ({ ...(TYPEN[g.type]?.defaults || {}), ...(g.params || {}) });

// Zeitpunkte (s ab Start der Einblendung), an denen sich sichtbar etwas ändert – für die 2-Sekunden-Regel.
export function ereignisse(g) {
  const d = dauerVon(g), p = params(g), t = [0, d];
  if (g.type === "checkliste" || g.type === "liste") (p.punkte || []).forEach((_, i) => t.push(punktZeit(p, i)));
  if (g.type === "zahl" && p.zaehlen) t.push(ZAEHLEN);
  if (g.type === "icon" || g.type === "pfeil") t.push(ZEICHNEN);
  if (g.type === "vergleich") t.push(p.zweiterNach ?? ZWEITER);
  return [...new Set(t.map(r3))].filter((x) => x >= 0 && x <= d).sort((a, b) => a - b);
}

// SVG von Claude bereinigen: nur einfache Formen, keine Skripte/Events/Styles, Farben auf Tinte/Weiß/none.
const SVG_TAGS = new Set(["path", "circle", "rect", "line", "polyline", "polygon", "g"]);
const SVG_ATTR = new Set(["d", "cx", "cy", "r", "x", "y", "width", "height", "x1", "y1", "x2", "y2", "points", "fill", "stroke", "stroke-width", "transform", "rx", "class"]);
export function sicheresSvg(svg) {
  const roh = String(svg || "").replace(/<(script|style|foreignObject)\b[\s\S]*?<\/\1\s*>/gi, "");
  const vb = /viewBox\s*=\s*["']([\d.\s-]+)["']/i.exec(roh)?.[1] || "0 0 120 120";
  let innen = "";
  for (const m of roh.matchAll(/<\s*(\/?)\s*([a-zA-Z]+)([^>]*?)(\/?)\s*>/g)) {
    const [, zu, tag, attrs, selbst] = m, name = tag.toLowerCase();
    if (!SVG_TAGS.has(name)) continue;
    if (zu) { innen += `</${name}>`; continue; }
    let a = "";
    for (const [, k, v1, v2] of attrs.matchAll(/([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const key = k.toLowerCase(), v = v1 ?? v2;
      if (!SVG_ATTR.has(key)) continue;
      let val = v;
      if (key === "fill" || key === "stroke") val = v === "none" ? "none" : /^(#fff|#ffffff|white)$/i.test(v) ? WEISS : INK;
      if (key === "class" && v !== "voll") continue;
      a += ` ${key}="${esc(val)}"`;
    }
    innen += `<${name}${a}${selbst ? "/" : ""}>`;
  }
  return `<svg viewBox="${esc(vb)}" xmlns="http://www.w3.org/2000/svg">${innen}</svg>`;
}

function iconSvg(p, px) {
  const svg = p.svg ? sicheresSvg(p.svg) : `<svg viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg">${ICONS[p.name] || ICONS.ziel}</svg>`;
  // pathLength=1 auf jeder Form, damit sich die Linien in ZEICHNEN Sekunden zeichnen lassen
  return svg.replace(/<svg /, `<svg class="ein-icon" width="${px}" height="${px}" `).replace(/<(path|circle|rect|line|polyline|polygon)(?=[\s/>])/g, '<$1 pathLength="1"');
}

const box = (platz, innen) =>
  `<div class="ein" style="position:absolute;left:${platz.x}px;top:${platz.y}px;width:${platz.w}px;height:${platz.h}px;display:flex;align-items:center;justify-content:center">${innen}</div>`;
const karte = `background:${WEISS};color:${INK};border:6px solid ${INK};border-radius:18px;box-shadow:12px 12px 0 ${INK};`;
const notion = `background:${WEISS};color:${INK};border-radius:16px;box-shadow:0 10px 40px rgba(25,25,25,.28);`;

// Stil „fein“ (Vorbild: Mexiko-Reel): flache helle Karten mit weichem Schatten, kleine graue Beschriftungen,
// feine runde Linien-Piktogramme, Schlagworte direkt im Bild. Stil „kraeftig“ ist der ursprüngliche Look mit dicken Rahmen.
export const STILE = { fein: "Fein", kraeftig: "Kräftig" };
const PAPIER = FLAECHE;
const flach = `background:${PAPIER};color:${INK};border-radius:18px;box-shadow:0 20px 60px rgba(0,0,0,.18);`;
const etikett = (t, extra = "") => `<div style="font:700 24px/1 Inter,sans-serif;letter-spacing:.18em;text-transform:uppercase;color:${GRAU};${extra}">${esc(t)}</div>`;
const boxFein = (platz, innen) => box(platz, innen).replace('class="ein"', 'class="ein ein-fein"');

function feinHTML(g, p, platz, ctx) {
  switch (g.type) {
    case "schlagwort":
      return boxFein(platz, `<div class="ein-auf" style="text-align:center;max-width:100%">
        ${p.unter ? `<div class="ein-pille" style="display:inline-block;font:700 30px/1 Inter,sans-serif;letter-spacing:.18em;text-transform:uppercase;color:${PAPIER};background:${INK};padding:16px 22px;border-radius:6px;margin-bottom:22px">${esc(p.unter)}</div>` : ""}
        <div class="ein-wort" style="font:700 ${Math.min(112, Math.floor(platz.w / (Math.max(String(p.text).length, 1) * 0.6)))}px/.98 Inter,sans-serif;letter-spacing:-.04em;white-space:nowrap;color:${INK};text-shadow:0 0 28px rgba(250,250,250,.75)">${esc(p.text)}</div></div>`);
    case "zahl": {
      const n = Math.round(Number(p.wert) || 0);
      const zahl = p.zaehlen ? `<span class="ein-zaehl" style="--ziel:${n};--n:${n}"></span>` : esc(p.wert);
      return boxFein(platz, `<div class="ein-auf" style="${flach}padding:34px 44px;max-width:100%;display:flex;align-items:baseline;gap:22px">
        <div style="font:700 150px/.92 Inter,sans-serif;letter-spacing:-.05em;font-variant-numeric:tabular-nums">${zahl}</div>
        ${p.einheit ? `<div style="font:700 44px/1.05 Inter,sans-serif;letter-spacing:-.01em">${esc(p.einheit)}</div>` : ""}</div>`);
    }
    case "checkliste":
    case "liste": {
      const punkte = (p.punkte || []).map((t, i) => {
        const marke = g.type === "checkliste"
          ? `<span class="ein-haken" style="animation-delay:${punktZeit(p, i)}s;flex:none;width:40px;height:40px;border:4px solid ${INK};border-radius:10px;box-sizing:border-box"></span>`
          : `<span style="flex:none;width:52px;font:700 44px/1 Inter,sans-serif;color:${GRAU}">${i + 1}</span>`;
        return `<div class="ein-punkt" style="animation-delay:${punktZeit(p, i)}s;display:flex;align-items:center;gap:22px;margin:14px 0;font:600 48px/1.2 Inter,sans-serif;letter-spacing:-.02em">${marke}<span>${esc(t)}</span></div>`;
      }).join("");
      return boxFein(platz, `<div class="ein-auf" style="${flach}padding:34px 46px;min-width:560px;max-width:100%">
        ${p.titel ? `${etikett(p.titel, "margin-bottom:10px")}` : ""}${punkte}</div>`);
    }
    case "callout":
      return boxFein(platz, `<div class="ein-auf" style="${flach}padding:28px 38px;display:flex;align-items:center;gap:28px;max-width:100%">
        ${iconSvg({ name: p.icon, svg: p.svg }, 84)}<div style="font:700 50px/1.15 Inter,sans-serif;letter-spacing:-.025em">${esc(p.text)}</div></div>`);
    case "vergleich":
      return boxFein(platz, `<div style="display:flex;flex-direction:column;gap:22px;width:100%">
        <div class="ein-auf" style="${flach}padding:24px 34px 28px;font:700 62px/1 Inter,sans-serif;letter-spacing:-.035em">${p.labelLinks ? `${etikett(p.labelLinks, "margin-bottom:12px")}` : ""}${esc(p.links)}</div>
        <div class="ein-zweit ein-dunkel" style="animation-delay:${p.zweiterNach ?? ZWEITER}s;background:${INK};color:${PAPIER};border-radius:18px;padding:24px 34px 28px;font:700 62px/1 Inter,sans-serif;letter-spacing:-.035em">${p.labelRechts ? `${etikett(p.labelRechts, "margin-bottom:12px;color:${LINIE}")}` : ""}${esc(p.rechts)}</div></div>`);
    case "icon":
      return boxFein(platz, `<div class="ein-auf" style="display:flex;flex-direction:column;align-items:center;gap:18px">
        ${iconSvg(p, p.groesse || 230)}${p.text ? `<div style="font:700 30px/1 Inter,sans-serif;letter-spacing:.3em;text-transform:uppercase;color:${INK};text-shadow:0 0 18px rgba(250,250,250,.8)">${esc(p.text)}</div>` : ""}</div>`);
    case "pfeil": {
      const winkel = { unten: 90, oben: -90, links: 180, rechts: 0 }[p.richtung] ?? 90;
      return boxFein(platz, `<div style="display:flex;flex-direction:column;align-items:center;gap:14px">
        ${p.text ? `<div class="ein-auf" style="font:700 64px/1 Inter,sans-serif;letter-spacing:-.04em;color:${INK};text-shadow:0 0 24px rgba(250,250,250,.8)">${esc(p.text)}</div>` : ""}
        <svg class="ein-icon" width="190" height="190" viewBox="0 0 120 120" style="transform:rotate(${winkel}deg);filter:drop-shadow(0 0 8px rgba(250,250,250,.8))"><path pathLength="1" d="M14 60 H100 M74 32 L102 60 L74 88"/></svg></div>`);
    }
    case "bild":
      // Fertige Grafik (PNG mit eigener Karte und Alpha) unverändert zeigen, params.breite = Breite in px
      if (p.roh && g.datei) {
        return boxFein(platz, `<img class="ein-auf" src="${esc(ctx.base)}${esc(g.datei)}/bild" style="display:block;width:${p.breite || platz.w}px;max-width:100%;max-height:${platz.h}px;object-fit:contain">`);
      }
      if (p.karte && g.datei && p.quadrat) {
        const q = p.quadrat;
        return boxFein(platz, `<div class="ein-auf" style="${flach}background:${WEISS};width:${q}px;height:${q}px;box-sizing:border-box;padding:22px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px">
          <img src="${esc(ctx.base)}${esc(g.datei)}/bild" style="display:block;flex:1;min-height:0;width:100%;object-fit:contain">${p.text ? etikett(p.text) : ""}</div>`);
      }
      return p.karte && g.datei
        ? boxFein(platz, `<div class="ein-auf" style="${flach}padding:16px;max-width:100%"><img src="${esc(ctx.base)}${esc(g.datei)}/bild" style="display:block;max-width:${platz.w - 80}px;max-height:${platz.h - 60}px;border-radius:6px">${p.text ? `<div style="font:700 30px/1 Inter,sans-serif;text-align:center;padding:16px 6px 4px">${esc(p.text)}</div>` : ""}</div>`)
        : `<div class="ein" data-vollbild="bild"></div>`;
    default:
      return null;
  }
}

export function vorlageHTML(g, ctx) {
  const p = params(g), platz = ctx.platz;
  if ((ctx.stil || "fein") !== "kraeftig") {
    const h = feinHTML(g, p, platz, ctx);
    // params.weiss: Linien und Schrift weiß mit weichem dunklem Schatten (für Grafiken über dem Kopf vor heller Wand)
    if (h !== null) return p.weiss ? h.replace('class="ein ein-fein"', 'class="ein ein-fein ein-weiss"') : h;
  }
  switch (g.type) {
    case "schlagwort":
      return box(platz, `<div class="ein-auf" style="${karte}padding:34px 54px;max-width:100%;text-align:center">
        <div style="font:700 104px/1.02 Inter,sans-serif;letter-spacing:-.02em;text-transform:uppercase">${esc(p.text)}</div>
        ${p.unter ? `<div style="font:700 34px/1.2 Inter,sans-serif;letter-spacing:.28em;text-transform:uppercase;color:${GRAU};margin-top:16px">${esc(p.unter)}</div>` : ""}</div>`);
    case "zahl": {
      const n = Math.round(Number(p.wert) || 0);
      const zahl = p.zaehlen ? `<span class="ein-zaehl" style="--ziel:${n};--n:${n}"></span>` : esc(p.wert);
      return box(platz, `<div class="ein-auf" style="${karte}padding:26px 58px;text-align:center">
        <div style="font:700 190px/1 Inter,sans-serif;letter-spacing:-.04em;font-variant-numeric:tabular-nums">${zahl}</div>
        ${p.einheit ? `<div style="font:700 36px/1.2 Inter,sans-serif;letter-spacing:.28em;text-transform:uppercase;color:${GRAU};margin-top:10px">${esc(p.einheit)}</div>` : ""}</div>`);
    }
    case "checkliste":
    case "liste": {
      const punkte = (p.punkte || []).map((t, i) => {
        const marke = g.type === "checkliste"
          ? `<span class="ein-haken" style="animation-delay:${r3((i + 1) * SCHRITT)}s;flex:none;width:46px;height:46px;border:6px solid ${INK};border-radius:6px;box-sizing:border-box"></span>`
          : `<span style="flex:none;width:58px;font:700 50px/1 Inter,sans-serif;color:${GRAU}">${i + 1}.</span>`;
        return `<div class="ein-punkt" style="animation-delay:${r3((i + 1) * SCHRITT)}s;display:flex;align-items:center;gap:26px;margin:16px 0;font:600 52px/1.2 Inter,sans-serif">${marke}<span>${esc(t)}</span></div>`;
      }).join("");
      return box(platz, `<div class="ein-auf" style="${notion}padding:38px 52px;min-width:560px;max-width:100%">
        ${p.titel ? `<div style="font:700 60px/1.15 Inter,sans-serif;margin-bottom:12px">${esc(p.titel)}</div>` : ""}${punkte}</div>`);
    }
    case "callout":
      return box(platz, `<div class="ein-auf" style="background:${FLAECHE};color:${INK};border:4px solid ${LINIE};border-radius:16px;padding:30px 40px;display:flex;align-items:center;gap:30px;max-width:100%;box-shadow:0 10px 40px rgba(25,25,25,.22)">
        ${iconSvg({ name: p.icon, svg: p.svg }, 92)}<div style="font:600 54px/1.22 Inter,sans-serif">${esc(p.text)}</div></div>`);
    case "vergleich":
      return box(platz, `<div style="display:flex;align-items:center;gap:30px;max-width:100%">
        <div class="ein-auf" style="${karte}padding:28px 40px;font:700 58px/1.1 Inter,sans-serif;text-align:center">${esc(p.links)}</div>
        <div class="ein-zweit" style="animation-delay:${ZWEITER}s;font:700 80px/1 Inter,sans-serif;color:${WEISS};text-shadow:0 4px 18px rgba(25,25,25,.6)">→</div>
        <div class="ein-zweit" style="animation-delay:${ZWEITER}s;background:${INK};color:${WEISS};border:6px solid ${INK};border-radius:18px;box-shadow:12px 12px 0 ${WEISS};padding:28px 40px;font:700 58px/1.1 Inter,sans-serif;text-align:center">${esc(p.rechts)}</div></div>`);
    case "icon":
      return box(platz, `<div class="ein-auf" style="${karte}padding:36px 46px;display:flex;flex-direction:column;align-items:center;gap:20px">
        ${iconSvg(p, 210)}${p.text ? `<div style="font:700 36px/1.2 Inter,sans-serif;letter-spacing:.28em;text-transform:uppercase">${esc(p.text)}</div>` : ""}</div>`);
    case "pfeil": {
      const winkel = { unten: 90, oben: -90, links: 180, rechts: 0 }[p.richtung] ?? 90;
      return box(platz, `<div style="display:flex;flex-direction:column;align-items:center;gap:18px">
        ${p.text ? `<div class="ein-auf" style="${karte}padding:20px 34px;font:700 44px/1.2 Inter,sans-serif;letter-spacing:.12em;text-transform:uppercase">${esc(p.text)}</div>` : ""}
        <svg class="ein-icon" width="200" height="200" viewBox="0 0 120 120" style="transform:rotate(${winkel}deg);filter:drop-shadow(0 4px 14px rgba(25,25,25,.5))"><path pathLength="1" d="M14 60 H100 M74 32 L102 60 L74 88" style="stroke:${WEISS}"/></svg></div>`);
    }
    case "bild":
      // Vollbild-Bilder setzt der Render per ffmpeg; als Karte zeigt die Vorlage das Bild selbst
      return p.karte && g.datei
        ? box(platz, `<div class="ein-auf" style="${karte}padding:16px;max-width:100%"><img src="${esc(ctx.base)}${esc(g.datei)}/bild" style="display:block;max-width:${platz.w - 80}px;max-height:${platz.h - 60}px;border-radius:8px">${p.text ? `<div style="font:700 34px/1.2 Inter,sans-serif;letter-spacing:.2em;text-transform:uppercase;text-align:center;padding:14px 6px 4px">${esc(p.text)}</div>` : ""}</div>`)
        : `<div class="ein" data-vollbild="bild"></div>`;
    case "broll":
      return `<div class="ein" data-vollbild="broll"></div>`;
    default:
      return `<div class="ein"></div>`;
  }
}

// Gemeinsames CSS für Vorschau und Render (einmal pro Seite einbinden).
export const VORLAGEN_CSS = `
@font-face{font-family:Inter;font-weight:400;src:url(fonts/Inter-400.woff2) format("woff2")}
@font-face{font-family:Inter;font-weight:600 700;src:url(fonts/Inter-700.woff2) format("woff2")}
@property --n{syntax:"<integer>";inherits:false;initial-value:0}
.ein{pointer-events:none}
.ein-auf{animation:ein-auf .35s cubic-bezier(.2,.7,.2,1) both}
.ein-zweit{animation:ein-auf .35s cubic-bezier(.2,.7,.2,1) both}
.ein-punkt{animation:ein-auf .3s cubic-bezier(.2,.7,.2,1) both}
.ein-haken{animation:ein-haken .2s ease-out both}
.ein-zaehl{animation:ein-zaehl ${ZAEHLEN}s cubic-bezier(.2,.7,.2,1) both;counter-reset:n var(--n)}
.ein-zaehl::after{content:counter(n)}
.ein-icon{fill:none;stroke:${INK};stroke-width:7;stroke-linecap:square;stroke-linejoin:miter;overflow:visible}
.ein-icon .voll{fill:${INK};stroke:none}
.ein-fein .ein-icon{stroke-width:5;stroke-linecap:round;stroke-linejoin:round;filter:drop-shadow(0 0 3px #f7f7f5) drop-shadow(0 0 12px #f7f7f5)}
.ein-icon [pathLength]{stroke-dasharray:1;animation:ein-zeichnen ${ZEICHNEN}s cubic-bezier(.4,0,.2,1) both}
.ein-weiss .ein-icon{stroke:${WEISS};filter:drop-shadow(0 2px 3px rgba(0,0,0,.35)) drop-shadow(0 4px 18px rgba(0,0,0,.35))!important}
.ein-weiss .ein-icon .voll{fill:${WEISS}}
.ein-weiss .ein-wort{color:${WEISS}!important;text-shadow:0 2px 4px rgba(0,0,0,.3),0 6px 30px rgba(0,0,0,.35)!important}
.ein-weiss .ein-pille{background:${WEISS}!important;color:${INK}!important}
.ein-weiss .ein-dunkel{background:${WEISS}!important;color:${INK}!important}
.ein-weiss .ein-punkt{margin:6px 0!important}
@keyframes ein-auf{from{opacity:0;transform:translateY(28px) scale(.97)}to{opacity:1;transform:none}}
@keyframes ein-haken{from{background:transparent}to{background:${INK}}}
@keyframes ein-zaehl{from{--n:0}to{--n:var(--ziel)}}
@keyframes ein-zeichnen{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}
`;

// Alle Animationen in einem Element auf Zeit s stellen (Vorschau beim Springen, Render Bild für Bild).
export function setzeZeit(el, s) {
  for (const a of el.getAnimations({ subtree: true })) { a.pause(); a.currentTime = s * 1000; }
}
