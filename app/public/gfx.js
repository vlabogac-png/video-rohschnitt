// Grafik-Vorlagen für Claude Cutter. Dieselbe Funktion rendert die Vorschau im Editor und
// (über gfx.html + Headless Chrome) die PNGs für den Render. Koordinaten: 1080 × 1920 px.
const GFX_TYPES = {
  keyword: { name: "Keyword", icon: "Aa", desc: "Ein Wort groß ins Bild", defaults: { text: "WICHTIG", y: 24, size: 150 } },
  callout: { name: "Info-Karte", icon: "▭", desc: "Karte mit Emoji und Text", defaults: { emoji: "💡", text: "Kurzer Hinweis", y: 20 } },
  title:   { name: "Titel", icon: "T", desc: "Überschrift oben, z. B. als Hook", defaults: { text: "Überschrift", sub: "", y: 17 } },
  compare: { name: "Gegenüberstellung", icon: "⇄", desc: "Links → rechts, z. B. vorher/nachher", defaults: { left: "Vorher", right: "Nachher", y: 22 } },
  list:    { name: "Liste", icon: "☰", desc: "Titel mit 2–4 Punkten", defaults: { title: "3 Schritte", items: ["Erstens", "Zweitens", "Drittens"], y: 20 } },
  emoji:   { name: "Emoji", icon: "☺", desc: "Großes Emoji als Sticker", defaults: { emoji: "🔥", x: 78, y: 30, size: 220 } },
  image:   { name: "Bild", icon: "▣", desc: "Eigenes Bild einblenden", defaults: { src: "", y: 24, w: 820, caption: "" } },
  zoom:    { name: "Zoom", icon: "⤢", desc: "Punch-in auf das Gesicht", defaults: { scale: 1.18 } },
};

function gfxEsc(s) { return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

// theme: { font: "<Dateiname der Schrift>", accent: "#hex" } – kommt vom gewählten Stil
function gfxHTML(g, theme, base = "") {
  const p = { ...(GFX_TYPES[g.type]?.defaults || {}), ...(g.params || {}) };
  const f = `font-family:'F-${theme.font}',Poppins,sans-serif;`;
  const acc = p.color || theme.accent || "#8B5CF6";
  const top = (y) => `position:absolute;left:0;right:0;top:${y}%;display:flex;justify-content:center;`;
  const card = "background:rgba(255,255,255,.96);color:#111;border-radius:36px;box-shadow:0 18px 50px rgba(0,0,0,.35);";
  switch (g.type) {
    case "keyword":
      return `<div style="${top(p.y)}transform:translateY(-50%)"><div style="${f}font-size:${p.size}px;line-height:1;color:#fff;text-transform:uppercase;letter-spacing:2px;-webkit-text-stroke:${Math.round(p.size / 14)}px #000;paint-order:stroke fill;text-shadow:0 10px 30px rgba(0,0,0,.5);max-width:960px;text-align:center"><span style="color:${acc}">${gfxEsc(p.text)}</span></div></div>`;
    case "callout":
      return `<div style="${top(p.y)}"><div style="${card}${f}display:flex;align-items:center;gap:26px;padding:30px 44px;font-size:56px;font-weight:700;max-width:900px"><span style="font-size:72px;line-height:1">${gfxEsc(p.emoji)}</span><span>${gfxEsc(p.text)}</span></div></div>`;
    case "title":
      return `<div style="${top(p.y)}"><div style="${f}text-align:center;max-width:940px;background:${acc};color:#fff;border-radius:28px;padding:26px 46px;box-shadow:0 18px 50px rgba(0,0,0,.3)"><div style="font-size:70px;line-height:1.08;font-weight:800">${gfxEsc(p.text)}</div>${p.sub ? `<div style="font-size:40px;opacity:.9;margin-top:8px">${gfxEsc(p.sub)}</div>` : ""}</div></div>`;
    case "compare":
      return `<div style="${top(p.y)}"><div style="${f}display:flex;align-items:center;gap:28px;font-size:52px;font-weight:800">
        <span style="background:#E5484D;color:#fff;border-radius:26px;padding:24px 34px;box-shadow:0 14px 40px rgba(0,0,0,.3)">${gfxEsc(p.left)}</span>
        <span style="color:#fff;font-size:72px;text-shadow:0 4px 16px rgba(0,0,0,.6)">→</span>
        <span style="background:#3DD68C;color:#062;border-radius:26px;padding:24px 34px;box-shadow:0 14px 40px rgba(0,0,0,.3)">${gfxEsc(p.right)}</span></div></div>`;
    case "list":
      return `<div style="${top(p.y)}"><div style="${card}${f}padding:36px 48px;min-width:640px;max-width:900px">
        <div style="font-size:56px;font-weight:800;margin-bottom:14px;color:${acc}">${gfxEsc(p.title)}</div>
        ${(p.items || []).map((it, i) => `<div style="font-size:46px;font-weight:600;margin:10px 0;display:flex;gap:18px"><span style="color:${acc}">${i + 1}.</span>${gfxEsc(it)}</div>`).join("")}</div></div>`;
    case "emoji":
      return `<div style="position:absolute;left:${p.x}%;top:${p.y}%;transform:translate(-50%,-50%);font-size:${p.size}px;line-height:1;filter:drop-shadow(0 12px 24px rgba(0,0,0,.35))">${gfxEsc(p.emoji)}</div>`;
    case "image":
      return p.src ? `<div style="${top(p.y)}"><div style="${card}padding:16px;max-width:${p.w}px"><img src="${base}${gfxEsc(p.src)}" style="display:block;width:${p.w - 32}px;border-radius:24px">${p.caption ? `<div style="${f}font-size:42px;font-weight:700;text-align:center;padding:14px 8px 4px">${gfxEsc(p.caption)}</div>` : ""}</div></div>`
        : `<div style="${top(p.y)}"><div style="${card}${f}padding:60px;font-size:44px;color:#666">Bild auswählen …</div></div>`;
    default:
      return "";
  }
}

if (typeof module !== "undefined") module.exports = { GFX_TYPES, gfxHTML };
