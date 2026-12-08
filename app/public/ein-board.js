// Storyboard nach dem Schnitt: Szenen (je ein Satz) mit Standbild + geplanter Grafik, darunter der Chat zu Claude.
// Gleiche Daten und Operationen wie die anderen Einblendungs-Seiten (gfxStatus über POST …/ops, planen/chat/render).
import { applyOps, createOpQueue, keepRanges, keptDuration, wordCut } from "./schnitt-core.mjs";
import { luecken, platzFuer, sichtbar, veraenderungen } from "./ein-core.mjs";
import { TYPEN, VORLAGEN_CSS, setzeZeit, vorlageHTML } from "./ein-vorlagen.mjs";

const $ = (id) => document.getElementById(id);
const fmt = (s) => { const m = Math.floor(s / 60), r = (s % 60).toFixed(1).replace(".", ","); return `${m}:${r.padStart(4, "0")}`; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const STATUS = { vorschlag: "Vorschlag", angenommen: "angenommen", abgelehnt: "abgelehnt" };
const UNGESPEICHERT = "Es gibt noch ungespeicherte Änderungen. Trotzdem wechseln?";
const P = decodeURIComponent(location.hash.slice(1));
const api = (was, extra = {}) => fetch(`/api/projects/${encodeURIComponent(P)}/${was}`, extra);
window.addEventListener("hashchange", () => { if (!queue.pending || confirm(UNGESPEICHERT)) location.reload(); });
window.addEventListener("beforeunload", (e) => { if (queue.pending) { e.preventDefault(); e.returnValue = ""; } });

let plan = null, words = [], bewegung = [], gesicht = { x: 0, y: 0, w: 0, h: 0 }, keep = [], szenen = [];
let chat = { nachrichten: [], laeuft: false }, planStatus = { laeuft: false, status: "nie" };
const dateiOk = new Map();
let letzteAnsicht = "";

const queue = createOpQueue(async (ops) => {
  const r = await api("ops", { method: "POST", body: JSON.stringify({ ops }) });
  if (!r.ok) throw new Error(await r.text());
  return (await r.json()).plan;
}, (state, serverPlan) => {
  $("renderStatus").textContent = state === "fehler" ? "Speichern klappt gerade nicht – ich versuche es weiter." : "";
  if (state === "gespeichert" && serverPlan) { plan = serverPlan; render(); }
}, 2000);

const swListe = () => (plan?.graphics || []).filter((g) => g.stil === "sw").sort((a, b) => a.start - b.start);
const vollbildArt = (g) => g.type === "broll" || (g.type === "bild" && !g.params?.karte);
const ergKlemme = (t) => { let off = 0; for (const [a, b] of keep) { if (t < a) return off; if (t <= b) return off + t - a; off += b - a; } return off; };
function kurz(g) {
  const p = g.params || {};
  const t = { schlagwort: [p.text, p.unter], zahl: [p.wert, p.einheit], checkliste: [p.titel, (p.punkte || []).join(", ")], liste: [p.titel, (p.punkte || []).join(", ")],
    callout: [p.text], vergleich: [p.links, "↔", p.rechts], icon: [p.text || p.name], pfeil: [p.text], bild: [p.text], broll: [] }[g.type] || [];
  return t.filter((x) => x !== undefined && x !== "").join(" · ");
}
function warnungen(g) {
  const h = [];
  if (!sichtbar(g, keep)) h.push("liegt im Schnitt");
  if ((vollbildArt(g) || g.type === "bild") && (!g.datei || dateiOk.get(g.datei) === false)) h.push("Datei fehlt");
  if (!vollbildArt(g)) {
    const k = platzFuer(g, gesicht, plan.untertitel?.zonen).konflikt;
    if (k === "gesicht") h.push("überdeckt das Gesicht"); else if (k === "untertitel") h.push("überdeckt die Untertitel"); else if (k === "kein-platz") h.push("kein freier Platz");
  }
  return h;
}

// ---------- Szenen aus dem Transkript: je Satz, Sätze unter 2 s werden mit dem nächsten verbunden ----------
function baueSzenen() {
  const sichtbarW = words.filter((w) => !wordCut(w, plan.cuts));
  const saetze = []; let cur = [];
  for (const w of sichtbarW) { cur.push(w); if (/[.!?…]["“”]?$/.test(w.w)) { saetze.push(cur); cur = []; } }
  if (cur.length) saetze.push(cur);
  const out = [];
  for (const s of saetze) {
    const letzte = out.at(-1);
    if (letzte && letzte.dauer < 2) { letzte.woerter.push(...s); letzte.dauer = ergKlemme(s.at(-1).end) - ergKlemme(letzte.woerter[0].start); letzte.end = s.at(-1).end; continue; }
    out.push({ woerter: [...s], start: s[0].start, end: s.at(-1).end, dauer: ergKlemme(s.at(-1).end) - ergKlemme(s[0].start) });
  }
  out.forEach((s, i) => { s.nr = i + 1; s.rs = ergKlemme(s.start); s.re = ergKlemme(s.end); s.ein = []; });
  for (const g of swListe()) {
    const v = sichtbar(g, keep), t = v ? v.start : ergKlemme(g.start);
    const s = out.find((x) => t >= x.rs - 0.3 && t < x.re + 0.01) || out.filter((x) => x.rs <= t).at(-1) || out[0];
    if (s) s.ein.push(g);
  }
  return out;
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
  $("szenen").innerHTML = `<div class="leer">Lade …</div>`;
  document.head.insertAdjacentHTML("beforeend", `<style>${VORLAGEN_CSS}</style>`);
  const [tr, ba] = await Promise.all([
    fetch(`/files/${encodeURIComponent(P)}/transcript_${plan.transcript || "filler"}.json`).then((x) => (x.ok ? x.json() : { words: [] })),
    api("bildanalyse").then((x) => (x.ok ? x.json() : {})),
  ]);
  words = tr.words || []; bewegung = ba.bewegung || []; if (ba.gesicht) gesicht = ba.gesicht;
  setup(); render();
  setInterval(poll, 2000);
  chat = await (await api("chat")).json().catch(() => chat); zeigeAntwort();
  planStatus = await (await api("planen")).json();
  if (!planStatus.laeuft && !swListe().length && planStatus.status === "nie") {
    if (plan.reviewDone || confirm("Der Schnitt ist noch nicht als fertig markiert. Storyboard trotzdem erstellen lassen?")) await planen(false);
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
  let neu = false;
  if (pl) { if (planStatus.laeuft && !pl.laeuft) neu = true; planStatus = pl; }
  if (ch) { if (chat.laeuft && !ch.laeuft) neu = true; chat = ch; }
  zeigeAntwort();
  if (queue.pending) return;
  const r = await api("schnitt").catch(() => null);
  if (r?.ok) { const disk = await r.json(); if (neu || (disk.version || 0) > (plan.version || 0)) { plan = disk; render(); } }
}
function zeigeAntwort() {
  const busy = planStatus.laeuft || chat.laeuft;
  const letzte = [...(chat.nachrichten || [])].reverse().find((m) => m.von === "claude");
  $("antwort").textContent = planStatus.status === "läuft" ? "Claude erstellt das Storyboard …" : chat.laeuft ? "Claude denkt …" : letzte ? letzte.text : "Schreib Claude, was anders sein soll – am besten mit der Szenennummer.";
  $("chatText").disabled = busy; $("senden").disabled = busy; $("neuPlanen").disabled = busy;
}

// ---------- Anzeige ----------
function render() {
  keep = keepRanges(plan.duration, plan.cuts);
  const ergDauer = keptDuration(plan.duration, plan.cuts);
  const liste = swListe();
  for (const g of liste) if (g.datei && !dateiOk.has(g.datei)) {
    dateiOk.set(g.datei, true);
    fetch(`/sammlung/${g.datei}/${g.type === "bild" ? "bild" : "proxy.mp4"}`, { method: "HEAD" }).then((r) => { if (!r.ok) { dateiOk.set(g.datei, false); render(); } }).catch(() => {});
  }
  $("stil").value = plan.einStil || "fein";
  szenen = baueSzenen();
  const lk = luecken(veraenderungen({ keep, einblendungen: plan.graphics || [], bewegung }), ergDauer);
  const angenommen = liste.filter((g) => g.status === "angenommen").length, offen = liste.filter((g) => g.status === "vorschlag").length;
  $("titel").textContent = `Storyboard: ${P}`;
  $("unter").textContent = `${szenen.length} Szenen · ${liste.length} Einblendungen (${angenommen} angenommen, ${offen} offen) · ${fmt(ergDauer)} lang. Es wird erst gerendert, wenn du freigibst.`;
  const ansicht = JSON.stringify([plan.einStil || "fein", szenen.map((s) => [s.nr, s.rs, s.ein.map((g) => [g.id, g.status, g.start, g.end, g.params, g.type, g.note])]), planStatus.status === "läuft", [...dateiOk]]);
  if (ansicht === letzteAnsicht) return;
  letzteAnsicht = ansicht;
  if (!szenen.length) { $("szenen").innerHTML = `<div class="leer">${planStatus.status === "läuft" ? "Claude erstellt das Storyboard …" : "Noch keine Szenen."}</div>`; return; }
  $("szenen").innerHTML = szenen.map((s) => {
    const marken = new Set(s.ein.flatMap((g) => kurz(g).toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((x) => x.length >= 4));
    const text = s.woerter.map((w) => (marken.has(w.w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")) ? `<b>${esc(w.w)}</b>` : esc(w.w))).join(" ");
    const luecke = lk.find((l) => l.start < s.re && l.end > s.rs);
    return `<div class="szene" id="s${s.nr}" data-nr="${s.nr}">
      <div class="bild" data-nr="${s.nr}"><span class="nr">Szene ${s.nr}</span></div>
      <div><div class="zeit">${fmt(s.rs)} – ${fmt(s.re)}</div><div class="sagt">${text}</div>
      ${s.ein.length ? s.ein.map((g) => { const w = warnungen(g); return `<div class="ein ${g.status}" data-id="${esc(g.id)}">
        <div class="was"><b>${esc(TYPEN[g.type]?.name || g.type)}</b>${esc(kurz(g))}<span class="st">${STATUS[g.status] || g.status}</span></div>
        <div class="knoepfe"><button data-act="angenommen" class="${g.status === "angenommen" ? "an" : ""}" aria-label="annehmen">✓</button><button data-act="abgelehnt" class="${g.status === "abgelehnt" ? "aus" : ""}" aria-label="ablehnen">✕</button></div>
        ${g.note ? `<div class="warum">${esc(g.note)}</div>` : ""}${w.length ? `<div class="warn">⚠ ${esc(w.join(" · "))}</div>` : ""}</div>`; }).join("")
        : `<div class="frei">Keine Einblendung${luecke ? ` – ${luecke.dauer.toFixed(1)} s ohne Veränderung, bleibt frei (später Zoom)` : ""}.</div>`}
      </div></div>`;
  }).join("");
  document.querySelectorAll(".bild").forEach((el) => standbild(el, szenen[+el.dataset.nr - 1]));
}
// Standbild der Szene (Original-Proxy), die geplante Grafik mit der echten Vorlage darübergelegt
function standbild(el, s) {
  const gs = s.ein.filter((g) => g.status !== "abgelehnt");
  const erste = gs[0];
  const t = erste ? Math.min(erste.end - 0.05, erste.start + 1.2) : s.start + 0.5;
  const voll = gs.find((g) => vollbildArt(g) && g.datei && dateiOk.get(g.datei) !== false && t >= g.start && t < g.end);
  const img = document.createElement("img"); img.alt = "";
  img.src = voll ? `/sammlung/${voll.datei}/${voll.type === "bild" ? "bild" : "vorschau/v1.jpg"}` : `/api/projects/${encodeURIComponent(P)}/frame?t=${t.toFixed(1)}`;
  el.prepend(img);
  const ebene = document.createElement("div"); ebene.className = "ebene"; ebene.style.transform = `scale(${el.clientWidth / 1080})`;
  for (const g of gs) {
    if (vollbildArt(g) || t < g.start || t >= g.end) continue;
    const box = document.createElement("div"); box.style.cssText = "position:absolute;inset:0";
    box.innerHTML = vorlageHTML({ type: g.type, params: g.params || {}, datei: g.datei, start: g.start, end: g.end }, { base: "/sammlung/", platz: platzFuer(g, gesicht, plan.untertitel?.zonen), stil: plan.einStil });
    ebene.append(box); setzeZeit(box, t - g.start);
  }
  el.append(ebene);
}

// ---------- Bedienung ----------
function setup() {
  $("szenen").onclick = (e) => {
    const b = e.target.closest("button"), row = e.target.closest(".ein");
    if (!b || !row) return;
    const g = swListe().find((x) => x.id === row.dataset.id); if (!g) return;
    const ops = [{ op: "gfxStatus", id: g.id, status: g.status === b.dataset.act ? "vorschlag" : b.dataset.act }];
    const r = applyOps(plan, ops); if (!r.applied) return;
    plan = r.plan; queue.push(ops); render();
  };
  $("chatForm").onsubmit = async (e) => {
    e.preventDefault();
    const roh = $("chatText").value.trim(); if (!roh) return;
    // „Szene 3“ im Text → Claude bekommt dazu die Zeiten und Einblendungs-IDs der Szene
    const genannt = [...new Set([...roh.matchAll(/szene\s*(\d+)/gi)].map((m) => +m[1]))].map((n) => szenen[n - 1]).filter(Boolean);
    const kontext = genannt.map((s) => `Szene ${s.nr} = Ergebniszeit ${fmt(s.rs)}–${fmt(s.re)}, Originalzeit ${s.start.toFixed(1)}–${s.end.toFixed(1)} s, Einblendungen: ${s.ein.length ? s.ein.map((g) => `${g.id} (${TYPEN[g.type]?.name || g.type})`).join(", ") : "keine"}`).join("; ");
    const markiert = genannt.length === 1 && genannt[0].ein.length === 1 ? genannt[0].ein[0].id : null;
    while (queue.pending) await new Promise((ok) => setTimeout(ok, 200));
    const r = await api("chat", { method: "POST", body: JSON.stringify({ text: kontext ? `${roh}\n[Szenen-Zuordnung der Seite: ${kontext}]` : roh, markiert }) });
    if (r.status === 409) return meldung("Claude arbeitet noch – einen Moment.");
    $("chatText").value = ""; chat = await (await api("chat")).json(); zeigeAntwort();
  };
  $("stil").onchange = (e) => {
    const ops = [{ op: "einStil", wert: e.target.value }], r = applyOps(plan, ops); if (!r.applied) return;
    plan = r.plan; queue.push(ops); render();
  };
  $("neuPlanen").onclick = () => { if (confirm("Offene Vorschläge werden ersetzt, Angenommenes bleibt. Neu planen?")) planen(true); };
  $("render").onclick = rendern;
}
async function rendern() {
  const btn = $("render"), st = $("renderStatus");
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
