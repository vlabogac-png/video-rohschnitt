// Einblendungen, reduzierte Fassung (Prototyp): Video, Liste, eine Zeile zum Sprechen mit Claude.
// Gleiche Daten und Operationen wie einblendungen.html (gfxStatus über POST …/ops), nur weniger Oberfläche.
import { applyOps, createOpQueue, inverseOps, keepRanges, keptDuration } from "./schnitt-core.mjs";
import { ergebnisZeit, luecken, platzFuer, sichtbar, veraenderungen } from "./ein-core.mjs";
import { TYPEN, VORLAGEN_CSS, setzeZeit, vorlageHTML } from "./ein-vorlagen.mjs";

const $ = (id) => document.getElementById(id);
const fmt = (s) => `${Math.floor(s / 60)}:${Math.floor(s % 60).toString().padStart(2, "0")}`;
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const UNGESPEICHERT = "Es gibt noch ungespeicherte Änderungen. Trotzdem wechseln?";
const P = decodeURIComponent(location.hash.slice(1));
const api = (was, extra = {}) => fetch(`/api/projects/${encodeURIComponent(P)}/${was}`, extra);

window.addEventListener("hashchange", () => { if (!queue.pending || confirm(UNGESPEICHERT)) location.reload(); });
window.addEventListener("beforeunload", (e) => { if (queue.pending) { e.preventDefault(); e.returnValue = ""; } });

let plan = null, bewegung = [], gesicht = { x: 0, y: 0, w: 0, h: 0 }, keep = [], ergDauer = 0, lueckenListe = [];
let chat = { nachrichten: [], laeuft: false }, planStatus = { laeuft: false, status: "nie" }, selId = null;
const dateiOk = new Map(), ebenen = new Map(), undo = [];
const video = $("video"), leiste = $("leiste"), lctx = leiste.getContext("2d");

const queue = createOpQueue(async (ops) => {
  const r = await api("ops", { method: "POST", body: JSON.stringify({ ops }) });
  if (!r.ok) throw new Error(await r.text());
  return (await r.json()).plan;
}, (state, serverPlan) => {
  $("status").textContent = state === "fehler" ? "Speichern klappt gerade nicht – ich versuche es weiter." : "";
  if (state === "gespeichert" && serverPlan) { plan = serverPlan; render(); }
}, 2000);

const swListe = () => (plan?.graphics || []).filter((g) => g.stil === "sw").sort((a, b) => a.start - b.start);
const vollbildArt = (g) => g.type === "broll" || (g.type === "bild" && !g.params?.karte);
const ergKlemme = (t) => { let off = 0; for (const [a, b] of keep) { if (t < a) return off; if (t <= b) return off + t - a; off += b - a; } return off; };
const origZeit = (r) => { let off = 0; for (const [a, b] of keep) { if (r <= off + b - a) return a + Math.max(0, r - off); off += b - a; } return keep.length ? keep.at(-1)[1] : r; };
function kurz(g) {
  const p = g.params || {};
  const t = { schlagwort: [p.text], zahl: [p.wert, p.einheit], checkliste: [p.titel], liste: [p.titel], callout: [p.text], vergleich: [p.links, "↔", p.rechts], icon: [p.text || p.name], pfeil: [p.text], bild: [p.text], broll: [] }[g.type] || [];
  return t.filter((x) => x !== undefined && x !== "").join(" ");
}
function hinweis(g) {
  const h = [];
  if (!sichtbar(g, keep)) h.push("liegt im Schnitt");
  if ((vollbildArt(g) || g.type === "bild") && (!g.datei || dateiOk.get(g.datei) === false)) h.push("Datei fehlt");
  if (!vollbildArt(g)) {
    const k = platzFuer(g, gesicht, plan.untertitel?.zonen).konflikt;
    if (k === "gesicht") h.push("überdeckt das Gesicht"); else if (k === "untertitel") h.push("überdeckt die Untertitel"); else if (k === "kein-platz") h.push("kein freier Platz");
  }
  return h;
}

function apply(ops) {
  const inv = inverseOps(plan, ops), r = applyOps(plan, ops);
  if (!r.applied) return;
  plan = r.plan; undo.push(inv); queue.push(ops); render();
}

// ---------- Laden ----------
async function boot() {
  const projects = (await (await fetch("/api/projects")).json()).filter((p) => p.hasPlan);
  $("projekt").innerHTML = projects.map((p) => `<option value="${esc(p.name)}" ${p.name === P ? "selected" : ""}>${esc(p.name)}</option>`).join("");
  $("projekt").onchange = (e) => { if (queue.pending && !confirm(UNGESPEICHERT)) { e.target.value = P; return; } location.hash = encodeURIComponent(e.target.value); };
  if (!P) { if (projects[0]) { location.hash = encodeURIComponent(projects[0].name); location.reload(); } else meldung("Noch kein vorbereitetes Video."); return; }
  const r = await api("schnitt");
  if (!r.ok) return meldung(`Für „${P}“ gibt es noch keinen Schnittplan.`);
  plan = await r.json();
  document.head.insertAdjacentHTML("beforeend", `<style>${VORLAGEN_CSS}</style>`);
  $("liste").innerHTML = `<div class="leer">Lade …</div>`;
  const ba = await api("bildanalyse").then((x) => (x.ok ? x.json() : {}));
  bewegung = ba.bewegung || []; if (ba.gesicht) gesicht = ba.gesicht;
  video.src = `/files/${encodeURIComponent(P)}/proxy.mp4`;
  setup(); render();
  setInterval(poll, 2000);
  requestAnimationFrame(tick);
  chat = await (await api("chat")).json().catch(() => chat); zeigeAntwort();
  planStatus = await (await api("planen")).json();
  if (!planStatus.laeuft && !swListe().length && planStatus.status === "nie") {
    if (plan.reviewDone || confirm("Der Schnitt ist noch nicht als fertig markiert. Einblendungen trotzdem planen lassen?")) await planen(false);
    else { $("liste").innerHTML = `<div class="leer">Noch keine Einblendungen.<br>Unten kannst du die Planung starten.</div>`; }
  }
}
function meldung(t) { $("meldung").textContent = t; $("meldung").hidden = false; }
async function planen(neu) {
  const r = await api("planen", { method: "POST", body: JSON.stringify({ neu }) });
  if (r.status === 409) return meldung("Claude arbeitet noch – einen Moment.");
  planStatus = { laeuft: true, status: "läuft" }; render();
}
async function poll() {
  const [pl, ch] = await Promise.all([api("planen").then((x) => x.json()).catch(() => null), api("chat").then((x) => x.json()).catch(() => null)]);
  let neuLaden = false;
  if (pl) { if (planStatus.laeuft && !pl.laeuft) neuLaden = true; planStatus = pl; }
  if (ch) { if (chat.laeuft && !ch.laeuft) neuLaden = true; chat = ch; }
  zeigeAntwort();
  if (queue.pending) return;
  const r = await api("schnitt").catch(() => null);
  if (r?.ok) { const disk = await r.json(); if (neuLaden || (disk.version || 0) > (plan.version || 0)) { plan = disk; render(); } }
}
function zeigeAntwort() {
  const busy = planStatus.laeuft || chat.laeuft;
  const letzte = [...(chat.nachrichten || [])].reverse().find((m) => m.von === "claude");
  $("antwort").textContent = planStatus.status === "läuft" ? "Claude plant die Einblendungen …" : chat.laeuft ? "Claude denkt …" : letzte ? letzte.text : "";
  $("chatText").disabled = busy; $("neuPlanen").disabled = busy;
}

// ---------- Anzeige ----------
function render() {
  if (selId && !swListe().some((g) => g.id === selId)) selId = null;
  keep = keepRanges(plan.duration, plan.cuts); ergDauer = keptDuration(plan.duration, plan.cuts);
  lueckenListe = luecken(veraenderungen({ keep, einblendungen: plan.graphics || [], bewegung }), ergDauer);
  const liste = swListe();
  for (const g of liste) if (g.datei && !dateiOk.has(g.datei)) {
    dateiOk.set(g.datei, true);
    fetch(`/sammlung/${g.datei}/${g.type === "bild" ? "bild" : "proxy.mp4"}`, { method: "HEAD" }).then((r) => { if (!r.ok) { dateiOk.set(g.datei, false); render(); } }).catch(() => {});
  }
  if (!liste.length) { if (planStatus.status === "läuft") $("liste").innerHTML = `<div class="leer">Claude plant …</div>`; return; }
  $("liste").innerHTML = liste.map((g) => {
    const s = sichtbar(g, keep), h = hinweis(g), auf = g.id === selId;
    return `<div class="karte ${g.status} ${auf ? "gewaehlt" : ""}" data-id="${esc(g.id)}">
      <span class="zeit">${s ? fmt(s.start) : "–"}</span>
      <span><div class="name">${esc(TYPEN[g.type]?.name || g.type)}</div><div class="inhalt">${esc(kurz(g))}</div></span>
      <span class="knoepfe"><button data-act="angenommen" class="${g.status === "angenommen" ? "an" : ""}" aria-label="annehmen">✓</button><button data-act="abgelehnt" class="${g.status === "abgelehnt" ? "aus" : ""}" aria-label="ablehnen">✕</button></span>
      ${auf ? `<span class="mehr">${esc(g.note || "")}${h.length ? `<br><b>⚠ ${esc(h.join(" · "))}</b>` : ""}</span>` : ""}</div>`;
  }).join("");
  zeigeAntwort();
}

// ---------- Vorschau ----------
function ebene(g) {
  const platz = platzFuer(g, gesicht, plan.untertitel?.zonen), key = JSON.stringify([g.type, g.params, g.datei, platz, plan.einStil]);
  let e = ebenen.get(g.id);
  if (!e || e.key !== key) {
    e?.el.remove();
    const el = document.createElement("div"); el.style.cssText = "position:absolute;inset:0";
    el.innerHTML = vorlageHTML({ type: g.type, params: g.params || {}, datei: g.datei, start: g.start, end: g.end }, { base: "/sammlung/", platz, stil: plan.einStil });
    $("grafiken").append(el); e = { el, key }; ebenen.set(g.id, e);
  }
  return e.el;
}
function vorschau(t) {
  $("grafiken").style.transform = `scale(${$("buehne").clientWidth / 1080})`;
  const live = new Set(); let voll = null;
  for (const g of swListe()) {
    if (g.status === "abgelehnt" || t < g.start || t >= g.end) continue;
    if (vollbildArt(g)) { if (g.datei && dateiOk.get(g.datei) !== false) voll = g; continue; }
    live.add(g.id); setzeZeit(ebene(g), t - g.start);
  }
  for (const [id, e] of ebenen) e.el.style.display = live.has(id) ? "" : "none";
  const box = $("vollbild"), bv = $("bvideo"), bb = $("bbild");
  box.hidden = !voll;
  if (!voll) { if (!bv.paused) bv.pause(); return; }
  if (voll.type === "broll") {
    bv.hidden = false; bb.hidden = true;
    const url = `/sammlung/${voll.datei}/proxy.mp4`;
    if (!bv.src.endsWith(url)) bv.src = url;
    const soll = (voll.clipStart || 0) + (t - voll.start);
    if (Math.abs(bv.currentTime - soll) > 0.3 || video.paused) bv.currentTime = soll;
    if (!video.paused && bv.paused) bv.play().catch(() => {}); else if (video.paused && !bv.paused) bv.pause();
  } else { bv.hidden = true; bb.hidden = false; const url = `/sammlung/${voll.datei}/bild`; if (!bb.src.endsWith(url)) bb.src = url; }
}

// Schmale Leiste: nur Einblendungen als Marken, Lücken dezent rot, Abspielposition
function zeichneLeiste() {
  const dpr = devicePixelRatio || 1, W = leiste.clientWidth, H = leiste.clientHeight;
  if (!W || !plan || !ergDauer) return;
  if (leiste.width !== W * dpr) { leiste.width = W * dpr; leiste.height = H * dpr; }
  lctx.setTransform(dpr, 0, 0, dpr, 0, 0); lctx.clearRect(0, 0, W, H);
  const x = (t) => (t / ergDauer) * W, y = H / 2 - 4;
  lctx.fillStyle = css("--panel2"); lctx.fillRect(0, y, W, 8);
  lctx.fillStyle = css("--badtake") + "55"; for (const l of lueckenListe) lctx.fillRect(x(l.start), y, x(l.end) - x(l.start), 8);
  for (const g of swListe()) {
    const s = sichtbar(g, keep); if (!s) continue;
    lctx.fillStyle = g.status === "abgelehnt" ? css("--pause") : g.status === "angenommen" ? css("--ok") : css("--manual");
    lctx.fillRect(x(s.start), y - 4, Math.max(3, x(s.end) - x(s.start)), 16);
  }
  lctx.fillStyle = "#ffd84a"; lctx.fillRect(x(ergKlemme(video.currentTime || 0)) - 1, 0, 2, H);
}

function tick() {
  const t = video.currentTime;
  if (!video.paused) {
    const c = plan.cuts.find((q) => q.active && t >= q.start && t < q.end - 0.01);
    if (c) { const next = keepRanges(plan.duration, plan.cuts).find(([a]) => a >= c.end - 0.001); if (next) video.currentTime = next[0]; else video.pause(); }
  }
  $("play").textContent = video.paused ? "▶" : "❚❚";
  vorschau(t); zeichneLeiste();
  requestAnimationFrame(tick);
}
const toggle = () => { if (video.paused) { const c = plan.cuts.find((q) => q.active && video.currentTime >= q.start && video.currentTime < q.end); if (c) video.currentTime = c.end; video.play(); } else video.pause(); };

function setup() {
  $("play").onclick = toggle;
  $("buehne").onclick = toggle;
  leiste.onclick = (e) => { video.currentTime = origZeit((e.offsetX / leiste.clientWidth) * ergDauer); };
  $("liste").onclick = (e) => {
    const row = e.target.closest(".karte"); if (!row) return;
    const g = swListe().find((x) => x.id === row.dataset.id); if (!g) return;
    const b = e.target.closest("button");
    if (b) { apply([{ op: "gfxStatus", id: g.id, status: g.status === b.dataset.act ? "vorschlag" : b.dataset.act }]); return; }
    selId = g.id; video.pause(); video.currentTime = g.start; render();
  };
  $("chatForm").onsubmit = async (e) => {
    e.preventDefault();
    const text = $("chatText").value.trim(); if (!text) return;
    while (queue.pending) await new Promise((ok) => setTimeout(ok, 200));
    const r = await api("chat", { method: "POST", body: JSON.stringify({ text, markiert: selId }) });
    if (r.status === 409) return meldung("Claude arbeitet noch – einen Moment.");
    $("chatText").value = ""; chat = await (await api("chat")).json(); zeigeAntwort();
  };
  $("chatText").placeholder = "Sag Claude, was anders sein soll …";
  $("neuPlanen").onclick = () => { if (confirm("Offene Vorschläge werden ersetzt, Angenommenes bleibt. Neu planen?")) planen(true); };
  $("render").onclick = fertigRendern;
  document.addEventListener("keydown", (e) => {
    if (["SELECT", "TEXTAREA", "INPUT"].includes(e.target.tagName)) return;
    if (e.key === " ") { e.preventDefault(); toggle(); }
    else if (e.key.toLowerCase() === "z" && (e.metaKey || e.ctrlKey) && undo.length) { e.preventDefault(); const inv = undo.pop(); const r = applyOps(plan, inv); plan = r.plan; queue.push(inv); render(); }
  });
}

async function fertigRendern() {
  const btn = $("render"), st = $("status");
  const offen = swListe().filter((g) => g.status === "vorschlag").length;
  if (offen && !confirm(`${offen} Vorschläge sind noch offen und kommen nicht ins Video. Trotzdem rendern?`)) return;
  btn.disabled = true;
  while (queue.pending) { st.textContent = "speichert …"; await new Promise((ok) => setTimeout(ok, 300)); }
  st.textContent = "rendert …";
  const r = await api("render", { method: "POST", body: JSON.stringify({ stufe: "einblendungen" }) });
  const { kopie } = await r.json().catch(() => ({}));
  if (!r.ok) { st.textContent = "Rendern ließ sich nicht starten."; btn.disabled = false; return; }
  const poller = setInterval(async () => {
    const s = await (await api("render")).json();
    if (s.status === "läuft") return;
    clearInterval(poller); btn.disabled = false;
    st.textContent = s.status === "fertig" ? `Fertig: ${kopie.replace(/^.*\/video\//, "")}` : "Beim Rendern ist etwas schiefgegangen.";
  }, 1000);
}

boot();
